const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { createApp } = require("../src/server");
const { createAttachmentStore } = require("../src/attachments");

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
  return { request, register, list, add, dir };
}

test("the journal shell is public but all mood requests require a session and writes require marked JSON", async t => {
  const { request, register, list, add } = await site(t);
  assert.match(await (await request("/moods")).text(), /<html/i);
  await request("/api/moods", 401);
  const cookie = await register("alice");
  const entry = await add(cookie, { ...note, account: "alice" });
  const url = `/api/moods/${entry.id}`;
  await request(`${url}/download`, 401);
  await request("/api/moods/friends/alice", 401);
  await request("/api/moods?account=bob", 409, { cookie });
  await request(`${url}/download?account=bob`, 409, { cookie });
  const writes = [
    ["POST", "/api/moods", note],
    ["PUT", "/api/moods/profile", { mood: "平静", visibility: "friends" }],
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
  assert.deepEqual(await list(cookie), { account: "alice", moods, profile: null, entries: [entry] });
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
  assert.deepEqual(await list(cookie), { account: "alice", moods, profile: null, entries: [] });
  const first = await add(cookie, note);
  const { id, createdAt, updatedAt } = first;
  assert.match(id, /\S/);
  assert.ok(Number.isFinite(Date.parse(createdAt)));
  assert.ok(Number.isFinite(Date.parse(updatedAt)));
  assert.deepEqual(first, { id, createdAt, updatedAt, visibility: "private", ...note });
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
  for (const invalid of [{ mood: "未知" }, { mood: 1 }, { body: null }, { body: body + "雪" },
    { visibility: "public" }, { visibility: null }]) {
    await request("/api/moods", 400, { cookie, body: { ...note, ...invalid } });
    await request(url, 400, {
      method: "PUT", cookie, body: { ...note, ...invalid, updatedAt: entry.updatedAt },
    });
  }
  for (const invalid of [{ mood: "未知" }, { mood: "期待", visibility: "public" }]) {
    await request("/api/moods/profile", 400, { method: "PUT", cookie, body: invalid });
  }
  assert.equal((await list(cookie)).profile, null);
  assert.deepEqual((await list(cookie)).entries, [entry]);
});

test("only confirmed friends can read shared entries and the profile has separate visibility", async t => {
  const { request, register, list, add } = await site(t);
  const alice = await register("alice");
  const bob = await register("bob");
  const url = "/api/moods/friends/alice?account=bob";
  const view = async () => (await request(url, 200, { cookie: bob })).json();
  async function setProfile(mood, visibility) {
    const body = { account: "alice", mood, visibility };
    const response = await request("/api/moods/profile", 200, { method: "PUT", cookie: alice, body });
    const profile = mood ? { mood, visibility: visibility ?? "private" } : null;
    assert.deepEqual(await response.json(), { profile });
    assert.deepEqual((await list(alice)).profile, profile);
    return profile;
  }

  await setProfile("期待");
  const personal = await add(alice, note);
  const shared = await add(alice, { mood: "开心", body: "周末去**公园**", visibility: "friends" });
  assert.equal(shared.visibility, "friends");
  await request(url, 403, { cookie: bob });
  await request("/api/social/requests", 201, { cookie: bob, body: { username: "alice" } });
  await request(url, 403, { cookie: bob });
  await request("/api/social/accept", 200, { cookie: alice, body: { username: "bob" } });
  await request("/api/moods/friends/alice?account=alice", 409, { cookie: bob });
  assert.deepEqual(await view(), { account: "alice", profile: null, entries: [shared] });
  const entryUrl = `/api/moods/${shared.id}`;
  const version = { updatedAt: shared.updatedAt };
  await request(`${entryUrl}/download`, 404, { cookie: bob });
  await request(entryUrl, 404, { method: "PUT", cookie: bob, body: { ...note, ...version } });
  await request(entryUrl, 404, { method: "DELETE", cookie: bob, body: version });
  assert.deepEqual((await list(alice)).entries, [shared, personal]);

  const profile = await setProfile("感动", "friends");
  assert.deepEqual(await view(), { account: "alice", profile, entries: [shared] });
  await setProfile("感动", "private");
  assert.equal((await view()).profile, null);
  await setProfile("开心", "friends");
  await setProfile("");
  assert.deepEqual(await view(), { account: "alice", profile: null, entries: [shared] });

  const hidden = await request(entryUrl, 200, {
    method: "PUT", cookie: alice, body: { ...note, ...version, visibility: "private" },
  });
  assert.equal((await hidden.json()).entry.visibility, "private");
  assert.deepEqual((await view()).entries, []);
  await setProfile("期待", "friends");
  await request("/api/social/relations", 200, { method: "DELETE", cookie: alice, body: { username: "bob" } });
  await request(url, 403, { cookie: bob });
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

test("article mood and visibility survive legacy edits, and restricted articles stay out of Atom", async t => {
  const password = "test-admin-password";
  const { request, register, dir } = await site(t, { BLOG_ADMIN_PASSWORD: password });
  const admin = cookieOf(await request("/api/admin/login", 200, { body: { password } }));
  const alice = await register("alice");
  const data = Buffer.from("%PDF-1.4\n%%EOF\n");
  const { key } = await createAttachmentStore({ BLOG_DATA_DIR: dir }).save({
    name: "diary.pdf", extension: "pdf", type: "application/pdf", size: data.length,
  }, data);
  const article = { title: "山间日出", summary: "观景台", body: "**云海**\n\n[日记](/media/" + key + ")", status: "published" };
  const created = await request("/api/admin/articles", 201, {
    cookie: admin, body: { ...article, mood: "开心", visibility: "friends" },
  });
  const { id } = (await created.json()).article;
  async function update(fields) {
    const response = await request(`/api/admin/articles/${id}`, 200, {
      method: "PUT", cookie: admin, body: { ...article, ...fields },
    });
    return (await response.json()).article;
  }
  async function checkAccess(cookie, visibility) {
    const attachment = await request("/media/" + key, visibility ? 200 : 404, { cookie });
    assert.match(attachment.headers.get("cache-control"), /no-store/);
    if (visibility) assert.deepEqual(Buffer.from(await attachment.arrayBuffer()), data);
    const list = await request("/api/articles", 200, { cookie });
    const detail = await request(`/api/articles/${id}`, visibility ? 200 : 404, { cookie });
    const { articles } = await list.json();
    if (visibility) {
      assert.equal(articles.length, 1);
      const { article: full } = await detail.json();
      for (const row of [articles[0], full]) {
        assert.equal(row.id, id);
        assert.equal(row.mood, "开心");
        assert.equal(row.visibility, visibility);
      }
      assert.match(full.html, /<strong>云海<\/strong>/);
      for (const response of [list, detail]) assert.match(response.headers.get("cache-control"), /no-store/);
    } else assert.deepEqual(articles, []);
    const feed = await request("/feed.xml", 200, { cookie });
    assert.doesNotMatch(await feed.text(), /<entry\b|山间日出|观景台/);
  }
  await checkAccess();
  await checkAccess(alice);
  await request("/api/social/requests", 201, { cookie: alice, body: { username: "admin" } });
  await checkAccess(alice);
  await request("/api/social/accept", 200, { cookie: admin, body: { username: "alice" } });
  await checkAccess(alice, "friends");
  const legacy = await update({ summary: "观景台上的清晨" });
  assert.equal(legacy.mood, "开心");
  assert.equal(legacy.visibility, "friends");
  await checkAccess(alice, "friends");
  await checkAccess();
  await update({ visibility: "private" });
  await checkAccess(alice);
  await checkAccess(admin, "private");
  await update({ visibility: "friends" });
  await checkAccess(alice, "friends");
  await request("/api/social/relations", 200, { method: "DELETE", cookie: admin, body: { username: "alice" } });
  await checkAccess(alice);
});
