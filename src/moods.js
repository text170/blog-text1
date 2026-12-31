"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const { randomUUID } = require("node:crypto");
const path = require("node:path");

const moods = Object.freeze(["开心", "平静", "期待", "感动", "疲惫", "焦虑", "难过", "生气"]);
const validVisibility = value => value === "private" || value === "friends";
const isId = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const failure = status => Object.assign(new Error("Mood entry unavailable"), { status });
const maxBody = 5000;
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

function validNote(mood, body) {
  return moods.includes(mood) && typeof body === "string" && body.length <= maxBody && body.isWellFormed();
}

function validTime(value) {
  if (typeof value !== "string" || value.length !== 24) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function serializeMood({ mood, body, visibility = "private", createdAt, updatedAt }) {
  return `---\nmood: ${mood}\nvisibility: ${visibility}\ncreatedAt: ${createdAt}\nupdatedAt: ${updatedAt}\n---\n${body}`;
}

async function read(dir, id) {
  const text = await readText(path.join(dir, id + ".md"));
  if (!text) return null;
  // Files written before sharing was introduced have no visibility field.
  const header = /^---\r?\nmood: (.+)\r?\n(?:visibility: (private|friends)\r?\n)?createdAt: (.+)\r?\nupdatedAt: (.+)\r?\n---\r?\n/.exec(text);
  if (!header) return null;
  const [, mood, visibility = "private", createdAt, updatedAt] = header;
  const body = text.slice(header[0].length);
  if (!validNote(mood, body) || !validTime(createdAt) || !validTime(updatedAt) || updatedAt < createdAt) return null;
  return { id, mood, body, visibility, createdAt, updatedAt };
}

function orMissing(error) {
  if (error.code === "ENOENT") return null;
  throw error;
}

async function readText(file) {
  const entry = await fs.lstat(file).catch(orMissing);
  if (!entry?.isFile() || entry.nlink !== 1) return null;
  const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0)).catch(orMissing);
  if (!handle) return null;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== entry.ino || stat.dev !== entry.dev ||
        stat.size > maxBody * 3 + 256) return null;
    const bytes = await handle.readFile();
    try { return utf8.decode(bytes); } catch { return null; }
  } finally {
    await handle.close();
  }
}

async function write(dir, name, text, creating = false) {
  const file = path.join(dir, name);
  const temp = path.join(dir, "." + randomUUID() + ".tmp");
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    if (creating) {
      // Publish a complete new file without replacing an existing path.
      await fs.link(temp, file).catch(error => {
        if (error.code === "EEXIST") throw failure(409);
        throw error;
      });
    } else {
      await fs.rename(temp, file);
    }
  } finally {
    await fs.rm(temp, { force: true });
  }
}

// Keep each owner's version checks and writes together across stores in this process.
const pending = new Map();
async function enqueue(dir, operation) {
  const result = (pending.get(dir) || Promise.resolve()).then(operation);
  const done = result.catch(() => {});
  pending.set(dir, done);
  try {
    return await result;
  } finally {
    if (pending.get(dir) === done) pending.delete(dir);
  }
}

function createMoodStore(env = process.env) {
  const base = path.resolve(env.BLOG_DATA_DIR || "./data");
  const root = path.join(base, "moods");

  async function withDirectory(owner, create, operation) {
    if (owner !== "admin" && !isId(owner)) throw failure(400);
    const dir = path.join(root, owner);
    return enqueue(dir, async () => {
      for (const part of [base, root, dir]) {
        let info = await fs.lstat(part).catch(orMissing);
        if (!info && create) {
          await fs.mkdir(part, { recursive: true, mode: 0o700 });
          info = await fs.lstat(part);
        }
        if (!info) return operation(null);
        if (!info.isDirectory()) throw failure(409);
      }
      return operation(dir);
    });
  }

  async function list(owner) {
    return withDirectory(owner, false, async dir => {
      if (!dir) return [];
      const entries = [];
      for (const name of await fs.readdir(dir)) {
        const id = name.slice(0, -3);
        if (!name.endsWith(".md") || !isId(id)) continue;
        const entry = await read(dir, id);
        if (entry) entries.push(entry);
      }
      return entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    });
  }

  async function get(owner, id) {
    if (!isId(id)) throw failure(400);
    return withDirectory(owner, false, dir => dir ? read(dir, id) : null);
  }

  async function getProfile(owner) {
    return withDirectory(owner, false, async dir => {
      if (!dir) return null;
      const text = await readText(path.join(dir, "profile.md"));
      if (!text) return null;
      const fields = /^---\r?\nmood: (.+)\r?\nvisibility: (private|friends)\r?\n---\r?\n?$/.exec(text);
      if (!fields || !moods.includes(fields[1])) return null;
      return { mood: fields[1], visibility: fields[2] };
    });
  }

  async function setProfile(owner, input) {
    const { mood, visibility = "private" } = input || {};
    if ((mood !== "" && !moods.includes(mood)) || !validVisibility(visibility)) throw failure(400);
    return withDirectory(owner, mood !== "", async dir => {
      if (!dir) return null;
      const file = path.join(dir, "profile.md");
      const info = await fs.lstat(file).catch(orMissing);
      if (info && (!info.isFile() || info.nlink !== 1)) throw failure(409);
      if (mood === "") {
        if (info) await fs.unlink(file);
        return null;
      }
      await write(dir, "profile.md", `---\nmood: ${mood}\nvisibility: ${visibility}\n---\n`, !info);
      return { mood, visibility };
    });
  }

  async function change(owner, id, previousUpdatedAt, operation) {
    if (!isId(id) || !validTime(previousUpdatedAt)) throw failure(400);
    return withDirectory(owner, false, async dir => {
      const current = dir && await read(dir, id);
      if (!current) throw failure(404);
      if (current.updatedAt !== previousUpdatedAt) throw failure(409);
      return operation(dir, current);
    });
  }

  async function save(owner, input, id, previousUpdatedAt) {
    const { mood, body, visibility } = input || {};
    if (!validNote(mood, body) || (visibility !== undefined && !validVisibility(visibility))) throw failure(400);
    if (id === undefined) {
      if (previousUpdatedAt !== undefined) throw failure(400);
      return withDirectory(owner, true, async dir => {
        const now = new Date().toISOString();
        const entry = { id: randomUUID(), mood, body, visibility: visibility ?? "private", createdAt: now, updatedAt: now };
        await write(dir, entry.id + ".md", serializeMood(entry), true);
        return entry;
      });
    }
    return change(owner, id, previousUpdatedAt, async (dir, current) => {
      const updatedAt = new Date(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)).toISOString();
      const entry = { ...current, mood, body, visibility: visibility ?? current.visibility, updatedAt };
      await write(dir, entry.id + ".md", serializeMood(entry));
      return entry;
    });
  }

  async function remove(owner, id, previousUpdatedAt) {
    return change(owner, id, previousUpdatedAt, dir => fs.unlink(path.join(dir, id + ".md")));
  }

  return { list, get, save, remove, getProfile, setProfile };
}

module.exports = { createMoodStore, moods, serializeMood };
