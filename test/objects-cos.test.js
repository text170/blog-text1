const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createCosObjects } = require("../src/objects/cos");

const bucket = { Bucket: "offline-1250000000", Region: "ap-guangzhou" };
const options = { ...bucket, prefix: "manager/" };
const key = "相册/傍晚.png";
const Key = options.prefix + key;
const updatedAt = "2026-01-01T01:00:00.000Z";
const date = new Date(updatedAt).toUTCString();
const ETag = '"abc-2"';
const header = (size) => ({ ETag, headers: { "last-modified": date, "content-length": String(size) } });
const meta = { key, size: 3, updatedAt, etag: "abc-2" };
const body = Buffer.from([0, 128, 255]);

test("COS requires a scoped, independent prefix and rejects unsafe keys before contacting the client", async () => {
  const client = new Proxy({}, { get() { assert.fail("unexpected client access"); } });
  for (const prefix of [undefined, "", "/", "manager", "blog/", "blog/articles/", "blog/articles/x/",
    "/root/", "a//", "a/../", "a/./b/", " a/", "a\\b/", "%2e%2e/", "a\n/", "a".repeat(849) + "/"]) {
    assert.throws(() => createCosObjects(client, { ...options, prefix }), /prefix/i);
  }
  const store = createCosObjects(client, options);
  for (const bad of ["", "/", "/x", "./x", "a//b", "a/..", "\\x", "a\0b", "%2e%2e/x", "x%2fy", "字".repeat(281)]) {
    await assert.rejects(store.get(bad), { status: 400 });
    await assert.rejects(store.put(bad, body), { status: 400 });
    await assert.rejects(store.remove(bad, meta.etag), { status: 400 });
  }
  await assert.rejects(store.put("相册/", body), { status: 400 });
  await assert.rejects(store.put(key, "text"), { status: 400 });
  await assert.rejects(store.put(key, Buffer.alloc(10 * 1024 * 1024 + 1)), { status: 413 });
});

test("COS lists scoped files and directory markers across pages without reading bodies", async () => {
  const folder = { Key: "manager/相册/", Size: "0", ETag, LastModified: updatedAt };
  const markers = [];
  const store = createCosObjects({
    async getBucket({ Marker, ...params }) {
      assert.deepEqual(params, { ...bucket, Prefix: options.prefix, MaxKeys: 1000 });
      markers.push(Marker);
      if (!Marker) return {
        Contents: [{ Key: "blog/articles/private" }, { Key: "manager/" }, { Key: "manager/../private" }, folder],
        IsTruncated: "true", NextMarker: folder.Key,
      };
      if (Marker === folder.Key) return { Contents: [{ ...folder, Key, Size: "3" }], IsTruncated: true };
      return { Contents: [], IsTruncated: "false" };
    },
  }, options);
  assert.deepEqual(await store.list(), [{ ...meta, key: "相册/", size: 0 }, meta]);
  assert.deepEqual(markers, [undefined, folder.Key, Key]);
});

test("COS stops on missing, out-of-scope or stalled markers and bounds pagination", async () => {
  for (const NextMarker of [undefined, "outside/key", Key]) {
    const store = createCosObjects({ async getBucket() { return { IsTruncated: true, NextMarker }; } }, options);
    await assert.rejects(store.list(), { status: 502 });
  }
  let count = 0;
  const store = createCosObjects({
    async getBucket() {
      assert.ok(++count <= 10);
      return { IsTruncated: true, NextMarker: `manager/${String(count).padStart(3, "0")}` };
    },
  }, options);
  await assert.rejects(store.list(), { status: 413 });
});

test("COS checks size before downloading, pins the ETag and rejects changed or incomplete results", async () => {
  let size = 3;
  let reads = 0;
  let response = { ETag, Body: body };
  const store = createCosObjects({
    async headObject(params) {
      assert.deepEqual(params, { ...bucket, Key });
      return header(size);
    },
    async getObject(params) {
      reads++;
      assert.deepEqual(params, { ...bucket, Key, Range: "bytes=0-2", IfMatch: ETag });
      return response;
    },
  }, options);
  assert.deepEqual(await store.get(key), { ...meta, body });
  response = { ETag: '"new"', Body: body };
  await assert.rejects(store.get(key), { status: 409 });
  response = { ETag, Body: body.subarray(1) };
  await assert.rejects(store.get(key), { status: 502 });
  size = 10 * 1024 * 1024 + 1;
  await assert.rejects(store.get(key), { status: 413 });
  size = "unknown";
  await assert.rejects(store.get(key), { status: 502 });
  size = 0;
  assert.deepEqual(await store.get(key), { ...meta, size: 0, body: Buffer.alloc(0) });
  assert.equal(reads, 3);
});

test("COS distinguishes absent objects, conditional GET conflicts and permission errors", async () => {
  let error = { statusCode: 404 };
  const store = createCosObjects({
    async headObject() { if (error) throw error; return header(3); },
    async getObject() { throw { statusCode: 412 }; },
  }, options);
  assert.equal(await store.get(key), null);
  await assert.rejects(store.remove(key, meta.etag), { status: 404 });
  error = { statusCode: 403, code: "AccessDenied" };
  await assert.rejects(store.get(key), { code: "AccessDenied" });
  error = null;
  await assert.rejects(store.get(key), { status: 409 });
});

test("COS creates only with overwrite protection in a confirmed unversioned bucket", async () => {
  let version = {};
  let writes = 0;
  const store = createCosObjects({
    async getBucketVersioning(params) {
      assert.deepEqual(params, bucket);
      return { VersioningConfiguration: version };
    },
    async putObject(params) {
      writes++;
      assert.deepEqual(params, {
        ...bucket, Key, Body: body, ContentLength: 3, ContentType: "application/octet-stream",
        Headers: { "x-cos-forbid-overwrite": "true" },
      });
      if (writes === 2) throw { statusCode: 409, code: "FileAlreadyExists" };
      return { ETag, headers: { date } };
    },
  }, options);
  assert.deepEqual(await store.put(key, body), meta);
  await assert.rejects(store.put(key, body), { status: 409 });
  for (version of [undefined, [], { Status: "Enabled" }, { Status: "Suspended" }]) {
    await assert.rejects(store.put(key, body), { status: 501 });
  }
  assert.equal(writes, 2);
});

test("COS uses the same create-only protection for an empty folder marker", async () => {
  const store = createCosObjects({
    async getBucketVersioning() { return { VersioningConfiguration: {} }; },
    async putObject(params) {
      assert.equal(params.Key, "manager/相册/");
      assert.equal(params.ContentLength, 0);
      assert.equal(params.Headers["x-cos-forbid-overwrite"], "true");
      return { ETag, headers: { date } };
    },
  }, options);
  assert.deepEqual(await store.put("相册/", Buffer.alloc(0)), { ...meta, key: "相册/", size: 0 });
});

test("COS never issues an unconditional delete even with a matching ETag", async () => {
  const store = createCosObjects({
    async headObject() { return header(3); },
    async deleteObject() { assert.fail("unsafe DELETE"); },
  }, options);
  await assert.rejects(store.remove(key, "stale"), { status: 409 });
  await assert.rejects(store.remove(key, meta.etag), { status: 501 });
});
