const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const attachmentKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[.](?:jpg|png|webp|gif|pdf|zip)$/;
const imageTypes = /[.](?:jpg|png|webp|gif)$/;
const maxFileSize = 10 * 1024 * 1024;
const types = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", pdf: "application/pdf", zip: "application/zip" };

async function inspectUpload(filename, body) {
  if (typeof filename !== "string" || !Buffer.isBuffer(body) || !body.length || body.length > maxFileSize) return null;
  const safe = filename.normalize("NFC").replace(/[\\\/:*?"<>|\p{C}]/gu, "_").trim();
  const match = /[.]([a-z]{2,5})$/i.exec(safe);
  if (!match) return null;
  const name = `${Array.from(safe.slice(0, match.index)).slice(0, 140).join("") || "attachment"}${match[0]}`;
  const suffix = match[1].toLowerCase();
  const extension = suffix === "jpeg" ? "jpg" : suffix;
  if (!extension || !Object.hasOwn(types, extension)) return null;
  const { fileTypeFromBuffer } = await import("file-type");
  const detected = await fileTypeFromBuffer(body).catch(() => null);
  if (detected?.ext !== extension || detected.mime !== types[extension]) return null;
  return { name, extension, size: body.length, type: types[extension] };
}

function createAttachmentStore(env = process.env, ownerId = "admin") {
  if (ownerId !== "admin" && (typeof ownerId !== "string" ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ownerId))) {
    throw new TypeError("Invalid attachment owner");
  }
  // Preserve legacy media paths while isolating each member's uploads.
  const base = path.resolve(env.BLOG_DATA_DIR || "./data", "attachments");
  const root = ownerId === "admin" ? base : path.join(base, ownerId);
  function directory(key) {
    if (typeof key !== "string" || !attachmentKey.test(key)) throw new TypeError("Invalid attachment key");
    return path.join(root, key);
  }

  async function get(key) {
    const file = path.join(directory(key), "metadata.json");
    try {
      const row = JSON.parse(await fs.readFile(file, "utf8"));
      const type = types[key.split(".").at(-1)];
      if (row.key !== key || row.type !== type || typeof row.name !== "string" || typeof row.createdAt !== "string"
        || !Number.isSafeInteger(row.size) || row.size < 1 || row.size > maxFileSize) throw new Error("Invalid attachment metadata");
      return { key, type, name: row.name, createdAt: row.createdAt, size: row.size };
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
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
      const attachment = await get(key);
      if (!attachment) return null;
      const body = await fs.readFile(path.join(directory(key), "content")).catch((error) => {
        if (error.code === "ENOENT") return null;
        throw error;
      });
      if (body && body.length !== attachment.size) throw new Error("Invalid attachment size");
      return body ? { attachment, body } : null;
    },
    async save(info, body) {
      const { extension, ...fields } = info;
      const key = `${randomUUID()}.${extension}`;
      const attachment = { ...fields, key, createdAt: new Date().toISOString() };
      await fs.mkdir(root, { recursive: true });
      const tmp = await fs.mkdtemp(path.join(root, ".upload-"));
      try {
        await fs.writeFile(path.join(tmp, "content"), body, { flag: "wx", mode: 0o600 });
        await fs.writeFile(path.join(tmp, "metadata.json"), JSON.stringify(attachment), { flag: "wx", mode: 0o600 });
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

module.exports = { attachmentKey, imageTypes, maxFileSize, inspectUpload, createAttachmentStore };
