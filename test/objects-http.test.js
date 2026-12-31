const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { createApp } = require("../src/server");

const query = (key) => `?key=${encodeURIComponent(key)}`;
const download = (key) => `/download${query(key)}`;

async function site(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-objects-http-"));
  const password = "objects-local-test-password";
  let server;
  t.after(async () => {
    if (server) await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const app = await createApp({
    BLOG_DATA_DIR: dir, BLOG_STORAGE: "local", BLOG_DEMO_CONTENT: "true", BLOG_ADMIN_PASSWORD: password,
  });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = await fetch(`${base}/api/admin/login`, {
    method: "POST", headers: { "Content-Type": "application/json", "X-Blog-Request": "1" },
    body: JSON.stringify({ password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";", 1)[0];

  async function request(method, suffix, body, expected, { authenticated = true, marker = true } = {}) {
    const headers = authenticated ? { Cookie: cookie } : {};
    const raw = Buffer.isBuffer(body);
    if (method !== "GET") {
      headers["Content-Type"] = raw ? "application/octet-stream" : "application/json";
      if (marker) headers["X-Blog-Request"] = "1";
    }
    const response = await fetch(`${base}/api/admin/objects${suffix}`, {
      method, headers, body: raw ? body : JSON.stringify(body),
    });
    assert.equal(response.status, expected, `${method} /objects${suffix}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    return response;
  }
  const list = async () => (await request("GET", "", undefined, 200)).json();
  return { base, cookie, request, list };
}

test("object manager serves a login shell, protects every endpoint and requires marked writes", async (t) => {
  const { base, request } = await site(t);
  const shell = await fetch(`${base}/admin/cos`);
  assert.equal(shell.status, 200);
  assert.match(await shell.text(), /<html/i);
  const writes = [
    ["POST", "/folders", { key: "相册/" }],
    ["PUT", query("封面.txt"), Buffer.from("cover")],
    ["DELETE", "", { key: "封面.txt", etag: "old" }],
  ];
  for (const args of [["GET", "", undefined], ["GET", download("封面.txt"), undefined], ...writes]) {
    await request(...args, 401, { authenticated: false });
  }
  for (const args of writes) await request(...args, 403, { marker: false });
});

test("the manager defaults to local storage and never redirects unsupported selections to it", async t => {
  const { request, list } = await site(t);
  const local = await list();
  assert.equal(local.mode, "local");
  assert.equal(local.cosConfigured, false);
  assert.deepEqual(local.capabilities, { upload: true, delete: true });
  assert.deepEqual(await (await request("GET", "?mode=local", undefined, 200)).json(), local);
  for (const [mode, expected] of [["cos", 409], ["unknown", 400], ["local&mode=cos", 400]]) {
    await request("GET", "?mode=" + mode, undefined, expected);
    await request("PUT", "?mode=" + mode + "&key=target.txt", Buffer.from("file"), expected);
  }
  assert.deepEqual((await list()).objects, []);
});

test("object folders, binary downloads, name conflicts and conditional deletion", async (t) => {
  const { request, list } = await site(t);
  const key = "相册/夏日.html";
  const bytes = Buffer.concat([Buffer.from("<p>夏日</p>"), Buffer.from([0, 255])]);
  await request("PUT", query(key), bytes, 409);
  const { object: folder } = await (await request("POST", "/folders", { key: "相册/" }, 201)).json();
  await request("POST", "/folders", { key: "相册/" }, 409);
  await request("PUT", query("相册"), bytes, 409);
  const { object: file } = await (await request("PUT", query(key), bytes, 201)).json();
  for (const [object, name, size] of [[folder, "相册/", 0], [file, key, bytes.length]]) {
    assert.deepEqual(Object.keys(object).sort(), ["etag", "key", "size", "updatedAt"]);
    assert.equal(object.key, name);
    assert.equal(object.size, size);
    assert.ok(Number.isFinite(Date.parse(object.updatedAt)));
    assert.match(object.etag, /\S/);
  }
  await request("PUT", query(key), Buffer.from("replacement"), 409);
  await request("POST", "/folders", { key: `${key}/` }, 409);
  const remove = (object, status) => request("DELETE", "", { key: object.key, etag: object.etag }, status);
  await remove(folder, 409);
  await remove({ key, etag: folder.etag }, 409);
  const { mode, objects } = await list();
  assert.equal(mode, "local");
  assert.deepEqual(new Set(objects), new Set([folder, file]));
  const response = await request("GET", download(key), undefined, 200);
  assert.match(response.headers.get("content-disposition"), /^attachment\b/i);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
  await remove(file, 200);
  await remove(folder, 200);
  assert.deepEqual((await list()).objects, []);
});

test("invalid paths, malformed fields and out-of-range sizes create no objects", async (t) => {
  const { request, list } = await site(t);
  for (const key of ["", "../outside", "/absolute", "a//b", "a\\b"]) {
    await request("PUT", query(key), Buffer.from("x"), 400);
  }
  await request("GET", download("../outside"), undefined, 400);
  await request("POST", "/folders", { key: 7 }, 400);
  await request("DELETE", "", { key: "file" }, 400);
  await request("PUT", query("empty"), Buffer.alloc(0), 400);
  await request("PUT", query("large"), Buffer.alloc(10 * 1024 * 1024 + 1), 413);
  assert.deepEqual((await list()).objects, []);
});

test("object keys are isolated from blog article files and the attachment library", async (t) => {
  const { base, cookie, request, list } = await site(t);
  const { articles } = await (await fetch(`${base}/api/articles`)).json();
  const url = `${base}/api/articles/${articles[0].id}`;
  const original = await (await fetch(url)).json();
  assert.deepEqual((await list()).objects, []);
  const key = `${articles[0].id}.json`;
  const { object } = await (await request("PUT", query(key), Buffer.from("private"), 201)).json();
  assert.deepEqual((await list()).objects, [object]);
  assert.deepEqual(await (await fetch(url)).json(), original);
  const library = await fetch(`${base}/api/admin/attachments`, { headers: { Cookie: cookie } });
  assert.deepEqual((await library.json()).attachments, []);
  await request("DELETE", "", { key, etag: object.etag }, 200);
  assert.deepEqual(await (await fetch(url)).json(), original);
});
