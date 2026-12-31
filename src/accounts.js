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

async function passwordRecord(password) {
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  return { salt: salt.toString("hex"), hash: hash.toString("hex") };
}

async function matches(password, row) {
  // Unknown accounts still use the same verification path.
  const salt = row ? Buffer.from(row.salt, "hex") : dummySalt;
  const expected = row ? Buffer.from(row.hash, "hex") : dummyHash;
  return timingSafeEqual(await derive(password, salt), expected) && !!row;
}

async function adminHash(password) {
  if (typeof password !== "string" || !password.isWellFormed() || !password.trim() ||
      Array.from(password).length < 12 || password.length > 1024) {
    throw new Error("管理员密码需要 12–1024 个字符，且不能全为空白。");
  }
  const { salt, hash } = await passwordRecord(password);
  return `scrypt-v1:${salt}:${hash}`;
}

async function adminVerifier(env) {
  let record;
  if (env.BLOG_ADMIN_PASSWORD_HASH) {
    const parts = /^scrypt-v1:([0-9a-f]{32}):([0-9a-f]{64})$/.exec(env.BLOG_ADMIN_PASSWORD_HASH);
    if (!parts) throw new Error("BLOG_ADMIN_PASSWORD_HASH 格式不正确。");
    record = { salt: parts[1], hash: parts[2] };
  } else if (env.BLOG_ADMIN_PASSWORD) {
    // Compatibility for installations still supplying a password at startup.
    record = await passwordRecord(env.BLOG_ADMIN_PASSWORD);
  } else return null;
  return candidate => typeof candidate === "string" && candidate.length <= 1024 &&
    candidate.isWellFormed() && matches(candidate, record);
}

function createAccounts(env = process.env) {
  const root = path.resolve(env.BLOG_DATA_DIR || "./data", "accounts");
  const changing = new Set();
  const fileFor = (username) => path.join(root, createHash("sha256").update(username).digest("hex") + ".json");

  async function hasDirectory() {
    const entry = await fs.lstat(root).catch(orMissing);
    if (!entry) return false;
    if (!entry.isDirectory()) throw new Error("账号目录不可用。");
    return true;
  }

  async function read(username) {
    if (!(await hasDirectory())) return null;
    return readRecord(fileFor(username), username);
  }

  async function readRecord(file, expectedName) {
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
      if (row?.version !== 1 || !row.username || normalizeUsername(row.username) !== row.username
        || row.username === "admin" || (expectedName && row.username !== expectedName) || fileFor(row.username) !== file
        || (row.disabled !== undefined && typeof row.disabled !== "boolean")
        || typeof row.id !== "string" || !uuid.test(row.id)
        || typeof row.salt !== "string" || !/^[a-f0-9]{32}$/.test(row.salt)
        || typeof row.hash !== "string" || !/^[a-f0-9]{64}$/.test(row.hash)) return null;
      return row;
    } finally {
      await handle.close();
    }
  }

  async function listMembers() {
    if (!(await hasDirectory())) return [];
    const members = [];
    const entries = await fs.readdir(root, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/.test(entry.name)) continue;
      const row = await readRecord(path.join(root, entry.name));
      if (row) members.push({ ...identity(row), disabled: row.disabled ?? false });
    }
    return members.sort((a, b) => a.username.localeCompare(b.username, "zh-CN"));
  }

  async function withChange(username, action) {
    if (changing.has(username)) throw accountError(409, "该账号正在更新，请稍后再试。");
    changing.add(username);
    try {
      return await action();
    } finally {
      changing.delete(username);
    }
  }

  async function setDisabled(username, disabled, stillSignedIn) {
    if (!username || normalizeUsername(username) !== username || username === "admin" || typeof disabled !== "boolean") {
      throw accountError(400, "请指定普通成员和有效的账号状态。");
    }
    return withChange(username, async () => {
      const row = await read(username);
      if (!row) throw accountError(404, "未找到该成员。");
      if ((row.disabled ?? false) !== disabled) await writeRecord({ ...row, disabled }, stillSignedIn);
      return identity(row);
    });
  }

  async function register(raw, password) {
    const username = normalizeUsername(raw);
    if (!username) throw accountError(400, "用户名需为 3–24 个汉字、英文字母、数字、下划线或短横线。");
    if (username === "admin") throw accountError(400, "该用户名已保留。");
    if (!validPassword(password)) throw accountError(400, "密码需为 12–128 个字符，且不能全为空白。");

    const row = { version: 1, id: randomUUID(), username, ...await passwordRecord(password) };
    if (!(await hasDirectory())) {
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      await hasDirectory();
    }
    await withChange(username, () => writeRecord(row));
    return identity(row);
  }

  async function writeRecord(row, canReplace) {
    const temp = path.join(root, "." + randomUUID() + ".tmp");
    const handle = await fs.open(temp, "wx", 0o600);
    try {
      try {
        await handle.writeFile(JSON.stringify(row));
        await handle.sync();
      } finally {
        await handle.close();
      }
      if (canReplace) {
        if (!canReplace()) throw accountError(401, "登录已过期，请重新登录。");
        await fs.rename(temp, fileFor(row.username));
        return;
      }
      // Registration must never replace an existing record.
      await fs.link(temp, fileFor(row.username)).catch((error) => {
        if (error.code === "EEXIST") throw accountError(409, "该用户名已被使用。");
        throw error;
      });
    } finally {
      await fs.rm(temp, { force: true });
    }
  }

  async function authenticate(raw, password) {
    const username = normalizeUsername(raw);
    if (!username || username === "admin" || !validPassword(password)) return null;
    const row = await read(username);
    if (!await matches(password, row) || row.disabled) return null;
    // Credentials or access may have changed while scrypt was running.
    const latest = await read(username);
    if (latest?.salt !== row.salt || latest.id !== row.id || latest.disabled || changing.has(username)) return null;
    return identity(latest);
  }

  async function find(raw) {
    const username = normalizeUsername(raw);
    if (!username) return null;
    if (username === "admin") {
      return env.BLOG_ADMIN_PASSWORD_HASH || env.BLOG_ADMIN_PASSWORD ? { username, role: "admin" } : null;
    }
    const row = await read(username);
    return row ? identity(row) : null;
  }

  async function changePassword(user, currentPassword, newPassword, stillSignedIn) {
    const { username } = user;
    if (!validPassword(newPassword)) throw accountError(400, "新密码需为 12–128 个字符，且不能全为空白。");
    return withChange(username, async () => {
      const row = await read(username);
      if (row?.disabled) throw accountError(401, "登录已过期，请重新登录。");
      if (!row || row.id !== user.id || !validPassword(currentPassword) || !await matches(currentPassword, row)) {
        throw accountError(400, "当前密码不正确。");
      }
      if (currentPassword === newPassword) throw accountError(400, "请使用与当前密码不同的新密码。");
      const replacement = await passwordRecord(newPassword);
      await writeRecord({ ...row, ...replacement }, stillSignedIn);
    });
  }

  return { register, authenticate, changePassword, find, listMembers, setDisabled };
}

module.exports = { createAccounts, normalizeUsername, adminHash, adminVerifier };
