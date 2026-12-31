"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../src/server");

const posts = "/api/writer/articles";
const files = "/api/writer/attachments";
const draft = { title: "散步", summary: "傍晚", body: "**雨后**", mood: "平静", status: "draft" };
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT9sAAAAASUVORK5CYII=", "base64");

async function site(t, demo = false) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-writer-"));
  const password = randomUUID();
  let server;
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const app = await createApp({
    BLOG_DATA_DIR: dir, BLOG_STORAGE: "local", BLOG_DEMO_CONTENT: String(demo), BLOG_ADMIN_PASSWORD: password,
  });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;

  async function request(url, status, cookie, body, { method = body ? "POST" : "GET", author, marker = true } = {}) {
    const headers = cookie ? { Cookie: cookie } : {};
    if (author) headers["X-Blog-Author"] = encodeURIComponent(author);
    if (body) {
      if (marker) headers["X-Blog-Request"] = "1";
      if (Buffer.isBuffer(body)) {
        headers["Content-Type"] = "application/octet-stream";
        headers["X-Blog-Filename"] = encodeURIComponent("雨.png");
      } else {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(body);
      }
    }
    const res = await fetch(base + url, { method, headers, body });
    assert.equal(res.status, status, method + " " + url);
    if (url.startsWith("/api/writer/")) assert.match(res.headers.get("cache-control"), /no-store/);
    return res;
  }
  async function json(...args) {
    const data = await (await request(...args)).json();
    assert.doesNotMatch(JSON.stringify(data), /"authorId":/);
    return data;
  }
  async function login(username) {
    const response = username === "admin"
      ? await request("/api/admin/login", 200, null, { password })
      : await request("/api/auth/register", 201, null, { username, password: randomUUID() });
    return response.headers.get("set-cookie").split(";", 1)[0];
  }
  return { request, json, login };
}

test("members publish under their normalized account; other writers cannot manage their drafts or posts", async t => {
  const { request, json, login } = await site(t);
  assert.match(await (await request("/write", 200)).text(), /<html/i);
  for (const url of [posts, files, "/api/writer/moods"]) await request(url, 401);
  await request(posts, 401, null, draft);
  const alice = await login("Ａlice茶");
  const bob = await login("bob");
  const admin = await login("admin");
  const author = "alice茶";
  await request("/api/admin/articles", 403, alice);
  await request(posts, 403, alice, draft, { marker: false });
  await request(posts, 409, alice, draft, { author: "bob" });
  assert.ok((await json("/api/writer/moods", 200, alice)).moods.includes(draft.mood));
  const spoof = { ...draft, author: "admin", authorId: "admin" };
  const { article } = await json(posts, 201, alice, spoof, { author });
  const mine = posts + "/" + article.id;
  const detail = "/api/articles/" + article.id;
  assert.equal(article.author, author);
  await request(mine, 409, alice, draft, { method: "PUT", author: "bob" });
  assert.equal((await json(mine, 200, alice)).article.body, draft.body);
  assert.deepEqual((await json(posts, 200, alice)).articles.map(row => row.author), [author]);
  await request(detail, 404, alice);
  for (const [cookie, url] of [[bob, posts], [admin, posts], [admin, "/api/admin/articles"]]) {
    assert.deepEqual((await json(url, 200, cookie)).articles, []);
    await request(url + "/" + article.id, 404, cookie);
    await request(url + "/" + article.id, 404, cookie, draft, { method: "PUT" });
  }

  const update = { ...spoof, status: "published", author: "bob", authorId: randomUUID() };
  assert.equal((await json(mine, 200, alice, update, { method: "PUT", author })).article.author, author);
  const row = (await json("/api/articles", 200)).articles[0];
  assert.equal(row.author, author);
  assert.equal(row.id, article.id);
  const full = (await json(detail, 200)).article;
  assert.equal(full.author, author);
  assert.match(full.html, /<strong>雨后<\/strong>/);
  assert.deepEqual((await json(posts, 200, bob)).articles, []);
  await request(mine, 404, bob, update, { method: "PUT" });
  await request(mine, 200, alice, draft, { method: "PUT" });
  await request(detail, 404, bob);
  await request("/api/auth/members/" + encodeURIComponent(author) + "/status", 200, admin, { disabled: true });
  await request(mine, 401, alice, update, { method: "PUT" });
});

