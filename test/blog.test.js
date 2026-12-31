const { after, before, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { once } = require("node:events");
const { unzipSync } = require("fflate");
const { createApp } = require("../src/server");

const env = { BLOG_ADMIN_PASSWORD: "temporary-test-passphrase", BLOG_DEMO_CONTENT: "true" };
let server, base, dataDir;

before(async () => {
  dataDir = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-"));
  env.BLOG_DATA_DIR = dataDir;
  server = (await createApp(env)).listen(0, "127.0.0.1");
  await once(server, "listening");
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
});

const get = (url, cookie) => fetch(`${base}${url}`, { headers: cookie ? { Cookie: cookie } : {} });
function send(url, method, body, { cookie, marker = true } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (cookie) headers.Cookie = cookie;
  if (marker) headers["X-Blog-Request"] = "1";
  return fetch(`${base}${url}`, { method, headers, body: JSON.stringify(body) });
}

test("public routes render and expose only public article fields", async () => {
  const page = await get("/");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("content-security-policy"), /frame-ancestors/);
  const html = await page.text();
  assert.match(html, /<html/i);
  assert.match(html, /id="reading-font"/);
  for (const font of ["press", "song", "kai"]) {
    assert.ok(html.includes(`<option value="${font}">`), `missing font mode: ${font}`);
  }
  for (const route of ["/admin", "/articles/unknown", "/app.js", "/styles.css"]) {
    assert.equal((await get(route)).status, 200, route);
  }
  const { articles } = await (await get("/api/articles")).json();
  assert.ok(articles.length >= 3);
  const feed = await get("/feed.xml");
  assert.match(feed.headers.get("content-type"), /application\/atom\+xml/);
  assert.ok((await feed.text()).includes(`href="${base}/articles/${articles[0].id}"`));
  assert.equal(articles[0].body, undefined);
  const { article } = await (await get(`/api/articles/${articles[0].id}`)).json();
  assert.ok(article.html.length > 0);
  assert.equal((await get("/api/articles/not-an-id")).status, 404);
});

test("administrator can save, preview, publish and withdraw a persisted article", async () => {
  assert.equal((await get("/api/admin/articles")).status, 401);
  assert.equal((await send("/api/admin/login", "POST", { password: env.BLOG_ADMIN_PASSWORD }, { marker: false })).status, 403);
  assert.equal((await send("/api/admin/login", "POST", { password: "wrong" })).status, 401);
  const login = await send("/api/admin/login", "POST", { password: env.BLOG_ADMIN_PASSWORD });
  assert.equal(login.status, 200);
  assert.equal(login.headers.get("cache-control"), "no-store");
  const setCookie = login.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /SameSite=Strict/i);
  const cookie = setCookie.split(";", 1)[0];
  assert.deepEqual(await (await get("/api/admin/session", cookie)).json(), { authenticated: true });

  const body = ["# 测试标题", "**加粗**", "<script>hello()</script>"].join("\n\n");
  const draft = { title: "测试文章", summary: "测试摘要", body, status: "draft" };
  const saved = await send("/api/admin/articles", "POST", draft, { cookie });
  assert.equal(saved.status, 201);
  const { article } = await saved.json();
  assert.equal(article.publishedAt, null);
  const adminUrl = `/api/admin/articles/${article.id}`;
  const publicUrl = `/api/articles/${article.id}`;
  assert.equal((await get(publicUrl)).status, 404);
  assert.ok(!(await (await get("/feed.xml")).text()).includes(article.id));
  assert.equal((await (await get(adminUrl, cookie)).json()).article.body, body);
  assert.equal((await send(adminUrl, "PUT", { ...draft, body: " ", status: "published" }, { cookie })).status, 400);
  const preview = await send("/api/admin/preview", "POST", { body }, { cookie });
  const { html } = await preview.json();
  assert.ok(html.includes("<h1>测试标题</h1>"));
  assert.ok(html.includes("<strong>加粗</strong>"));
  assert.doesNotMatch(html, /<script/);

  const beforePublish = Date.now();
  const published = await send(adminUrl, "PUT", { ...draft, status: "published" }, { cookie });
  assert.equal(published.status, 200);
  const { publishedAt, updatedAt } = (await published.json()).article;
  assert.ok(Date.parse(publishedAt) >= beforePublish && Date.parse(publishedAt) <= Date.now());
  assert.equal(updatedAt, publishedAt);
  const edited = await send(adminUrl, "PUT", { ...draft, status: "published", summary: "新版摘要" }, { cookie });
  assert.equal((await edited.json()).article.publishedAt, publishedAt);
  assert.equal((await (await get(publicUrl)).json()).article.html, html);
  assert.ok((await (await get("/api/articles")).json()).articles.some(({ id }) => id === article.id));

  const restarted = (await createApp(env)).listen(0, "127.0.0.1");
  try {
    await once(restarted, "listening");
    const url = `http://127.0.0.1:${restarted.address().port}${publicUrl}`;
    assert.equal((await (await fetch(url)).json()).article.title, draft.title);
  } finally {
    await new Promise((resolve, reject) => restarted.close((err) => err ? reject(err) : resolve()));
  }

  assert.equal((await send(adminUrl, "PUT", draft, { cookie })).status, 200);
  assert.equal((await get(publicUrl)).status, 404);
  assert.equal((await send("/api/admin/logout", "POST", {}, { cookie })).status, 200);
  assert.equal((await get(adminUrl, cookie)).status, 401);
});

