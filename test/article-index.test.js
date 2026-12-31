const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { once } = require("node:events");
const { createApp } = require("../src/server");
const { createArticleIndex } = require("../src/article-index");
const { createAttachmentStore } = require("../src/attachments");
const [published, , , draft] = require("../src/demo-articles");

test("concurrent listings share work and a failed refresh cannot serve stale permissions", async () => {
  let now = 0;
  let lists = 0;
  let scans = 0;
  const store = { async list() {
    lists++;
    if (lists === 2) throw new Error("unavailable");
    return lists === 1 ? [published, draft] : [draft];
  } };
  const index = createArticleIndex(store, (body) => {
    scans++;
    return body === draft.body ? ["shared", "hidden"] : ["shared"];
  }, () => now);
  const results = await Promise.all(Array.from({ length: 20 }, () => index.read()));
  const initial = results[0];
  assert.ok(results.every((value) => value === initial));
  assert.deepEqual(initial.published.map(({ id }) => id), [published.id]);
  assert.deepEqual(initial.admin.map(({ id }) => id), [draft.id, published.id]);
  assert.equal(initial.admin[0].body, undefined);
  assert.equal(initial.media.get("shared"), true);
  assert.equal(initial.media.get("hidden"), false);
  now = 29_999;
  assert.equal(await index.read(), initial);
  assert.equal(lists, 1);
  assert.equal(scans, 2);

  now++;
  assert.equal(index.isCurrent(initial), false);
  await assert.rejects(index.read(), /unavailable/);
  assert.equal((await index.read()).media.get("shared"), false);
  assert.equal(lists, 3);
});

test("readers waiting on an old listing see the new version after withdrawal", async () => {
  const old = Promise.withResolvers();
  let lists = 0;
  const index = createArticleIndex({
    list: () => ++lists === 1 ? old.promise : [draft],
  }, () => ["photo"]);
  const pending = index.read();
  index.invalidate();
  const current = await index.read();
  old.resolve([published]);
  assert.equal(await pending, current);
  assert.equal(await index.read(), current);
  assert.deepEqual(current.published, []);
  assert.equal(current.media.get("photo"), false);
  assert.equal(lists, 2);
});

test("an oversized index is complete for its readers and released afterwards", async () => {
  const references = Array.from({ length: 16_385 }, (_, i) => String(i));
  const index = createArticleIndex({ list: () => [published] }, () => references);
  const first = await index.read();
  assert.equal(first.media.get(references.at(-1)), true);
  assert.notEqual(await index.read(), first);
});

async function localSite(t, store) {
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-index-"));
  const env = { BLOG_DATA_DIR: dir, BLOG_ADMIN_PASSWORD: "temporary-test-passphrase" };
  const server = (await createApp(env, store)).listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await fs.rm(dir, { force: true, recursive: true });
  });
  await once(server, "listening");
  const request = (url, opts) => fetch("http://127.0.0.1:" + server.address().port + url, opts);
  const headers = { "Content-Type": "application/json", "X-Blog-Request": "1" };
  const login = await request("/api/admin/login", {
    method: "POST", headers, body: JSON.stringify({ password: env.BLOG_ADMIN_PASSWORD }),
  });
  headers.Cookie = login.headers.get("set-cookie").split(";")[0];
  return { request, headers, attachments: createAttachmentStore(env) };
}

test("article lists share media authorization, writes revoke access and deletes check external drafts", async (t) => {
  let lists = 0;
  let post;
  const store = {
    list: async () => { lists++; return [post]; },
    get: async () => post,
    save: async (value) => { post = value; },
  };
  const { request, headers, attachments } = await localSite(t, store);
  const bytes = Buffer.from("%PDF-1.4\n%%EOF\n");
  const { key } = await attachments.save({
    name: "notes.pdf", extension: "pdf", type: "application/pdf", size: bytes.length,
  }, bytes);
  const media = "/media/" + key;
  const link = '<a href="/m&#101;dia/' + key + '">notes</a>';
  post = { ...published, body: link };
  assert.equal((await request("/api/articles")).status, 200);
  assert.equal((await request("/api/admin/articles", { headers })).status, 200);
  const file = await request(media);
  assert.equal(file.status, 200);
  assert.match(file.headers.get("content-disposition"), /^attachment/);
  assert.equal(lists, 1);

  // Finish a withdrawal after the permission check but before the file is sent.
  const readFile = fs.readFile;
  let withdraw;
  const reader = t.mock.method(fs, "readFile", async (filename, ...options) => {
    const result = await readFile(filename, ...options);
    if (filename.endsWith(path.join(key, "content"))) {
      withdraw = await request("/api/admin/articles/" + post.id, {
        method: "PUT", headers, body: JSON.stringify({ ...post, status: "draft", body: "withdrawn" }),
      });
    }
    return result;
  });
  const pending = await request(media);
  reader.mock.restore();
  assert.equal(withdraw.status, 200);
  assert.equal(pending.status, 404);
  assert.equal((await request(media)).status, 404);
  assert.deepEqual(await (await request("/api/articles")).json(), { articles: [] });
  assert.equal(lists, 2);
  post = { ...post, body: link };
  const remove = await request("/api/admin/attachments/" + key, { method: "DELETE", headers, body: "{}" });
  assert.equal(remove.status, 409);
  assert.equal((await request(media)).status, 404);
  assert.equal(lists, 3);
});

test("the webfont can be reused, and stable asset URLs and public lists support ETag revalidation", async (t) => {
  const { request } = await localSite(t, { list: async () => [published] });
  const font = "/fonts/HuWenMingChaoTi.woff2";
  for (const url of ["/", "/styles.css", "/app.js", "/api/articles", font]) {
    const result = await request(url, { method: "HEAD" });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get("cache-control"), url === font ? "public, max-age=2592000" : "no-cache");
    const etag = result.headers.get("etag");
    assert.ok(etag);
    const conditional = await request(url, {
      method: "HEAD", headers: { "If-None-Match": etag, "Cache-Control": "max-age=0" },
    });
    assert.equal(conditional.status, 304, url);
  }
});
