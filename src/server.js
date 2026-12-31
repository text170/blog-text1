const express = require("express");
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const path = require("node:path");
const { marked } = require("marked");
const sanitize = require("sanitize-html");
const { zipSync } = require("fflate");
const { startBlog } = require("./transport");
const { createStorage } = require("./storage");
const { createArticleIndex, publicArticle } = require("./article-index");
const { buildFeed } = require("./feed");
const { createObjectRouter } = require("./objects/router");
const { validImageSource } = require("./image-source");
const { attachmentKey, imageTypes, maxFileSize, inspectUpload, createAttachmentStore } = require("./attachments");

const publicDir = path.join(__dirname, "..", "public");
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sessionAge = 8 * 60 * 60 * 1000;
const loginWindow = 15 * 60 * 1000;
const maxBody = 50_000;
const digest = (value) => createHash("sha256").update(value).digest();
const fail = (res, status, error) => res.status(status).json({ error });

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

function articleInput(input) {
  if (!input || Array.isArray(input) || typeof input !== "object") return null;
  const { title, summary, body, status } = input;
  if (typeof title !== "string" || !title.trim() || title.trim().length > 120
    || typeof summary !== "string" || summary.trim().length > 300
    || typeof body !== "string" || body.length > maxBody
    || !["draft", "published"].includes(status)
    || (status === "published" && !body.trim())) return null;
  return { title: title.trim(), summary: summary.trim(), body, status };
}

