const express = require("express");
const { createHash, randomBytes, randomUUID, timingSafeEqual } = require("node:crypto");
const path = require("node:path");
const { marked } = require("marked");
const sanitize = require("sanitize-html");
const { createStorage } = require("./storage");

const publicDir = path.join(__dirname, "..", "public");
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sessionAge = 8 * 60 * 60 * 1000;
const loginWindow = 15 * 60 * 1000;
const maxBody = 50_000;
const digest = (value) => createHash("sha256").update(value).digest();
const fail = (res, status, error) => res.status(status).json({ error });

function renderMarkdown(body) {
  return sanitize(marked.parse(body), {
    allowedTags: [...sanitize.defaults.allowedTags, "img", "del"],
    allowedAttributes: {
      a: ["href", "title"],
      img: ["src", "alt", "title", "loading"],
      code: ["class"],
    },
    allowedClasses: { code: ["language-*"] },
    allowedSchemes: ["https", "mailto"],
    allowedSchemesByTag: { img: ["https"] },
    allowProtocolRelative: false,
    transformTags: { img: sanitize.simpleTransform("img", { loading: "lazy" }) },
  });
}

function publicArticle({ id, title, summary, publishedAt, updatedAt }) {
  return { id, title, summary, publishedAt, updatedAt };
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

async function createApp(env = process.env, injectedStorage) {
  const app = express();
  const store = injectedStorage ?? await createStorage(env);
  const production = env.NODE_ENV === "production";
  const password = env.BLOG_ADMIN_PASSWORD ?? "";
  if (password && (password.length < 12 || password.length > 1024)) {
    throw new Error("BLOG_ADMIN_PASSWORD 需要 12–1024 个字符。");
  }
  if (production && !password) {
    throw new Error("公网部署前必须设置 BLOG_ADMIN_PASSWORD。");
  }
  const passwordHash = password ? digest(password) : null;
  const cookieName = production ? "__Host-blog_session" : "blog_session";
  const cookieOptions = { httpOnly: true, sameSite: "strict", secure: production, path: "/" };
  const sessions = new Map();
  let loginCount = 0;
  let loginReset = 0;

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
  app.use((_req, res, next) => {
    res.set({
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    });
    next();
  });
  app.get("/healthz", (_req, res) => res.json({ ok: true }));

  app.use("/api/articles", (_req, res, next) => {
    res.set("Cache-Control", "no-cache");
    next();
  });

  app.get("/api/articles", async (_req, res) => {
    const articles = (await store.list()).filter((article) => article.status === "published")
      .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt)).map(publicArticle);
    res.json({ articles });
  });

  app.get("/api/articles/:id", async (req, res) => {
    const article = uuidPattern.test(req.params.id) ? await store.get(req.params.id) : null;
    if (!article || article.status !== "published") return fail(res, 404, "未找到该文章。");
    res.json({ article: { ...publicArticle(article), html: renderMarkdown(article.body) } });
  });

  const admin = express.Router();
  app.use("/api/admin", admin);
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

  admin.get("/articles", async (_req, res) => {
    const articles = (await store.list()).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(({ body: _body, ...article }) => article);
    res.json({ articles });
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
    res.json({ html: renderMarkdown(req.body.body) });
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
    await store.save(article);
    res.status(previous ? 200 : 201).json({ article });
  }

  admin.post("/articles", (req, res) => saveArticle(req, res, null));
  admin.put("/articles/:id", async (req, res) => {
    const previous = uuidPattern.test(req.params.id) ? await store.get(req.params.id) : null;
    if (!previous) return fail(res, 404, "未找到该文章。");
    return saveArticle(req, res, previous);
  });

  app.use("/api", (_req, res) => fail(res, 404, "未找到该接口。"));
  app.use(express.static(publicDir, { index: false }));
  app.get(["/", "/admin", "/articles/:id"], (_req, res) => res.sendFile(path.join(publicDir, "index.html")));
  app.use((_req, res) => res.status(404).type("text").send("页面不存在。"));
  app.use((err, _req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === "entity.too.large") return fail(res, 413, "请求内容过大。");
    if (err.status === 400) return fail(res, 400, "请求格式不正确。");
    console.error("Blog operation failed:", err.name, err.code ?? err.statusCode ?? "");
    return fail(res, 500, "服务暂时不可用，请稍后重试。");
  });
  return app;
}

if (require.main === module) {
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 3000);
  createApp().then((app) => {
    const server = app.listen(port, host, () => console.log(`Blog: http://${host}:${server.address().port}`));
    server.on("error", (err) => {
      console.error(`无法监听 ${host}:${port} (${err.code ?? err.name})`);
      process.exitCode = 1;
    });
  }).catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = { createApp, renderMarkdown, publicArticle };
