const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const COS = require("cos-nodejs-sdk-v5");
const { createAttachmentProvider, createAttachmentStore, maxFileSize } = require("../src/attachments");
const { CosAttachmentError } = require("../src/cos-attachments");

const env = {
  BLOG_ATTACHMENT_STORAGE: "cos", COS_BUCKET: "offline-1250000000", COS_REGION: "ap-guangzhou",
  COS_SECRET_ID: "test-id", COS_SECRET_KEY: "test-key",
};
const bytes = Buffer.from("GIF89a", "ascii");
const info = { type: "image/gif", name: "晚霞 🎨.gif", size: bytes.length, extension: "gif" };
const createdAt = "2025-10-02T00:00:00.000Z";
const headers = {
  "content-type": info.type, "content-length": String(info.size),
  "x-cos-meta-blog-name": Buffer.from(info.name).toString("base64url"), "x-cos-meta-blog-created": createdAt,
};

test("attachment configuration is independent of article storage and rejects mixed keys or overlapping prefixes", async () => {
  assert.equal(createAttachmentProvider({ BLOG_STORAGE: "cos" }).mode, "local");
  for (const bad of [
    { BLOG_ATTACHMENT_STORAGE: "s3" }, { ATTACHMENT_COS_SECRET_ID: "partial" },
    { ATTACHMENT_COS_SECRET_KEY: "partial" }, { COS_SECRET_KEY: "" }, { COS_BUCKET: "" },
    { COS_BUCKET: "https://example.org" }, { COS_REGION: "../ap-shanghai" },
    ...["/", "a/../b", "/files", "blog", "blog/articles/a", "a//b/", "a\\b", "a%2fb"].map(ATTACHMENT_COS_PREFIX => ({ ATTACHMENT_COS_PREFIX })),
  ]) assert.throws(() => createAttachmentProvider({ ...env, ...bad }), /BLOG_ATTACHMENT_STORAGE|ATTACHMENT_COS/);
  assert.throws(() => createAttachmentStore(env, "../../admin"), /owner/);
  const store = createAttachmentStore(env);
  for (const bad of ["../key", "admin/a.jpg", "x.png", ""]) {
    for (const op of ["read", "remove", "get"]) await assert.rejects(store[op](bad), TypeError);
  }
  const cloud = createAttachmentProvider({
    ...env, ATTACHMENT_COS_BUCKET: "photos-1250000000", ATTACHMENT_COS_REGION: "ap-shanghai",
    ATTACHMENT_COS_PREFIX: "写作/图片", ATTACHMENT_COS_SECRET_ID: "file-id", ATTACHMENT_COS_SECRET_KEY: "file-key",
  }, { async getBucket(params) {
    assert.deepEqual(params, { Bucket: "photos-1250000000", Region: "ap-shanghai", Prefix: "写作/图片/admin/", MaxKeys: 1000 });
    return { Contents: [] };
  } });
  assert.deepEqual(await cloud.forOwner().list(), []);
});

test("COS listing stays within its owner, bounds concurrency and requires advancing pagination", async () => {
  const keys = Array.from({ length: 11 }, () => randomUUID() + ".gif").sort();
  let pages = 0, reading = 0, peak = 0;
  const client = {
    async getBucket({ Prefix, Marker }) {
      pages++;
      if (Marker) {
        assert.equal(Marker, Prefix + keys[9]);
        return { Contents: [{ Key: Prefix + keys[10] }] };
      }
      return {
        Contents: [{ Key: "other/" + keys[10] }, { Key: Prefix + "nested/" + keys[10] },
          ...keys.slice(0, 10).map(key => ({ Key: Prefix + key }))],
        IsTruncated: "true",
      };
    },
    async headObject({ Key }) {
      peak = Math.max(peak, ++reading);
      await new Promise(resolve => setImmediate(resolve));
      reading--;
      if (Key.endsWith(keys[0])) throw { code: "404", statusCode: 404 };
      return { headers };
    },
  };
  const store = createAttachmentProvider(env, client).forOwner();
  assert.deepEqual((await store.list()).map(item => item.key), keys.slice(1));
  assert.ok(peak > 1 && peak <= 8);
  assert.equal(pages, 2);
  client.getBucket = async ({ Prefix }) => ({ IsTruncated: true, NextMarker: Prefix + keys[0] });
  await assert.rejects(store.list(), CosAttachmentError);
  client.getBucket = async () => ({ IsTruncated: true, NextMarker: "other" });
  await assert.rejects(store.list(), CosAttachmentError);
});

