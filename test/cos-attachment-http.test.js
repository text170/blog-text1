"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { createApp } = require("../src/server");

const library = "/api/writer/attachments";
const posts = "/api/writer/articles";
const filename = "雨后 (1).png";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT9sAAAAASUVORK5CYII=", "base64");

function memoryCOS() {
  const objects = new Map();
  function head({ Key }) {
    const entry = objects.get(Key);
    if (!entry) throw Object.assign(new Error("Missing"), { statusCode: 404, code: "NoSuchKey" });
    return { ETag: entry.headers.etag, headers: entry.headers };
  }
  return {
    objects,
    async putObject({ Key, Body, ContentType, Headers }) {
      const ETag = '"' + randomUUID() + '"';
      const headers = { etag: ETag, "content-type": ContentType, "content-length": String(Body.length) };
      for (const [name, value] of Object.entries(Headers)) {
        if (/^x-cos-meta-/i.test(name)) headers[name.toLowerCase()] = value;
      }
      objects.set(Key, { headers, body: Buffer.from(Body) });
      return { ETag, headers: { etag: ETag } };
    },
    async headObject(params) { return head(params); },
    async getObject(params) {
      const { ETag, headers } = head(params);
      const { body } = objects.get(params.Key);
      if (!params.Range) return { ETag, headers, Body: body };
      const end = Math.min(Number(params.Range.split("-")[1]), body.length - 1);
      const partial = { "content-range": "bytes 0-" + end + "/" + body.length, "content-length": String(end + 1) };
      return { ETag, headers: { ...headers, ...partial }, Body: body.subarray(0, end + 1) };
    },
    async getBucket({ Prefix }) {
      const Contents = [...objects.keys()].filter(key => key.startsWith(Prefix))
        .map(Key => ({ Key, Size: String(objects.get(Key).body.length), ETag: objects.get(Key).headers.etag }));
      return { Contents, IsTruncated: "false" };
    },
    async deleteObject({ Key }) { objects.delete(Key); return {}; },
  };
}

async function site(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-cos-attachments-"));
  const client = memoryCOS();
  let server;
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const env = {
    BLOG_DATA_DIR: dir, BLOG_DEMO_CONTENT: "false", BLOG_STORAGE: "local",
    BLOG_ADMIN_PASSWORD: randomUUID(), BLOG_ATTACHMENT_STORAGE: "cos",
    ATTACHMENT_COS_BUCKET: "test-media-1250000000", ATTACHMENT_COS_REGION: "ap-guangzhou",
    ATTACHMENT_COS_SECRET_ID: "fake-sdk-id", ATTACHMENT_COS_SECRET_KEY: "fake-sdk-key",
  };
  const app = await createApp(env, undefined, { attachmentClient: client });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  async function request(url, status, cookie, data, method = data ? "POST" : "GET") {
    const headers = cookie ? { Cookie: cookie } : {};
    if (data) {
      headers["X-Blog-Request"] = "1";
      if (Buffer.isBuffer(data)) {
        headers["X-Blog-Filename"] = encodeURIComponent(filename);
        headers["Content-Type"] = "application/octet-stream";
      } else {
        headers["Content-Type"] = "application/json";
        data = JSON.stringify(data);
      }
    }
    const res = await fetch(origin + url, { headers, method, body: data });
    assert.equal(res.status, status, method + " " + url);
    return res;
  }
  async function register(username) {
    const res = await request("/api/auth/register", 201, null, { username, password: randomUUID() });
    return res.headers.get("set-cookie").split(";", 1)[0];
  }
  return { client, dir, request, register };
}

