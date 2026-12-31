const { test } = require("node:test");
const assert = require("node:assert/strict");
const COS = require("cos-nodejs-sdk-v5");
const { createStorage } = require("../src/storage");

test("COS adapter lists pages, writes JSON and distinguishes a missing object from access failures", async (t) => {
  const idA = "7dcaa899-c200-4c9a-82d0-a7533edaf54e";
  const idB = "1a7c6311-b506-4f2f-90ca-72c6031ad801";
  const absent = "e6d0aa6f-4024-467c-a444-f4f623fe147f";
  const denied = "f95246d1-4570-4178-b936-14e0bb955c7e";
  const prefix = "demo/articles/";
  const key = (id) => `${prefix}${id}.json`;
  const entries = new Map([[key(idA), { id: idA }], [key(idB), { id: idB }]]);
  const list = t.mock.method(COS.prototype, "getBucket", function (params, cb) {
    assert.equal(params.Prefix, prefix);
    assert.equal(params.Bucket, "test-1250000000");
    assert.equal(params.Region, "ap-guangzhou");
    if (!params.Marker) {
      cb(null, { Contents: [{ Key: key(idA) }], IsTruncated: "true", NextMarker: key(idA) });
    } else {
      assert.equal(params.Marker, key(idA));
      cb(null, { Contents: [{ Key: key(idB) }, { Key: `${prefix}invalid.json` }], IsTruncated: "false" });
    }
  });
  t.mock.method(COS.prototype, "getObject", function ({ Key }, cb) {
    if (Key === key(denied)) return cb({ code: "AccessDenied" });
    if (!entries.has(Key)) return cb({ code: "NoSuchKey" });
    cb(null, { Body: Buffer.from(JSON.stringify(entries.get(Key))) });
  });
  t.mock.method(COS.prototype, "putObject", function ({ Key, Body, ContentType }, cb) {
    assert.equal(ContentType, "application/json; charset=utf-8");
    entries.set(Key, JSON.parse(Body));
    cb(null, {});
  });
  const store = await createStorage({
    BLOG_STORAGE: "cos", COS_SECRET_ID: "mock-id", COS_SECRET_KEY: "mock-key",
    COS_BUCKET: "test-1250000000", COS_REGION: "ap-guangzhou", COS_PREFIX: "demo/articles",
  });
  assert.deepEqual(await store.list(), [{ id: idA }, { id: idB }]);
  assert.equal(list.mock.callCount(), 2);
  assert.equal(await store.get(absent), null);
  await assert.rejects(store.get(denied), { code: "AccessDenied" });
  await assert.rejects(store.get("invalid-id"), TypeError);
  await store.save({ id: idA, title: "云端文章" });
  assert.deepEqual(await store.get(idA), { id: idA, title: "云端文章" });
});
