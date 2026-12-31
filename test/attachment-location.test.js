"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { createApp } = require("../src/server");

const settings = "/api/admin/attachment-storage";
const library = "/api/writer/attachments";
const posts = "/api/writer/articles";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT9sAAAAASUVORK5CYII=", "base64");
const cloud = {
  ATTACHMENT_COS_BUCKET: "test-media-1250000000", ATTACHMENT_COS_REGION: "ap-guangzhou",
  ATTACHMENT_COS_SECRET_ID: "fake-id", ATTACHMENT_COS_SECRET_KEY: "fake-key",
};

function offlineClient() {
  const objects = new Map();
  function find({ Key }) {
    const object = objects.get(Key);
    if (!object) throw Object.assign(new Error("Missing"), { code: "NoSuchKey", statusCode: 404 });
    return object;
  }
  return {
    objects,
    async putObject({ Key, Body, ContentType, Headers }) {
      const headers = { ...Headers, "content-type": ContentType, "content-length": String(Body.length) };
      objects.set(Key, { headers, Body: Buffer.from(Body) });
    },
    async getObject(params) { return find(params); },
    async headObject(params) { return { headers: find(params).headers }; },
    async getBucket({ Prefix }) {
      return { Contents: [...objects.keys()].filter(key => key.startsWith(Prefix)).map(Key => ({ Key })) };
    },
    async deleteObject({ Key }) { objects.delete(Key); },
  };
}

async function site(t, config = cloud) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-attachment-location-"));
  const env = { BLOG_DATA_DIR: dir, BLOG_DEMO_CONTENT: "false", BLOG_ADMIN_PASSWORD: randomUUID(), ...config };
  const client = offlineClient();
  let server;
  const stop = () => new Promise(resolve => server.close(resolve));
  t.after(async () => {
    if (server?.listening) await stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  async function restart() {
    if (server?.listening) await stop();
    const app = await createApp({ ...env }, undefined, { attachmentClient: client });
    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  await restart();

  async function request(url, status, cookie, body, { method = body ? "POST" : "GET", marker = true } = {}) {
    const headers = cookie ? { Cookie: cookie } : {};
    if (body) {
      if (marker) headers["X-Blog-Request"] = "1";
      if (Buffer.isBuffer(body)) {
        headers["Content-Type"] = "application/octet-stream";
        headers["X-Blog-Filename"] = "photo.png";
      } else {
        headers["Content-Type"] = "application/json";
        body = JSON.stringify(body);
      }
    }
    const res = await fetch("http://127.0.0.1:" + server.address().port + url, { method, headers, body });
    assert.equal(res.status, status, method + " " + url);
    if (url === settings) assert.equal(res.headers.get("cache-control"), "no-store");
    return res;
  }
  const account = { username: "alice", password: randomUUID() };
  const cookieOf = res => res.headers.get("set-cookie").split(";", 1)[0];
  const loginAdmin = async () => cookieOf(await request("/api/admin/login", 200, null, { password: env.BLOG_ADMIN_PASSWORD }));
  const loginWriter = async () => cookieOf(await request("/api/auth/login", 200, null, account));
  const register = async () => cookieOf(await request("/api/auth/register", 201, null, account));
  const get = async cookie => (await request(settings, 200, cookie)).json();
  const select = async (cookie, mode, status = 200) => (await request(settings, status, cookie, { mode }, { method: "PUT" })).json();
  return { client, request, restart, loginAdmin, loginWriter, register, get, select };
}

test("only administrators can read or change the attachment destination, and missing COS never activates", async t => {
  const { request, loginAdmin, register, get, select } = await site(t, {});
  const admin = await loginAdmin();
  const writer = await register();
  for (const [cookie, status] of [[null, 401], [writer, 403]]) {
    await request(settings, status, cookie);
    await select(cookie, "cos", status);
  }
  await request(settings, 403, admin, { mode: "cos" }, { method: "PUT", marker: false });
  await request(settings, 403, admin, png, { method: "PUT" });
  for (const mode of [undefined, null, "cloud", ["local"]]) await select(admin, mode, 400);
  await select(admin, "cos", 409);
  assert.deepEqual(await get(admin), { mode: "local", cosConfigured: false });
  await request(library, 201, writer, png);
});

test("a failed COS access check leaves the saved destination intact and returns a safe error", async t => {
  const { client, loginAdmin, restart, get, select } = await site(t);
  const admin = await loginAdmin();
  const probe = t.mock.method(client, "getBucket", async () => {
    throw Object.assign(new Error("fake-key for test-media"), { code: "AccessDenied", statusCode: 403 });
  });
  const local = { mode: "local", cosConfigured: true };
  assert.deepEqual(await get(admin), local);
  assert.equal(probe.mock.callCount(), 0);
  const error = await select(admin, "cos", 502);
  assert.ok(error.error);
  assert.doesNotMatch(JSON.stringify(error), /AccessDenied|fake-key|test-media/);
  assert.ok(probe.mock.callCount() > 0);
  assert.deepEqual(await get(admin), local);
  await restart();
  assert.deepEqual(await get(await loginAdmin()), local);
});

test("new writes follow the persisted location while both stores still serve each author's existing links", async t => {
  const { request, client, restart, loginAdmin, loginWriter, register, get, select } = await site(t);
  let admin = await loginAdmin();
  let writer = await register();
  const upload = async () => (await (await request(library, 201, writer, png)).json()).attachment.key;
  const local = { mode: "local", cosConfigured: true };
  const cos = { mode: "cos", cosConfigured: true };
  const first = await upload();
  assert.equal(client.objects.size, 0);
  assert.deepEqual(await select(admin, "cos"), cos);
  assert.equal(client.objects.size, 0);
  await restart();
  admin = await loginAdmin();
  writer = await loginWriter();
  assert.deepEqual(await get(admin), cos);
  const second = await upload();
  const keys = [first, second];
  assert.equal(client.objects.size, 1);
  assert.ok([...client.objects.keys()][0].endsWith("/" + second));
  const post = {
    title: "两地图片", summary: "", body: keys.map(key => "![图](/media/" + key + ")").join("\n\n"),
    status: "published", visibility: "private",
  };
  const { article } = await (await request(posts, 201, writer, post)).json();
  for (const key of keys) {
    await request("/media/" + key, 404);
    await request("/media/" + key, 200, writer);
    await request(library + "/" + key, 404, admin);
  }
  assert.deepEqual(await select(admin, "local"), local);
  await restart();
  admin = await loginAdmin();
  writer = await loginWriter();
  assert.deepEqual(await get(admin), local);
  const third = await upload();
  assert.equal(client.objects.size, 1);
  const { attachments } = await (await request(library, 200, writer)).json();
  assert.deepEqual(attachments.map(item => item.key).sort(), [...keys, third].sort());
  await request(posts + "/" + article.id, 200, writer, { ...post, visibility: "public" }, { method: "PUT" });
  for (const key of keys) {
    assert.deepEqual(Buffer.from(await (await request("/media/" + key, 200)).arrayBuffer()), png);
    await request(library + "/" + key, 409, writer, {}, { method: "DELETE" });
  }
  await request("/media/" + third, 404);
});
