"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createAttachmentProvider } = require("./attachments");
const { CosAttachmentError } = require("./cos-attachments");

class StorageSettingError extends Error {}

async function createAttachmentLibrary(env, client) {
  const file = path.resolve(env.BLOG_DATA_DIR || "./data", "attachment-location.json");
  const local = createAttachmentProvider({ ...env, BLOG_ATTACHMENT_STORAGE: "local" });
  const initial = env.BLOG_ATTACHMENT_STORAGE?.trim().toLowerCase() || "local";
  if (!["local", "cos"].includes(initial)) throw new Error("BLOG_ATTACHMENT_STORAGE 只能设置为 local 或 cos。");
  let cloud;
  try {
    cloud = createAttachmentProvider({ ...env, BLOG_ATTACHMENT_STORAGE: "cos" }, client);
  } catch (error) {
    if (initial === "cos") throw error;
  }

  // Before the first admin switch, keep the existing single-store behavior, including offline local use.
  let mode = initial;
  let switched = false;
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.size > 128) throw new Error("附件存储设置文件无效。");
    const state = JSON.parse(await fs.readFile(file, "utf8"));
    if (!["cos", "local"].includes(state?.mode)) throw new Error("附件存储设置无效。");
    mode = state.mode;
    switched = true;
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  function settings() {
    return { mode, cosConfigured: Boolean(cloud) };
  }

  async function select(next, stillAdmin) {
    if (next === mode) return settings();
    if (next === "cos") {
      if (!cloud) throw new StorageSettingError("请先配置文章附件的 COS 私有桶、地域和密钥。");
      await cloud.forOwner().checkAccess();
    }
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + "." + randomUUID() + ".tmp";
    try {
      await fs.writeFile(tmp, JSON.stringify({ mode: next }), { mode: 0o600, flag: "wx" });
      if (!stillAdmin()) throw new StorageSettingError("登录状态已改变，请重新登录。");
      await fs.rename(tmp, file);
    } finally {
      await fs.rm(tmp, { force: true });
    }
    mode = next;
    switched = true;
    return settings();
  }

  function forOwner(owner) {
    const disk = local.forOwner(owner);
    const remote = cloud?.forOwner(owner);
    function active() {
      if (mode === "local") return disk;
      if (!remote) throw new CosAttachmentError();
      return remote;
    }
    async function lookup(method, key) {
      if (!switched) return active()[method](key);
      const prior = await disk[method](key);
      if (prior) return prior;
      if (!remote) throw new CosAttachmentError();
      return remote[method](key);
    }
    return {
      // Evaluate the current target inside the server's serialized write, even for an upload already in flight.
      save: (info, body) => active().save(info, body),
      get: key => lookup("get", key),
      read: key => lookup("read", key),
      async listing() {
        const storage = mode;
        if (!switched) return { storage, attachments: await active().list() };
        const files = await disk.list();
        let others;
        try {
          if (!remote) throw new CosAttachmentError();
          others = await remote.list();
        } catch (error) {
          if (!(error instanceof CosAttachmentError)) throw error;
          return { storage, attachments: files, partial: true };
        }
        const keys = new Set(files.map(row => row.key));
        const attachments = files.concat(others.filter(row => !keys.has(row.key)));
        return { storage, attachments: attachments.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
      },
      async remove(key) {
        if (!switched) return active().remove(key);
        if (!remote) throw new CosAttachmentError();
        const [onDisk, inCloud] = await Promise.all([disk.get(key), remote.get(key)]);
        // An earlier manual migration can have left an identical backup in the other space.
        if (onDisk && inCloud) throw new StorageSettingError("此附件在两处均有副本，请先由管理员核对备份。");
        if (onDisk) return disk.remove(key);
        if (inCloud) return remote.remove(key);
      },
    };
  }
  return { forOwner, settings, select };
}

module.exports = { createAttachmentLibrary, StorageSettingError };