test("production refuses to start without a password", async () => {
  await assert.rejects(createApp({ ...env, NODE_ENV: "production", BLOG_ADMIN_PASSWORD: "" }), /BLOG_ADMIN_PASSWORD/);
});

test("short passwords require explicit opt-in and a non-production loopback listener", async () => {
  const short = { ...env, BLOG_ADMIN_PASSWORD: "test42" };
  const local = { listenHost: "127.0.0.1" };
  const optedIn = { ...short, BLOG_ALLOW_SHORT_LOCAL_PASSWORD: "true" };
  await assert.rejects(createApp(short, {}, local), /12–1024/);
  await assert.rejects(createApp(optedIn, {}, { listenHost: "0.0.0.0" }), /12–1024/);
  await assert.rejects(createApp(optedIn, {}), /12–1024/);
  await assert.rejects(createApp({ ...optedIn, NODE_ENV: "production" }, {}, local), /12–1024/);
  assert.equal(typeof await createApp(optedIn, {}, local), "function");
});

test("attachments stay private until publication, can be archived, and cannot be deleted while referenced", async () => {
  const login = await send("/api/admin/login", "POST", { password: env.BLOG_ADMIN_PASSWORD });
  const cookie = login.headers.get("set-cookie").split(";", 1)[0];
  const library = "/api/admin/attachments";
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT9sAAAAASUVORK5CYII=", "base64");
  function upload(name, bytes, { authenticated = true, marker = true } = {}) {
    return fetch(`${base}${library}`, { method: "POST", headers: {
      "Content-Type": "application/octet-stream", "X-Blog-Filename": encodeURIComponent(name),
      ...(authenticated ? { Cookie: cookie } : {}), ...(marker ? { "X-Blog-Request": "1" } : {}),
    }, body: bytes });
  }
  assert.equal((await upload("照片.png", png, { authenticated: false })).status, 401);
  assert.equal((await upload("照片.png", png, { marker: false })).status, 403);
  assert.equal((await upload("test.svg", png)).status, 415);
  assert.equal((await upload("fake.jpg", png)).status, 415);
  assert.equal((await upload("big.png", Buffer.alloc(10 * 1024 * 1024 + 1))).status, 413);
  const result = await upload("照片 (1).png", png);
  assert.equal(result.status, 201);
  const { attachment } = await result.json();
  assert.equal(attachment.name, "照片 (1).png");
  assert.equal(attachment.type, "image/png");
  assert.equal(attachment.size, png.length);
  const key = attachment.key;
  assert.equal((await get(library)).status, 401);
  assert.deepEqual((await (await get(library, cookie)).json()).attachments, [attachment]);
  const managedUrl = `/media/${key}`;
  const privateUrl = `${library}/${key}`;
  const baseArticle = { title: "附件测试", summary: "", status: "draft" };
  const body = `![照片](${managedUrl})`;
  assert.equal((await get(managedUrl)).status, 404);
  assert.equal((await get(privateUrl)).status, 401);
  assert.equal((await get(privateUrl, cookie)).headers.get("content-type"), "image/png");
  assert.match((await get(`${privateUrl}?download=1`, cookie)).headers.get("content-disposition"), /^attachment/);
  const preview = await send("/api/admin/preview", "POST", { body }, { cookie });
  assert.ok((await preview.json()).html.includes(privateUrl));
  const missing = "00000000-0000-0000-0000-000000000000.png";
  assert.equal((await send("/api/admin/articles", "POST", { ...baseArticle, body: `![缺失](/media/${missing})` }, { cookie })).status, 400);
  const created = await send("/api/admin/articles", "POST", { ...baseArticle, body }, { cookie });
  assert.equal(created.status, 201);
  const { article } = await created.json();
  const adminArticle = `/api/admin/articles/${article.id}`;
  assert.equal((await send(privateUrl, "DELETE", {}, { cookie })).status, 409);
  const archive = await send(`${library}/archive`, "POST", { keys: [key, key] }, { cookie });
  assert.equal(archive.status, 200);
  const files = unzipSync(new Uint8Array(await archive.arrayBuffer()));
  assert.deepEqual(Object.keys(files), ["01-照片 (1).png"]);
  assert.deepEqual(Buffer.from(files["01-照片 (1).png"]), png);
  assert.equal((await send(adminArticle, "PUT", { ...baseArticle, body, status: "published" }, { cookie })).status, 200);
  const exposed = await get(managedUrl);
  assert.equal(exposed.status, 200);
  assert.equal(exposed.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await exposed.arrayBuffer()), png);
  assert.ok((await (await get(`/api/articles/${article.id}`)).json()).article.html.includes(managedUrl));
  assert.equal((await send(adminArticle, "PUT", { ...baseArticle, body: "代码示例：`" + managedUrl + "`" }, { cookie })).status, 200);
  assert.equal((await get(managedUrl)).status, 404);
  assert.equal((await send(privateUrl, "DELETE", {}, { cookie })).status, 200);
  assert.equal((await get(privateUrl, cookie)).status, 404);
});
