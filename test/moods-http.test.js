const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { createApp } = require("../src/server");

const moods = ["开心", "平静", "期待", "感动", "疲惫", "焦虑", "难过", "生气"];
const note = { mood: "平静", body: "## 雨后\n\n**只写给自己** 🌱\n\n- 散步\n- 读书\n" };
const cookieOf = response => response.headers.get("set-cookie").split(";", 1)[0];

async function site(t, env = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-moods-http-"));
  let server;
  t.after(async () => {
    if (server) await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const app = await createApp({
    BLOG_DATA_DIR: dir, BLOG_STORAGE: "local", BLOG_DEMO_CONTENT: "false", ...env,
  });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(url, status = 200, options = {}) {
    const { cookie, body, method = body ? "POST" : "GET", marker = true } = options;
    const headers = cookie ? { Cookie: cookie } : {};
    if (body) {
      headers["Content-Type"] = options.type ?? "application/json";
      if (marker) headers["X-Blog-Request"] = "1";
    }
    const response = await fetch(base + url, { method, headers, body: JSON.stringify(body), redirect: "manual" });
    assert.equal(response.status, status, `${method} ${url}`);
    if (url.startsWith("/api/moods")) assert.equal(response.headers.get("cache-control"), "no-store");
    return response;
  }
  async function register(username) {
    const body = { username, password: "test-journal-password" };
    return cookieOf(await request("/api/auth/register", 201, { body }));
  }
  const list = async cookie => (await request("/api/moods", 200, { cookie })).json();
  const add = async (cookie, body) => (await (await request("/api/moods", 201, { cookie, body })).json()).entry;
  return { request, register, list, add };
}

test("the journal shell is public but all mood requests require a session and writes require marked JSON", async t => {
  const { request, register, list, add } = await site(t);
  assert.match(await (await request("/moods")).text(), /<html/i);
  await request("/api/moods", 401);
  const cookie = await register("alice");
  const entry = await add(cookie, { ...note, account: "alice" });
  const url = `/api/moods/${entry.id}`;
  await request(`${url}/download`, 401);
  const writes = [
    ["POST", "/api/moods", note],
    ["PUT", url, { ...note, mood: "开心", updatedAt: entry.updatedAt }],
    ["DELETE", url, { updatedAt: entry.updatedAt }],
    ["POST", "/api/moods/preview", { body: note.body }],
  ];
  for (const [method, route, body] of writes) {
    await request(route, 401, { method, body });
    await request(route, 403, { method, body, cookie, marker: false });
    await request(route, 403, { method, body, cookie, type: "text/plain" });
    await request(route, 409, { method, cookie, body: { ...body, account: "bob" } });
  }
  assert.deepEqual(await list(cookie), { account: "alice", moods, entries: [entry] });
  await request("/api/auth/logout", 200, { cookie, body: {} });
  await request("/api/moods", 401, { cookie });
});

test("Markdown previews format text without loading images or preserving unsafe HTML", async t => {
  const { request, register, list } = await site(t);
  const cookie = await register("alice");
  const body = [
    "**日记**", "![图片](/beacon)", '<img src="/beacon" onerror="alert(1)">',
    '<em title="private" onclick="alert(2)">标签</em>', "<script>alert(3)</script>", "[链接](/beacon)",
  ].join("\n\n");
  const response = await request("/api/moods/preview", 200, { cookie, body: { body } });
  const { html } = await response.json();
  assert.match(html, /<strong>日记<\/strong>/);
  assert.doesNotMatch(html, /<(?:img|script|a)\b|<[a-z]+\s+[^>]*=/i);
  assert.deepEqual((await list(cookie)).entries, []);
});

test("journal entries preserve Markdown in creation order and reject stale edits and deletions", async t => {
  const { request, register, list, add } = await site(t);
  const cookie = await register("alice");
  assert.deepEqual(await list(cookie), { account: "alice", moods, entries: [] });
  const first = await add(cookie, note);
  const { id, createdAt, updatedAt } = first;
  assert.match(id, /\S/);
  assert.ok(Number.isFinite(Date.parse(createdAt)));
  assert.ok(Number.isFinite(Date.parse(updatedAt)));
  assert.deepEqual(first, { id, createdAt, updatedAt, ...note });
  const second = await add(cookie, { mood: "期待", body: "" });
  assert.equal(second.body, "");
  assert.deepEqual((await list(cookie)).entries, [second, first]);

  const url = `/api/moods/${id}`;
  const changes = { mood: "开心", body: "今天**出太阳**了。" };
  const edit = { method: "PUT", cookie, body: { ...changes, updatedAt } };
  const { entry } = await (await request(url, 200, edit)).json();
  assert.ok(Date.parse(entry.updatedAt) > Date.parse(updatedAt));
  assert.deepEqual(entry, { ...first, ...changes, updatedAt: entry.updatedAt });
  await request(url, 409, { ...edit, body: { ...note, updatedAt } });
  await request(url, 409, { method: "DELETE", cookie, body: { updatedAt } });
  assert.deepEqual((await list(cookie)).entries, [second, entry]);
  const removed = await request(url, 200, { method: "DELETE", cookie, body: { updatedAt: entry.updatedAt } });
  assert.deepEqual(await removed.json(), { deleted: true });
  assert.deepEqual((await list(cookie)).entries, [second]);
});

test("mood and body validation applies to creates and edits, including the 5000 character limit", async t => {
  const { request, register, list, add } = await site(t);
  const cookie = await register("alice");
  const body = "雨".repeat(5000);
  const entry = await add(cookie, { mood: "感动", body });
  assert.equal(entry.body, body);
  const url = `/api/moods/${entry.id}`;
  await request(url, 400, { method: "PUT", cookie, body: note });
  await request(url, 400, { method: "DELETE", cookie, body: {} });
  await request("/api/moods/preview", 400, { cookie, body: { body: body + "雪" } });
  for (const invalid of [{ mood: "未知" }, { mood: 1 }, { body: null }, { body: body + "雪" }]) {
    await request("/api/moods", 400, { cookie, body: { ...note, ...invalid } });
    await request(url, 400, {
      method: "PUT", cookie, body: { ...note, ...invalid, updatedAt: entry.updatedAt },
    });
  }
  assert.deepEqual((await list(cookie)).entries, [entry]);
});

test("users and the administrator have separate journals that never appear in articles or Atom", async t => {
  const password = "test-admin-password";
  const { request, register, list, add } = await site(t, { BLOG_ADMIN_PASSWORD: password });
  const alice = await register("alice");
  const bob = await register("bob");
  const admin = cookieOf(await request("/api/admin/login", 200, { body: { password } }));
  const entry = await add(alice, note);
  const url = `/api/moods/${entry.id}`;
  const download = await request(`${url}/download`, 200, { cookie: alice });
  assert.match(download.headers.get("content-disposition"), /^attachment\b.*\.md\b/i);
  assert.match(download.headers.get("content-type"), /^text\/markdown\b/i);
  assert.ok((await download.text()).includes(note.body));
  for (const cookie of [bob, admin]) {
    assert.deepEqual((await list(cookie)).entries, []);
    const other = await add(cookie, { mood: "疲惫", body: "晚安" });
    const version = { updatedAt: entry.updatedAt };
    await request(`${url}/download`, 404, { cookie });
    await request(url, 404, { cookie, method: "PUT", body: { ...version, mood: "难过", body: "" } });
    await request(url, 404, { cookie, method: "DELETE", body: version });
    assert.deepEqual((await list(cookie)).entries, [other]);
  }
  assert.deepEqual((await list(alice)).entries, [entry]);
  assert.deepEqual(await (await request("/api/articles")).json(), { articles: [] });
  assert.deepEqual(await (await request("/api/admin/articles", 200, { cookie: admin })).json(), { articles: [] });
  await request(`/api/articles/${entry.id}`, 404);
  assert.doesNotMatch(await (await request("/feed.xml")).text(), /<entry\b|只写给自己|晚安/);
});
