const express = require("express");
const { randomUUID } = require("node:crypto");
const { gunzip } = require("node:zlib");
const { promisify } = require("node:util");
const unpack = promisify(gunzip);
const { createAuth, privateResponse } = require("./auth");
const path = require("node:path");
const { marked } = require("marked");
const sanitize = require("sanitize-html");
const { zipSync } = require("fflate");
const { startBlog } = require("./transport");
const { createStorage } = require("./storage");
const { createArticleIndex, publicArticle, withAuthor } = require("./article-index");
const { buildFeed } = require("./feed");
const { createMoodRouter } = require("./moods-router");
const { moods } = require("./moods");
const { createSocial } = require("./social");
const { createObjectRouter } = require("./objects/router");
const { validImageSource } = require("./image-source");
const { attachmentKey, imageTypes, maxFileSize, inspectUpload } = require("./attachments");
const { createAttachmentLibrary, StorageSettingError } = require("./attachment-library");
const { CosAttachmentError } = require("./cos-attachments");

const publicDir = path.join(__dirname, "..", "public");
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const maxBody = 50_000;
const fail = (res, status, error) => res.status(status).json({ error });
const accountId = user => user.role === "admin" ? "admin" : user.id;
const owns = (user, article) => !!user && article?.authorId === accountId(user) && article.author === user.username;
const writerArticle = ({ authorId, ...article }) => article;

const markdownOptions = {
    allowedTags: [...sanitize.defaults.allowedTags, "img", "del"],
    allowedAttributes: {
      a: ["href", "title"],
      img: ["src", "alt", "title", "loading", "referrerpolicy"],
      code: ["class"],
    },
    allowedClasses: { code: ["language-*"] },
    allowedSchemes: ["https", "mailto"],
    allowedSchemesByTag: { img: ["https", "data"] },
    allowProtocolRelative: false,
    transformTags: { img: cleanImage },
};

function cleanImage(tagName, attribs) {
  if (!validImageSource(attribs.src)) delete attribs.src;
  return { tagName, attribs: { ...attribs, loading: "lazy", referrerpolicy: "no-referrer" } };
}

const mediaPath = "/media/";
const localMediaUrl = (key) => `${mediaPath}${key}`;
function renderMarkdown(body, { mediaUrl = localMediaUrl } = {}) {
  const html = sanitize(marked.parse(body), markdownOptions);
  if (!html.includes(mediaPath)) return html;
  // Inspect only the attributes that survived sanitization, not examples in code blocks.
  function rewrite(tagName, attribs) {
    const attr = tagName === "img" ? "src" : "href";
    const value = attribs[attr];
    const key = value?.startsWith(mediaPath) ? value.slice(mediaPath.length) : "";
    if (attachmentKey.test(key)) {
      const url = tagName === "img" && !imageTypes.test(key) ? null : mediaUrl(key);
      if (url) {
        attribs[attr] = url;
        if (tagName === "a" && !imageTypes.test(key)) attribs.download = "";
      } else delete attribs[attr];
    }
    return { tagName, attribs };
  }
  return sanitize(html, {
    ...markdownOptions,
    allowedAttributes: { ...markdownOptions.allowedAttributes, a: ["href", "title", "download"] },
    transformTags: { a: rewrite, img: rewrite },
  });
}

function mediaReferences(body) {
  const keys = new Set();
  // A local URL can also be spelled with HTML entities, e.g. /m&#101;dia/.
  if (!body.includes("media") && !body.includes("&")) return keys;
  renderMarkdown(body, { mediaUrl(key) { keys.add(key); return localMediaUrl(key); } });
  return keys;
}

function articleInput(input, previous) {
  if (!input || Array.isArray(input) || typeof input !== "object") return null;
  const { title, summary, body, status, mood = previous?.mood ?? "", visibility = previous?.visibility ?? "public" } = input;
  if (typeof title !== "string" || !title.trim() || title.trim().length > 120
    || (mood !== "" && !moods.includes(mood)) || !["public", "friends", "private"].includes(visibility)
    || typeof summary !== "string" || summary.trim().length > 300
    || typeof body !== "string" || body.length > maxBody
    || !["draft", "published"].includes(status)
    || (status === "published" && !body.trim())) return null;
  return { title: title.trim(), summary: summary.trim(), body, status, mood, visibility };
}

