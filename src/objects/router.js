"use strict";

const express = require("express");
const { createObjectProvider } = require("./provider");

const limits = { file: 10 * 1024 ** 2, total: 512 * 1024 ** 2, count: 1000 };
const fail = (res, status, error) => res.status(status).json({ error });

// Keys are scoped to the manager. No client can select a bucket or an absolute path.
function validKey(key) {
  if (typeof key !== "string" || !key || Buffer.byteLength(key) > 512 || key.normalize("NFC") !== key) return false;
  const parts = key.replace(/\/$/, "").split("/");
  return parts.length <= 16 && parts.every(part => part && part.trim() === part && !part.endsWith(".")
    && Buffer.byteLength(part) <= 200 && !/[\\:*?"<>|\p{C}]/u.test(part));
}

function createObjectRouter(env, client) {
  const provider = createObjectProvider(env, client);
  const router = express.Router();
  // Both URLs share a write lock per space. An explicit mode keeps concurrent tabs independent.
  const writing = new Set();
  router.use((req, res, next) => {
    if (req.blogUser?.role !== "admin") return fail(res, 403, "仅管理员可管理存储。");
    const mode = req.query.mode ?? "local";
    if (mode !== "local" && mode !== "cos") return fail(res, 400, "存储位置无效。");
    if (mode === "cos" && !provider.cosConfigured) return fail(res, 409, "请先配置对象存储的 COS 私有桶和密钥。");
    req.objectMode = mode;
    req.objectStore = provider.open(mode);
    next();
  });
  const raw = express.raw({ type: "application/octet-stream", inflate: false, limit: limits.file });
  const json = express.json({ limit: "8kb", inflate: false });
  const parse = (middleware, req, res) => new Promise((resolve, reject) => {
    middleware(req, res, err => err ? reject(err) : resolve());
  });

  router.get("/", async (req, res) => {
    res.json({
      mode: req.objectMode, objects: await req.objectStore.list(), limits, cosConfigured: provider.cosConfigured,
      capabilities: { upload: true, delete: req.objectMode === "local" },
    });
  });

  router.get("/download", async (req, res) => {
    const key = req.query.key;
    if (!validKey(key) || key.endsWith("/")) return fail(res, 400, "请指定有效的文件。");
    const file = await req.objectStore.get(key);
    if (!file) return fail(res, 404, "文件不存在，请刷新列表。");
    // Arbitrary data (including HTML and SVG) must never execute on the blog origin.
    res.set("Content-Security-Policy", "default-src 'none'; sandbox");
    res.attachment(key.split("/").at(-1)).type("application/octet-stream").send(file.body);
  });

  async function change(req, res) {
    const upload = req.method === "PUT";
    const remove = req.method === "DELETE";
    if (req.get("X-Blog-Request") !== "1" || !req.is(upload ? "application/octet-stream" : "application/json")) {
      return fail(res, 403, "请使用管理页提交操作。");
    }
    const { objectStore: store, objectMode: mode } = req;
    if (remove && mode === "cos") return fail(res, 501, "删除云端文件请使用 COS 控制台。");
    if (writing.has(mode)) return fail(res, 409, "正在保存其他更改，请稍后重试。");
    writing.add(mode);
    try {
      await parse(upload ? raw : json, req, res);
      const key = upload ? req.query.key : req.body?.key;
      if (!validKey(key) || (!remove && key.endsWith("/") === upload)) {
        return fail(res, 400, "请检查名称，避免空路径、末尾空格或特殊字符。");
      }
      if (upload && !req.body?.length) return fail(res, 400, "不能上传空文件。");
      const objects = await store.list();
      if (remove) {
        const etag = req.body?.etag;
        if (typeof etag !== "string" || !etag) return fail(res, 400, "缺少对象版本，请刷新。");
        if (key.endsWith("/") && objects.some(row => row.key !== key && row.key.startsWith(key))) {
          return fail(res, 409, "请先清空文件夹。");
        }
        await store.remove(key, etag);
        return res.json({ deleted: true });
      }
      const name = key.replace(/\/$/, "");
      const parent = name.slice(0, name.lastIndexOf("/") + 1);
      if (parent && !objects.some(row => row.key === parent)) {
        return fail(res, 409, "上级文件夹不存在，请刷新。");
      }
      if (objects.some(row => row.key === name || row.key === name + "/")) {
        return fail(res, 409, "同名文件或文件夹已存在，请换一个名称。");
      }
      const body = upload ? req.body : Buffer.alloc(0);
      if (objects.length >= limits.count || objects.reduce((sum, row) => sum + row.size, body.length) > limits.total) {
        return fail(res, 413, "已达到存储空间容量或对象数量上限。");
      }
      const object = await store.put(key, body);
      return res.status(201).json({ object });
    } catch (error) {
      if (error.status === 409) return fail(res, 409, "对象已更改，请刷新后重试。");
      if (error.status === 404) return fail(res, 404, "对象已不存在。");
      throw error;
    } finally {
      writing.delete(mode);
    }
  }

  router.put("/", change);
  router.post("/folders", change);
  router.delete("/", change);
  router.use((err, req, res, next) => {
    if (req.objectMode !== "cos" || res.headersSent) return next(err);
    if (err.status === 404) return fail(res, 404, "文件不存在，请刷新列表。");
    if (err.status === 409) return fail(res, 409, "云端对象已更改，请刷新重试。");
    if (err.status === 413) return fail(res, 413, "文件或列表超过限制。");
    if (err.status === 501) return fail(res, 501, "为防止覆盖，上传需要使用从未启用版本控制的 COS 桶。");
    if ([400, 415].includes(err.status)) return next(err);
    return fail(res, 502, "腾讯云 COS 操作失败，请检查配置、权限和网络。");
  });
  return router;
}

module.exports = { createObjectRouter, validKey };
