const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const { attachmentKey, imageTypes, maxFileSize, types, inspectUpload, validateOwner } = require("./attachment-format");
const { createCosAttachments } = require("./cos-attachments");
const { validPacking, packAttachment, unpackAttachment } = require("./attachment-packing");

function createAttachmentProvider(env = process.env, client) {
  const mode = env.BLOG_ATTACHMENT_STORAGE?.trim().toLowerCase() || "local";
  if (!["local", "cos"].includes(mode)) throw new Error("BLOG_ATTACHMENT_STORAGE 只能设置为 local 或 cos。");
  const forOwner = mode === "cos" ? createCosAttachments(env, client) : (ownerId = "admin") => {
    validateOwner(ownerId);
    return createLocalAttachmentStore(env, ownerId);
  };
  return { mode, forOwner };
}

function createAttachmentStore(env, ownerId) {
  return createAttachmentProvider(env).forOwner(ownerId);
}

function createLocalAttachmentStore(env, ownerId) {
  // Preserve legacy media paths while isolating each member's uploads.
  const base = path.resolve(env.BLOG_DATA_DIR || "./data", "attachments");
  const root = ownerId === "admin" ? base : path.join(base, ownerId);
  function directory(key) {
    if (typeof key !== "string" || !attachmentKey.test(key)) throw new TypeError("Invalid attachment key");
    return path.join(root, key);
  }

  async function record(key) {
    const file = path.join(directory(key), "metadata.json");
    try {
      const row = JSON.parse(await fs.readFile(file, "utf8"));
      const type = types[key.split(".").at(-1)];
      const storedSize = row.encoding === undefined ? row.size : row.storedSize;
      if (row.key !== key || row.type !== type || typeof row.name !== "string" || typeof row.createdAt !== "string"
        || !validPacking(row, row.encoding, storedSize)) throw new Error("Invalid attachment metadata");
      const attachment = { key, type, name: row.name, createdAt: row.createdAt, size: row.size };
      return { attachment, encoding: row.encoding, storedSize };
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  async function get(key) {
    return (await record(key))?.attachment ?? null;
  }

  return {
    get,
    async list() {
      const entries = await fs.readdir(root, { withFileTypes: true }).catch((error) => {
        if (error.code === "ENOENT") return [];
        throw error;
      });
      const keys = entries.filter((entry) => entry.isDirectory() && attachmentKey.test(entry.name)).map(({ name }) => name);
      const results = [];
      for (let i = 0; i < keys.length; i += 16) results.push(...await Promise.all(keys.slice(i, i + 16).map(get)));
      return results.filter(Boolean).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    },
    async read(key) {
      const item = await record(key);
      if (!item) return null;
      const handle = await fs.open(path.join(directory(key), "content"), "r").catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (!handle) return null;
      let bytes;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size !== item.storedSize) throw new Error("Invalid attachment size");
        bytes = await handle.readFile();
      } finally {
        await handle.close();
      }
      return unpackAttachment(item, bytes);
    },
    async save(info, body) {
      const { extension, ...fields } = info;
      const key = `${randomUUID()}.${extension}`;
      const attachment = { ...fields, key, createdAt: new Date().toISOString() };
      const { bytes, encoding } = await packAttachment(attachment, body);
      const row = encoding ? { ...attachment, encoding, storedSize: bytes.length } : attachment;
      await fs.mkdir(root, { recursive: true });
      const tmp = await fs.mkdtemp(path.join(root, ".upload-"));
      try {
        await fs.writeFile(path.join(tmp, "content"), bytes, { flag: "wx", mode: 0o600 });
        await fs.writeFile(path.join(tmp, "metadata.json"), JSON.stringify(row), { flag: "wx", mode: 0o600 });
        await fs.rename(tmp, directory(key));
      } finally {
        await fs.rm(tmp, { recursive: true, force: true });
      }
      return attachment;
    },
    async remove(key) {
      const dir = directory(key);
      await fs.rm(dir, { recursive: true, force: true });
    },
  };
}

module.exports = { attachmentKey, imageTypes, maxFileSize, inspectUpload, createAttachmentStore, createAttachmentProvider };