async function createApp(env = process.env, injectedStorage, { listenHost, secureCookies = false } = {}) {
  const production = env.NODE_ENV === "production";
  const password = env.BLOG_ADMIN_PASSWORD ?? "";
  const allowShortLocalPassword = !production && listenHost === "127.0.0.1"
    && env.BLOG_ALLOW_SHORT_LOCAL_PASSWORD === "true";
  if (password.length > 1024 || (password && password.length < 12 && !allowShortLocalPassword)) {
    throw new Error("BLOG_ADMIN_PASSWORD 需要 12–1024 个字符。");
  }
  if (production && !password) {
    throw new Error("公网部署前必须设置 BLOG_ADMIN_PASSWORD。");
  }
  const app = express();
  const store = injectedStorage ?? await createStorage(env);
  const articleIndex = createArticleIndex(store, mediaReferences);
  const attachments = createAttachmentStore(env);
  const passwordHash = password ? digest(password) : null;
  const cookieName = production || secureCookies ? "__Host-blog_session" : "blog_session";
  const cookieOptions = { httpOnly: true, sameSite: "strict", secure: production || secureCookies, path: "/" };
  const sessions = new Map();
  let loginCount = 0;
  let loginReset = 0;
  let mediaWrite = Promise.resolve();
  let archiving = false;
  function serializeMediaChange(run) {
    const next = mediaWrite.then(run);
    mediaWrite = next.catch(() => {});
    return next;
  }

  function sessionToken(req) {
    const pair = (req.headers.cookie ?? "").split(";")
      .map((entry) => entry.trim()).find((entry) => entry.startsWith(`${cookieName}=`));
    const token = pair?.slice(cookieName.length + 1);
    return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
  }

  function signedIn(req) {
    const token = sessionToken(req);
    if (!token) return false;
    const expires = sessions.get(token);
    if (expires > Date.now()) return true;
    sessions.delete(token);
    return false;
  }

  function adminOnly(req, res, next) {
    if (!signedIn(req)) return fail(res, 401, "请先登录后台。");
    next();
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

  function sendAttachment(file, res, download = false) {
    if (!file) return fail(res, 404, "未找到该附件。");
    if (download || !imageTypes.test(file.attachment.key)) res.attachment(file.attachment.name);
    return res.type(file.attachment.type).send(file.body);
  }

  app.get("/media/:key", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const { key } = req.params;
    if (!attachmentKey.test(key)) return fail(res, 404, "未找到该附件。");
    const index = await articleIndex.read();
    if (!index.media.get(key)) return fail(res, 404, "未找到该附件。");
    const file = await attachments.read(key);
    // A withdrawal can finish while the file is being read.
    if (!articleIndex.isCurrent(index) && !(await articleIndex.read()).media.get(key)) {
      return fail(res, 404, "未找到该附件。");
    }
    return sendAttachment(file, res);
  });

  app.use("/api/articles", (_req, res, next) => {
    res.set("Cache-Control", "no-cache");
    next();
  });

  app.get("/api/articles", async (_req, res) => {
    res.json({ articles: (await articleIndex.read()).published });
  });

  app.get("/feed.xml", async (req, res) => {
    const base = env.BLOG_DOMAIN ? `https://${env.BLOG_DOMAIN}/` : `${req.protocol}://127.0.0.1:${req.socket.localPort}/`;
    const entries = (await articleIndex.read()).published;
    res.set("Cache-Control", "no-cache").type("application/atom+xml").send(buildFeed(entries, base));
  });

  app.get("/api/articles/:id", async (req, res) => {
    const article = uuidPattern.test(req.params.id) ? await store.get(req.params.id) : null;
    if (!article || article.status !== "published") return fail(res, 404, "未找到该文章。");
    res.json({ article: { ...publicArticle(article), html: renderMarkdown(article.body) } });
  });

  const admin = express.Router();
  app.use("/api/admin", admin);
  admin.use("/objects", (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  }, adminOnly, createObjectRouter(env));
  admin.post("/attachments", adminOnly, (req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (req.get("X-Blog-Request") !== "1" || !req.is("application/octet-stream")) {
      return fail(res, 403, "附件上传必须携带博客请求标记。");
    }
    next();
  }, express.raw({ type: "application/octet-stream", limit: maxFileSize, inflate: false }), async (req, res) => {
    let filename;
    try { filename = decodeURIComponent(req.get("X-Blog-Filename") ?? ""); }
    catch { return fail(res, 400, "附件文件名格式不正确。"); }
    const info = await inspectUpload(filename, req.body);
    if (!info) return fail(res, 415, "仅支持有效的 JPEG、PNG、WebP、GIF、PDF 和 ZIP 附件。");
    const attachment = await serializeMediaChange(() => attachments.save(info, req.body));
    return res.status(201).json({ attachment });
  });
  admin.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method)
      && (req.get("X-Blog-Request") !== "1" || !req.is("application/json"))) {
      return fail(res, 403, "请求必须使用 JSON 并携带博客请求标记。");
    }
    next();
  }, express.json({ limit: "384kb" }));

  admin.get("/session", (req, res) => res.json({ authenticated: signedIn(req) }));
  admin.post("/login", (req, res) => {
    if (!passwordHash) return fail(res, 503, "后台未启用，请先配置 BLOG_ADMIN_PASSWORD。");
    const now = Date.now();
    if (now >= loginReset) {
      loginCount = 0;
      loginReset = now + loginWindow;
    }
    if (loginCount >= 10) {
      res.set("Retry-After", String(Math.ceil((loginReset - now) / 1000)));
      return fail(res, 429, "登录尝试过多，请稍后再试。");
    }
    const candidate = req.body?.password;
    if (typeof candidate !== "string" || candidate.length > 1024
      || !timingSafeEqual(digest(candidate), passwordHash)) {
      loginCount += 1;
      return fail(res, 401, "密码不正确。");
    }
    for (const [token, expires] of sessions) if (expires <= now) sessions.delete(token);
    sessions.delete(sessionToken(req));
    if (sessions.size >= 100) sessions.delete(sessions.keys().next().value);
    const token = randomBytes(32).toString("hex");
    sessions.set(token, now + sessionAge);
    res.cookie(cookieName, token, { ...cookieOptions, maxAge: sessionAge });
    res.json({ authenticated: true });
  });

  admin.post("/logout", (req, res) => {
    sessions.delete(sessionToken(req));
    res.clearCookie(cookieName, cookieOptions);
    res.json({ authenticated: false });
  });
  admin.use(adminOnly);

  admin.get("/attachments", async (_req, res) => res.json({ attachments: await attachments.list() }));
  admin.post("/attachments/archive", async (req, res) => {
    const { keys } = req.body ?? {};
    if (!Array.isArray(keys) || !keys.length || keys.length > 20
      || keys.some((key) => typeof key !== "string" || !attachmentKey.test(key))) {
      return fail(res, 400, "每个 ZIP 请选择 1–20 个有效附件。");
    }
    if (archiving) return fail(res, 429, "正在打包其他附件，请稍后重试。");
    archiving = true;
    try {
      const unique = [...new Set(keys)];
      const metadata = await Promise.all(unique.map(attachments.get));
      if (metadata.some((row) => !row)) return fail(res, 404, "所选附件已不存在。");
      if (metadata.reduce((sum, item) => sum + item.size, 0) > 50 * 1024 * 1024) {
        return fail(res, 413, "每个 ZIP 的原始附件总大小不能超过 50 MiB。");
      }
      const entries = Object.create(null);
      for (const [i, key] of unique.entries()) {
        const file = await attachments.read(key);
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
  admin.get("/attachments/:key", async (req, res) => {
    const { key } = req.params;
    const file = attachmentKey.test(key) ? await attachments.read(key) : null;
    return sendAttachment(file, res, req.query.download === "1");
  });
  admin.delete("/attachments/:key", (req, res) => serializeMediaChange(async () => {
    const { key } = req.params;
    if (!attachmentKey.test(key) || !(await attachments.get(key))) return fail(res, 404, "未找到该附件。");
    // Check even out-of-process edits before an irreversible removal.
    articleIndex.invalidate();
    if ((await articleIndex.read()).media.has(key)) {
      return fail(res, 409, "仍有文章引用此附件。请先移除引用并保存文章。");
    }
    await attachments.remove(key);
    return res.json({ deleted: true });
  }));

  admin.get("/articles", async (_req, res) => {
    res.json({ articles: (await articleIndex.read()).admin });
  });
  admin.get("/articles/:id", async (req, res) => {
    const article = uuidPattern.test(req.params.id) ? await store.get(req.params.id) : null;
    if (!article) return fail(res, 404, "未找到该文章。");
    res.json({ article });
  });
  admin.post("/preview", (req, res) => {
    if (typeof req.body?.body !== "string" || req.body.body.length > maxBody) {
      return fail(res, 400, "正文不能超过 50,000 个字符。");
    }
    res.json({ html: renderMarkdown(req.body.body, { mediaUrl: (key) => `/api/admin/attachments/${key}` }) });
  });

  async function saveArticle(req, res, previous) {
    const input = articleInput(req.body);
    if (!input) {
      return fail(res, 400, "请检查标题（1–120 字）、摘要（最多 300 字）和正文（最多 50,000 字）；发布时正文不能为空。");
    }
    const now = new Date().toISOString();
    const article = {
      id: previous?.id ?? randomUUID(),
      ...input,
      createdAt: previous?.createdAt ?? now,
      updatedAt: now,
      publishedAt: previous?.publishedAt ?? (input.status === "published" ? now : null),
    };
    return serializeMediaChange(async () => {
      for (const key of mediaReferences(input.body)) {
        if (!(await attachments.get(key))) return fail(res, 400, "正文引用了不存在的附件，请移除链接或重新上传。");
      }
      try {
        await store.save(article);
      } finally {
        // A failed network response can still mean COS committed the write.
        articleIndex.invalidate();
      }
      return res.status(previous ? 200 : 201).json({ article });
    });
  }

  admin.post("/articles", (req, res) => saveArticle(req, res, null));
  admin.put("/articles/:id", async (req, res) => {
    const previous = uuidPattern.test(req.params.id) ? await store.get(req.params.id) : null;
    if (!previous) return fail(res, 404, "未找到该文章。");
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
  app.get(["/", "/admin", "/admin/cos", "/articles/:id"], (_req, res) =>
    res.set("Cache-Control", "no-cache").sendFile(path.join(publicDir, "index.html")));
  app.use((_req, res) => res.status(404).type("text").send("页面不存在。"));
  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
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