test("COS files follow each writer's permissions while articles and accounts remain local", async t => {
  const { client, dir, request, register } = await site(t);
  const alice = await register("alice");
  const bob = await register("bob");
  const { attachment } = await (await request(library, 201, alice, png)).json();
  const { key } = attachment;
  assert.equal(attachment.name, filename);
  assert.equal(client.objects.size, 1);
  const managed = library + "/" + key;
  const media = "/media/" + key;
  const post = { title: "散步", summary: "", body: "![雨后](" + media + ")", status: "published", visibility: "private" };
  const list = await (await request(library, 200, alice)).json();
  assert.equal(list.storage, "cos");
  assert.deepEqual(list.attachments, [attachment]);
  assert.doesNotMatch(JSON.stringify(list), /fake-sdk|test-media|blog\/attachments/);
  assert.deepEqual((await (await request(library, 200, bob)).json()).attachments, []);
  await request(managed, 404, bob);
  await request(library + "/archive", 404, bob, { keys: [key] });
  await request(managed, 404, bob, {}, "DELETE");
  await request(posts, 400, bob, post);
  const download = await request(managed + "?download=1", 200, alice);
  assert.match(download.headers.get("content-disposition"), /^attachment/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), png);
  const archive = await request(library + "/archive", 200, alice, { keys: [key] });
  assert.deepEqual(Buffer.from(unzipSync(new Uint8Array(await archive.arrayBuffer()))["01-" + filename]), png);

  const { article } = await (await request(posts, 201, alice, post)).json();
  const saved = JSON.parse(await fs.readFile(path.join(dir, article.id + ".json"), "utf8"));
  assert.equal(saved.body, post.body);
  assert.deepEqual([...client.objects.keys()], ["blog/attachments/" + saved.authorId + "/" + key]);
  await assert.rejects(fs.stat(path.join(dir, "attachments")), { code: "ENOENT" });
  await request(media, 200, alice);
  const getObject = client.getObject;
  const read = t.mock.method(client, "getObject");
  await request(media, 404, bob);
  await request(media, 404);
  assert.equal(read.mock.callCount(), 0);
  const update = fields => request(posts + "/" + article.id, 200, alice, { ...post, ...fields }, "PUT");
  await update({ visibility: "public" });
  const exposed = await request(media, 200);
  assert.equal(exposed.headers.get("cache-control"), "no-store");
  assert.deepEqual(Buffer.from(await exposed.arrayBuffer()), png);
  // Withdraw during the cloud round trip. Even the request already in flight loses access.
  read.mock.mockImplementationOnce(async params => {
    const file = await getObject(params);
    await update({ status: "draft" });
    return file;
  });
  await request(media, 404);
  await request(media, 404);
  assert.equal(read.mock.callCount(), 2);
  await update({ visibility: "friends" });
  await request("/api/social/requests", 201, bob, { username: "alice" });
  await request("/api/social/accept", 200, alice, { username: "bob" });
  await request(media, 200, bob);
  // Revoking friendship changes the audience without invalidating the article index.
  read.mock.mockImplementationOnce(async params => {
    const file = await getObject(params);
    await request("/api/social/relations", 200, bob, { username: "alice" }, "DELETE");
    return file;
  });
  await request(media, 404, bob);
  assert.equal(read.mock.callCount(), 4);
  await request(managed, 409, alice, {}, "DELETE");
  assert.equal(client.objects.size, 1);
  await update({ status: "draft", body: "已移除图片" });
  await request(managed, 200, alice, {}, "DELETE");
  assert.equal(client.objects.size, 0);
  await request(managed, 404, alice);
});

test("COS errors are sanitized and failed uploads never fall back to local writes", async t => {
  const { client, dir, request, register } = await site(t);
  const alice = await register("alice");
  const denied = async () => {
    throw Object.assign(new Error("fake-sdk-key for test-media-1250000000"), { code: "AccessDenied", statusCode: 403 });
  };
  t.mock.method(client, "putObject", denied);
  t.mock.method(client, "getBucket", denied);
  for (const data of [png, undefined]) {
    const response = await request(library, 502, alice, data);
    const message = await response.json();
    assert.ok(message.error);
    assert.doesNotMatch(JSON.stringify(message), /fake-sdk|test-media|AccessDenied/);
  }
  assert.equal(client.objects.size, 0);
  await assert.rejects(fs.stat(path.join(dir, "attachments")), { code: "ENOENT" });
});