test("COS reads reject broken metadata, overlong bodies and bucket errors, and migration requires overwrite protection", async () => {
  const key = randomUUID() + ".gif";
  const client = {};
  const store = createAttachmentProvider(env, client).forOwner();
  for (const override of [
    { "content-type": "text/html" }, { "content-length": maxFileSize + 1 }, { "content-length": 1 },
    { "x-cos-meta-blog-name": Buffer.from("../outside").toString("base64url") },
    { "x-cos-meta-blog-created": "unknown" }, { "content-range": "bytes 0-5/700" },
  ]) {
    client.getObject = async () => ({ headers: { ...headers, ...override }, Body: bytes });
    await assert.rejects(store.read(key), CosAttachmentError);
  }
  client.getObject = async () => { throw { statusCode: 404, error: { Code: "NoSuchBucket" } }; };
  await assert.rejects(store.read(key), CosAttachmentError);
  let writes = 0;
  client.putObject = async () => { writes++; };
  for (const version of [{ Status: "Enabled" }, { Status: "Suspended" }, undefined]) {
    client.getBucketVersioning = async () => ({ VersioningConfiguration: version });
    await assert.rejects(store.importFile({ ...info, key, createdAt }, bytes), /版本控制/);
  }
  assert.equal(writes, 0);
});

test("Tencent COS SDK round-trips a single private object and Chinese metadata over loopback", async t => {
  const requests = [];
  let stored;
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    requests.push({ method: req.method, path: url.pathname, headers: req.headers });
    if (url.searchParams.has("versioning")) return res.end("<VersioningConfiguration></VersioningConfiguration>");
    if (req.method === "PUT") {
      if (stored) return res.writeHead(409).end("<Error><Code>FileAlreadyExists</Code></Error>");
      stored = {
        headers: { ...Object.fromEntries(Object.entries(req.headers).filter(([key]) => key.startsWith("x-cos-meta-"))),
          "content-type": req.headers["content-type"], "content-length": req.headers["content-length"] },
        body: Buffer.concat(parts), path: url.pathname,
      };
      return res.end();
    }
    if (!stored || stored.path !== url.pathname) return res.writeHead(404).end();
    if (req.method === "DELETE") {
      stored = null;
      return res.writeHead(204).end();
    }
    if (req.method === "HEAD") return res.writeHead(200, stored.headers).end();
    res.writeHead(206, { ...stored.headers, "content-range": "bytes 0-5/6" }).end(stored.body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  const client = new COS({
    Domain: "http://127.0.0.1:" + server.address().port, SecretId: "test-id", SecretKey: "test-key",
    Timeout: 2500, UploadCheckContentMd5: true, KeepAlive: false,
  });
  const store = createAttachmentProvider(env, client).forOwner();
  const attachment = await store.save(info, bytes);
  const { key } = attachment;
  assert.equal(requests[0].path, "/blog/attachments/admin/" + key);
  assert.equal(requests[0].headers["x-cos-forbid-overwrite"], "true");
  assert.ok(requests[0].headers["content-md5"]);
  assert.ok(!requests[0].headers["x-cos-acl"]);
  assert.deepEqual(await store.get(key), attachment);
  assert.deepEqual(await store.read(key), { attachment, body: bytes });
  assert.equal(requests.at(-1).headers.range, "bytes=0-" + maxFileSize);
  await store.remove(key);
  assert.equal(await store.get(key), null);
  assert.equal(await store.read(key), null);
  await store.importFile(attachment, bytes);
  assert.deepEqual(await store.read(key), { attachment, body: bytes });
  await assert.rejects(store.importFile(attachment, bytes), CosAttachmentError);
});