async function createApp(env = process.env, injectedStorage, { listenHost, secureCookies = false, attachmentClient, objectClient } = {}) {
  const production = env.NODE_ENV === "production";
  const password = env.BLOG_ADMIN_PASSWORD_HASH ? "" : env.BLOG_ADMIN_PASSWORD ?? "";
  const allowShortLocalPassword = !production && listenHost === "127.0.0.1"
    && env.BLOG_ALLOW_SHORT_LOCAL_PASSWORD === "true";
  if (password.length > 1024 || (password && (!password.trim() || !password.isWellFormed()
      || (password.length < 12 && !allowShortLocalPassword)))) {
    throw new Error("BLOG_ADMIN_PASSWORD 需要 12–1024 个字符。");
  }
  if (production && !password && !env.BLOG_ADMIN_PASSWORD_HASH) {
    throw new Error("公网部署前必须配置 BLOG_ADMIN_PASSWORD_HASH 或 BLOG_ADMIN_PASSWORD。");
  }
  const app = express();
  const attachments = await createAttachmentLibrary(env, attachmentClient);
  const store = injectedStorage ?? await createStorage(env);
  const articleIndex = createArticleIndex(store, mediaReferences);
  const auth = await createAuth(env, production || secureCookies);
  const social = createSocial(env);
  function canRead(article, user, friends) {
    if (article.visibility === undefined || article.visibility === "public" || owns(user, article)) return true;
    return article.visibility === "friends" && !!article.author && friends?.get(article.authorId) === article.author;
  }
  async function readable(req, article) {
    if (!article || article.status !== "published") return false;
    const user = auth.current(req);
    if (canRead(article, user)) return true;
    if (!user || article.visibility !== "friends") return false;
    const friends = await social.friendsById(user);
    return auth.current(req) === user && canRead(article, user, friends);
  }
  const { adminOnly } = auth;
  let mediaWrite = Promise.resolve();
  let archiving = false;
  function serializeMediaChange(run) {
    const next = mediaWrite.then(run);
    mediaWrite = next.catch(() => {});
    return next;
  }

  app.disable("x-powered-by");
  if (production) {
    if (env.BLOG_TRUST_PROXY === "true") app.set("trust proxy", 1);
    app.use((req, res, next) => {
      if (!req.secure) return fail(res, 403, "仅接受 HTTPS 请求。");
      res.set("Strict-Transport-Security", "max-age=31536000");
      next();
    });
  }
  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https: data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    next();
  });
  app.get("/healthz", (_req, res) => res.json({ ok: true }));

  function sendAttachment(file, req, res, download = false) {
    if (!file) return fail(res, 404, "未找到该附件。");
    if (download || !imageTypes.test(file.attachment.key)) res.attachment(file.attachment.name);
    if (file.gzip) {
      res.vary("Accept-Encoding");
      if (req.get("Accept-Encoding") && req.acceptsEncodings("gzip", "identity") === "gzip") {
        return res.type(file.attachment.type).set("Content-Encoding", "gzip").send(file.gzip);
      }
    }
    return res.type(file.attachment.type).send(file.body);
  }

  app.get("/media/:key", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { key } = req.params;
    if (!attachmentKey.test(key)) return fail(res, 404, "未找到该附件。");
    const index = await articleIndex.read();
    const source = index.mediaAccess.get(key);
    if (!await readable(req, source)) return fail(res, 404, "未找到该附件。");
    const file = await attachments.forOwner(source.authorId).read(key);
    // A withdrawal can finish while the file is being read.
    if (!articleIndex.isCurrent(index) || !index.media.get(key)) {
      const latest = (await articleIndex.read()).mediaAccess.get(key);
      if (!latest || latest.authorId !== source.authorId || !await readable(req, latest)) {
        return fail(res, 404, "未找到该附件。");
      }
    }
    return sendAttachment(file, req, res);
  });

  app.use("/api/articles", (req, res, next) => {
    res.vary("Cookie").set("Cache-Control", req.headers.cookie ? "private, no-store" : "no-cache");
    next();
  });

  app.get("/api/articles", async (req, res) => {
    const { published, restricted } = await articleIndex.read();
    const user = auth.current(req);
    if (!user || !restricted.length) return res.json({ articles: published });
    const friends = restricted.some(row => row.visibility === "friends" && !owns(user, row))
      ? await social.friendsById(user) : null;
    if (auth.current(req) !== user) return res.json({ articles: published });
    const visible = restricted.filter(row => canRead(row, user, friends)).map(publicArticle);
    const articles = published.concat(visible).sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
    res.json({ articles });
  });

  app.get("/feed.xml", async (req, res) => {
    const base = env.BLOG_DOMAIN ? `https://${env.BLOG_DOMAIN}/` : `${req.protocol}://127.0.0.1:${req.socket.localPort}/`;
    const entries = (await articleIndex.read()).published;
    res.set("Cache-Control", "no-cache").type("application/atom+xml").send(buildFeed(entries, base));
  });

  app.get("/api/articles/:id", async (req, res) => {
    const article = uuidPattern.test(req.params.id) ? withAuthor(await store.get(req.params.id)) : null;
    if (!await readable(req, article)) {
      return fail(res, 404, "未找到该文章。");
    }
    res.json({ article: { ...publicArticle(article), html: renderMarkdown(article.body) } });
  });

  const objects = createObjectRouter(env, objectClient);
  app.use("/api/auth", auth.router);
  app.use("/api/social", privateResponse, auth.requireUser, social.router);
  app.use("/api/moods", privateResponse, auth.requireUser, createMoodRouter(env, social));
  app.use("/api/objects", privateResponse, adminOnly, objects);
  const admin = express.Router();
  app.use("/api/admin", privateResponse, admin);
  admin.use("/objects", adminOnly, objects);
  const jsonWrite = [(req, res, next) => {
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)
      && (req.get("X-Blog-Request") !== "1" || !req.is("application/json"))) {
      return fail(res, 403, "请求必须使用 JSON 并携带博客请求标记。");
    }
    next();
  }, express.json({ limit: "384kb", inflate: false })];

  admin.get("/session", auth.adminSession);
  admin.post("/login", jsonWrite, auth.adminLogin);
  admin.post("/logout", jsonWrite, auth.adminLogout);
  admin.get("/attachment-storage", adminOnly, (_req, res) => res.json(attachments.settings()));
  admin.put("/attachment-storage", adminOnly, jsonWrite, (req, res) => serializeMediaChange(async () => {
    if (!["local", "cos"].includes(req.body?.mode) || Object.keys(req.body).length !== 1) {
      return fail(res, 400, "请选择服务器本地或腾讯云 COS。");
    }
    const stillAdmin = () => auth.current(req) === req.blogUser;
    if (!stillAdmin()) return fail(res, 401, "请重新登录。");
    return res.json(await attachments.select(req.body.mode, stillAdmin));
  }));

  // The legacy admin endpoints and the member studio share one owner-scoped router.
  const writer = express.Router();
  admin.use(adminOnly, writer);
  app.use("/api/writer", privateResponse, auth.requireUser, writer);
  writer.use((req, res, next) => {
    const expected = req.get("X-Blog-Author");
    if (expected !== undefined && expected !== encodeURIComponent(req.blogUser.username)) {
      return fail(res, 409, "登录账号已切换，请刷新页面后再写作。");
    }
    req.attachments = attachments.forOwner(accountId(req.blogUser));
    next();
  });
  writer.post("/attachments", (req, res, next) => {
    if (req.get("X-Blog-Request") !== "1" || !req.is("application/octet-stream")) {
      return fail(res, 403, "附件上传必须携带博客请求标记。");
    }
    const encoding = (req.get("Content-Encoding") || "identity").toLowerCase();
    if (!["identity", "gzip"].includes(encoding)) return fail(res, 415, "不支持此附件编码。");
    // Limit both the wire size and the decompressed bytes before validating the file signature.
    req.packedUpload = encoding === "gzip";
    if (req.packedUpload) delete req.headers["content-encoding"];
    next();
  }, express.raw({ type: "application/octet-stream", limit: maxFileSize, inflate: false }), async (req, res) => {
    let filename;
    try { filename = decodeURIComponent(req.get("X-Blog-Filename") ?? ""); }
    catch { return fail(res, 400, "附件文件名格式不正确。"); }
    if (req.packedUpload) {
      try {
        req.body = await unpack(req.body, { maxOutputLength: maxFileSize });
      } catch (error) {
        if (error.code === "ERR_BUFFER_TOO_LARGE") return fail(res, 413, "附件解压后超过 10 MiB。");
        return fail(res, 400, "附件传输数据不完整，请重新上传。");
      }
    }
    const info = await inspectUpload(filename, req.body);
    if (!info) return fail(res, 415, "仅支持有效的 JPEG、PNG、WebP、GIF、PDF 和 ZIP 附件。");
    const attachment = await serializeMediaChange(() => req.attachments.save(info, req.body));
    return res.status(201).json({ attachment });
  });
  writer.use(jsonWrite);
  writer.get("/moods", (_req, res) => res.json({ moods }));

  writer.get("/attachments", async (req, res) => res.json(await req.attachments.listing()));
  writer.post("/attachments/archive", async (req, res) => {
    const { keys } = req.body ?? {};
    if (!Array.isArray(keys) || !keys.length || keys.length > 20
      || keys.some((key) => typeof key !== "string" || !attachmentKey.test(key))) {
      return fail(res, 400, "每个 ZIP 请选择 1–20 个有效附件。");
    }
    if (archiving) return fail(res, 429, "正在打包其他附件，请稍后重试。");
    archiving = true;
    try {
      const unique = [...new Set(keys)];
      const metadata = await Promise.all(unique.map(req.attachments.get));
      if (metadata.some((row) => !row)) return fail(res, 404, "所选附件已不存在。");
      if (metadata.reduce((sum, item) => sum + item.size, 0) > 50 * 1024 * 1024) {
        return fail(res, 413, "每个 ZIP 的原始附件总大小不能超过 50 MiB。");
      }
      const entries = Object.create(null);
      for (const [i, key] of unique.entries()) {
        const file = await req.attachments.read(key);
        if (!file) return fail(res, 404, "所选附件已不存在。");
        entries[`${String(i + 1).padStart(2, "0")}-${file.attachment.name}`] = file.body;
      }
      // These formats are usually already compressed; store entries without expensive recompression.
      const zip = zipSync(entries, { level: 0 });
      return res.attachment("blog-attachments.zip").send(Buffer.from(zip.buffer, zip.byteOffset, zip.byteLength));
    } finally {
      archiving = false;
    }
  });
  writer.get("/attachments/:key", async (req, res) => {
    const { key } = req.params;
    const file = attachmentKey.test(key) ? await req.attachments.read(key) : null;
    return sendAttachment(file, req, res, req.query.download === "1");
  });
  writer.delete("/attachments/:key", (req, res) => serializeMediaChange(async () => {
    const { key } = req.params;
    if (!attachmentKey.test(key) || !(await req.attachments.get(key))) return fail(res, 404, "未找到该附件。");
    // Check even out-of-process edits before an irreversible removal.
    articleIndex.invalidate();
    if ((await articleIndex.read()).media.has(key)) {
      return fail(res, 409, "仍有文章引用此附件。请先移除引用并保存文章。");
    }
    await req.attachments.remove(key);
    return res.json({ deleted: true });
  }));

  writer.get("/articles", async (req, res) => {
    const { admin: rows } = await articleIndex.read();
    res.json({ articles: rows.filter(row => owns(req.blogUser, row)).map(writerArticle) });
  });
  writer.get("/articles/:id", async (req, res) => {
    const article = uuidPattern.test(req.params.id) ? withAuthor(await store.get(req.params.id)) : null;
    if (!owns(req.blogUser, article)) return fail(res, 404, "未找到该文章。");
    res.json({ article: writerArticle(article) });
  });
  writer.post("/preview", (req, res) => {
    if (typeof req.body?.body !== "string" || req.body.body.length > maxBody) {
      return fail(res, 400, "正文不能超过 50,000 个字符。");
    }
    res.json({ html: renderMarkdown(req.body.body, { mediaUrl: (key) => `${req.baseUrl}/attachments/${key}` }) });
  });

  async function saveArticle(req, res, previous) {
    const input = articleInput(req.body, previous);
    if (!input) {
      return fail(res, 400, "请检查标题（1–120 字）、摘要（最多 300 字）和正文（最多 50,000 字）；发布时正文不能为空。");
    }
    const now = new Date().toISOString();
    const article = {
      id: previous?.id ?? randomUUID(),
      ...input,
      author: req.blogUser.username,
      authorId: accountId(req.blogUser),
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      publishedAt: previous?.publishedAt ?? (input.status === "published" ? now : null),
    };
    return serializeMediaChange(async () => {
      for (const key of mediaReferences(input.body)) {
        if (!(await req.attachments.get(key))) return fail(res, 400, "正文引用了不存在的附件，请移除链接或重新上传。");
      }
      if (auth.current(req) !== req.blogUser) return fail(res, 401, "请重新登录后保存。");
      try {
        await store.save(article);
      } finally {
        // A failed network response can still mean COS committed the write.
        articleIndex.invalidate();
      }
      return res.status(previous ? 200 : 201).json({ article: writerArticle(article) });
    });
  }

  writer.post("/articles", (req, res) => saveArticle(req, res, null));
  writer.put("/articles/:id", async (req, res) => {
    const previous = uuidPattern.test(req.params.id) ? withAuthor(await store.get(req.params.id)) : null;
    if (!owns(req.blogUser, previous)) return fail(res, 404, "未找到该文章。");
    return saveArticle(req, res, previous);
  });

  app.use("/api", (_req, res) => fail(res, 404, "未找到该接口。"));
  app.use(express.static(publicDir, {
    index: false,
    etag: true,
    setHeaders(res, file) {
      // Assets use stable filenames. Revalidate scripts and styles on deployment.
      res.setHeader("Cache-Control", file.endsWith(".woff2") ? "public, max-age=2592000" : "no-cache");
    },
  }));
  app.get(["/", "/account", "/write", "/moods", "/storage", "/admin", "/admin/cos", "/articles/:id"], (_req, res) =>
    res.set("Cache-Control", "no-cache").sendFile("index.html", { root: publicDir }));
  app.use((_req, res) => res.status(404).type("text").send("页面不存在。"));
  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof StorageSettingError) return fail(res, 409, err.message);
    if (err instanceof CosAttachmentError) return fail(res, 502, err.message);
    if (err.type === "entity.too.large") return fail(res, 413, "请求内容过大。");
    if (err.status === 415) return fail(res, 415, "不支持此请求编码。");
    if (err.status === 400) return fail(res, 400, "请求格式不正确。");
    console.error("Blog operation failed:", err.name, err.code ?? err.statusCode ?? "");
    return fail(res, 500, "服务暂时不可用，请稍后重试。");
  });
  return app;
}

if (require.main === module) {
  const host = process.env.HOST || "127.0.0.1";
  createApp(process.env, undefined, { listenHost: host, secureCookies: true })
    .then(app => startBlog(app, process.env))
    .then(({ origin, fingerprint }) => {
      if (origin) {
        console.log(`本机博客 ${origin}/`);
        console.log(`本机证书 SHA-256 ${fingerprint}`);
      } else console.log("博客已在 HTTPS 代理后启动。");
    })
    .catch(err => {
      console.error(err.message);
      process.exitCode = 1;
    });
}

module.exports = { createApp, renderMarkdown, publicArticle };