test("legacy articles belong to admin and can only be edited by the original administrator", async t => {
  const { request, json, login } = await site(t, true);
  const admin = await login("admin");
  const bob = await login("bob");
  const { articles } = await json("/api/articles", 200);
  assert.ok(articles.length && articles.every(row => row.author === "admin"));
  const { id } = articles[0];
  assert.equal((await json("/api/articles/" + id, 200)).article.author, "admin");
  assert.deepEqual((await json(posts, 200, bob)).articles, []);
  await request(posts + "/" + id, 404, bob, draft, { method: "PUT" });
  const edit = { ...draft, author: "bob", authorId: randomUUID() };
  const result = await json("/api/admin/articles/" + id, 200, admin, edit, { method: "PUT" });
  assert.equal(result.article.author, "admin");
  assert.equal((await json(posts + "/" + id, 200, admin)).article.author, "admin");
});

test("member attachments and restricted posts use their author's friends, including after revocation", async t => {
  const { request, json, login } = await site(t);
  const alice = await login("alice");
  const bob = await login("bob");
  const admin = await login("admin");
  await request(files, 409, alice, png, { author: "bob" });
  const { attachment } = await json(files, 201, alice, png, { author: "alice" });
  const { key } = attachment;
  const media = "/media/" + key;
  const body = "![雨](" + media + ")";
  assert.ok((await json("/api/writer/preview", 200, alice, { body })).html.includes(files + "/" + key));
  assert.deepEqual((await json(files, 200, alice)).attachments, [attachment]);
  await request(files + "/" + key, 200, alice);
  await request(files + "/archive", 200, alice, { keys: [key] });
  for (const [cookie, library] of [[bob, files], [admin, "/api/admin/attachments"]]) {
    assert.deepEqual((await json(library, 200, cookie)).attachments, []);
    await request(library + "/" + key, 404, cookie);
    await request(library + "/archive", 404, cookie, { keys: [key] });
    await request(library + "/" + key, 404, cookie, {}, { method: "DELETE" });
  }
  const post = { ...draft, body, status: "published", visibility: "friends" };
  const { id } = (await json(posts, 201, alice, post)).article;
  async function visible(cookie, allowed) {
    const status = allowed ? 200 : 404;
    const { articles } = await json("/api/articles", 200, cookie);
    assert.deepEqual(articles.map(row => row.id), allowed ? [id] : []);
    await request("/api/articles/" + id, status, cookie);
    await request(media, status, cookie);
  }
  await visible(alice, true);
  await visible(null, false);
  await visible(admin, false);
  await request("/api/social/requests", 201, bob, { username: "admin" });
  await request("/api/social/accept", 200, admin, { username: "bob" });
  await request("/api/social/requests", 201, bob, { username: "alice" });
  await visible(bob, false);
  await request("/api/social/accept", 200, alice, { username: "bob" });
  await visible(bob, true);
  await request(posts, 400, bob, { ...post, visibility: "public" });
  await request(posts + "/" + id, 200, alice, { ...post, visibility: "private" }, { method: "PUT" });
  await visible(bob, false);
  await visible(admin, false);
  await visible(alice, true);
  await request(posts + "/" + id, 200, alice, post, { method: "PUT" });
  await visible(bob, true);
  await request("/api/social/relations", 200, bob, { username: "alice" }, { method: "DELETE" });
  await visible(bob, false);
  await request(files + "/" + key, 409, alice, {}, { method: "DELETE" });
  await request(posts + "/" + id, 200, alice, { ...post, visibility: "public" }, { method: "PUT" });
  await visible(null, true);
  await request(posts + "/" + id, 200, alice, draft, { method: "PUT" });
  await visible(null, false);
  await request(files + "/" + key, 200, alice, {}, { method: "DELETE" });
});
