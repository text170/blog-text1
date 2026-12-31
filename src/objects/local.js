"use strict";

const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { createHash, randomUUID } = require("node:crypto");

// The object key is metadata only. Even folder markers occupy one regular file.
const filename = (key) => createHash("sha256").update(JSON.stringify(key)).digest("hex") + ".obj";
const objectFile = /^[a-f0-9]{64}\.obj$/;
const maxHeader = 16 * 1024;
const missing = () => Object.assign(new Error("Object not found"), { status: 404 });
const conflict = () => Object.assign(new Error("Object already exists or has changed"), { status: 409 });

function orMissing(error) {
  if (error.code === "ENOENT") return null;
  throw error;
}

async function readBytes(handle, length) {
  const bytes = Buffer.alloc(length);
  for (let offset = 0; offset < length;) {
    const { bytesRead } = await handle.read(bytes, offset, length - offset, null);
    if (!bytesRead) throw new Error("Truncated local object");
    offset += bytesRead;
  }
  return bytes;
}

function createLocalObjects(env = process.env, userId = null) {
  if (userId !== null && (typeof userId !== "string" || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(userId))) {
    throw new TypeError("Invalid storage owner");
  }
  // Retain the original administrator's directory, without migrating any files.
  const root = path.resolve(env.BLOG_DATA_DIR || "./data", userId ? "cos-user-" + userId : "cos-mock");

  async function hasDirectory() {
    const info = await fs.lstat(root).catch(orMissing);
    if (!info) return false;
    if (!info.isDirectory()) throw new Error("Unsafe local object directory");
    return true;
  }

  // Each record is a 4-byte JSON length, the JSON header, then the raw body.
  async function read(name, includeBody = false) {
    const file = path.join(root, name);
    const entry = await fs.lstat(file).catch(orMissing);
    if (!entry?.isFile()) return null;
    const handle = await fs.open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0)).catch(orMissing);
    if (!handle) return null;
    try {
      // Windows lacks O_NOFOLLOW. Check the opened file before reading any data.
      const stat = await handle.stat();
      if (!stat.isFile() || stat.dev !== entry.dev || stat.ino !== entry.ino) return null;
      const length = (await readBytes(handle, 4)).readUInt32BE();
      if (length > maxHeader) throw new Error("Invalid local object header");
      const { key, size, updatedAt, etag } = JSON.parse(await readBytes(handle, length));
      if (typeof key !== "string" || filename(key) !== name || size < 0 || size !== stat.size - length - 4
        || typeof updatedAt !== "string" || !Number.isFinite(Date.parse(updatedAt))
        || typeof etag !== "string" || !/^[a-f0-9-]{36}$/.test(etag)) {
        throw new Error("Invalid local object metadata");
      }
      const metadata = { key, size, updatedAt, etag };
      if (includeBody) metadata.body = await readBytes(handle, size);
      return metadata;
    } finally {
      await handle.close();
    }
  }

  async function list() {
    if (!(await hasDirectory())) return [];
    const names = (await fs.readdir(root)).filter((name) => objectFile.test(name));
    const items = [];
    for (let i = 0; i < names.length; i += 16) {
      const batch = await Promise.all(names.slice(i, i + 16).map((name) => read(name)));
      items.push(...batch.filter(Boolean));
    }
    return items;
  }

  async function get(key) {
    return await hasDirectory() ? read(filename(key), true) : null;
  }

  async function put(key, body) {
    const metadata = { key, size: body.length, updatedAt: new Date().toISOString(), etag: randomUUID() };
    const header = Buffer.from(JSON.stringify(metadata));
    if (header.length > maxHeader) throw new RangeError("Local object header too large");
    const length = Buffer.alloc(4);
    length.writeUInt32BE(header.length);
    if (!(await hasDirectory())) {
      await fs.mkdir(root, { recursive: true, mode: 0o700 });
      await hasDirectory();
    }
    const temp = path.join(root, "." + randomUUID() + ".tmp");
    const handle = await fs.open(temp, "wx", 0o600);
    try {
      try {
        await handle.writeFile([length, header, body]);
        await handle.sync();
      } finally {
        await handle.close();
      }
      // Publishing a hard link is atomic and cannot replace an existing key.
      await fs.link(temp, path.join(root, filename(key))).catch((error) => {
        if (error.code === "EEXIST") throw conflict();
        throw error;
      });
    } finally {
      await fs.rm(temp, { force: true });
    }
    return metadata;
  }

  async function remove(key, etag) {
    const name = filename(key);
    const item = await hasDirectory() && await read(name);
    if (!item) throw missing();
    if (item.etag !== etag) throw conflict();
    await fs.unlink(path.join(root, name)).catch((error) => {
      if (error.code === "ENOENT") throw missing();
      throw error;
    });
  }

  return { list, get, put, remove };
}

module.exports = { createLocalObjects };
