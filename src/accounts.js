"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");

const scryptAsync = promisify(scrypt);
const scryptOptions = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const dummySalt = randomBytes(16);
const dummyHash = randomBytes(32);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const accountError = (status, message) => Object.assign(new Error(message), { status, code: "ACCOUNT_INPUT" });
const identity = ({ id, username }) => ({ id, username, role: "user" });

function normalizeUsername(raw) {
  if (typeof raw !== "string") return null;
  const username = raw.normalize("NFKC").trim().toLowerCase();
  return /^[a-z0-9_\p{Unified_Ideograph}-]{3,24}$/u.test(username) ? username : null;
}

function validPassword(value) {
  if (typeof value !== "string" || value.length > 256 || !value.isWellFormed() || !value.trim()) return false;
  const length = Array.from(value).length;
  return length >= 12 && length <= 128;
}

// Each derivation uses about 32 MiB. Share the limit across all account stores.
let running = 0;
const waiting = [];
async function derive(password, salt) {
  if (running < 2) {
    running++;
  } else {
    if (waiting.length >= 32) throw accountError(429, "请求过多，请稍后再试。");
    await new Promise((resolve) => waiting.push(resolve));
  }
  try {
    return await scryptAsync(password, salt, 32, scryptOptions);
  } finally {
    if (waiting.length) waiting.shift()();
    else running--;
  }
}

function orMissing(error) {
  if (error.code === "ENOENT") return null;
  throw error;
}

function createAccounts(env = process.env) {
  const root = path.resolve(env.BLOG_DATA_DIR || "./data", "accounts");
  const fileFor = (username) => path.join(root, createHash("sha256").update(username).digest("hex") + ".json");

  async function hasDirectory() {
    const entry = await fs.lstat(root).catch(orMissing);
    if (!entry) return false;
    if (!entry.isDirectory()) throw new Error("账号目录不可用。");
    return true;
  }

  async function read(username) {
    if (!(await hasDirectory())) return null;
    const file = fileFor(username);
    const entry = await fs.lstat(file).catch(orMissing);
    if (!entry?.isFile()) return null;
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)).catch(orMissing);
    if (!handle) return null;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino || stat.size > 2048) return null;
      const raw = await handle.readFile("utf8");
      let row;
      try { row = JSON.parse(raw); } catch { return null; }
      if (row?.version !== 1 || row.username !== username || typeof row.id !== "string" || !uuid.test(row.id)
        || typeof row.salt !== "string" || !/^[a-f0-9]{32}$/.test(row.salt)
        || typeof row.hash !== "string" || !/^[a-f0-9]{64}$/.test(row.hash)) return null;
      return row;
    } finally {
      await handle.close();
    }
  }

  async function register(raw, password) {
    const username = normalizeUsername(raw);
    if (!username) throw accountError(400, "用户名需为 3–24 个汉字、英文字母、数字、下划线或短横线。");
    if (username === "admin") throw accountError(400, "该用户名已保留。");
    if (!validPassword(password)) throw accountError(400, "密码需为 12–128 个字符，且不能全为空白。");

    const salt = randomBytes(16);
    const hash = await derive(password, salt);
    const row = { version: 1, id: randomUUID(), username, salt: salt.toString("hex"), hash: hash.toString("hex") };
    if (!(await hasDirectory())) {
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      await hasDirectory();
    }
    const temp = path.join(root, "." + randomUUID() + ".tmp");
    const handle = await fs.open(temp, "wx", 0o600);
    try {
      try {
        await handle.writeFile(JSON.stringify(row));
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Publish the complete record atomically without replacing another registration.
      await fs.link(temp, fileFor(username)).catch((error) => {
        if (error.code === "EEXIST") throw accountError(409, "该用户名已被使用。");
        throw error;
      });
    } finally {
      await fs.rm(temp, { force: true });
    }
    return identity(row);
  }

  async function authenticate(raw, password) {
    const username = normalizeUsername(raw);
    if (!username || username === "admin" || !validPassword(password)) return null;
    const row = await read(username);
    // Unknown users take the same expensive password verification path.
    const salt = row ? Buffer.from(row.salt, "hex") : dummySalt;
    const expected = row ? Buffer.from(row.hash, "hex") : dummyHash;
    const candidate = await derive(password, salt);
    return timingSafeEqual(candidate, expected) && row ? identity(row) : null;
  }

  return { register, authenticate };
}

module.exports = { createAccounts, normalizeUsername };
