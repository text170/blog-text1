"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createObjectProvider } = require("../src/objects/provider");

const config = {
  OBJECT_COS_BUCKET: "manager-1250000000", OBJECT_COS_REGION: "ap-guangzhou",
  OBJECT_COS_SECRET_ID: "test-id", OBJECT_COS_SECRET_KEY: "test-key",
};
const updatedAt = "2025-10-12T00:00:00.000Z";
const ETag = '"abcdef"';

test("object storage defaults to the existing administrator directory and never migrates files on switch", async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "object-provider-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const env = { ...config, BLOG_DATA_DIR: dir };
  let requests = 0;
  const provider = createObjectProvider(env, {
    async getBucket(params) {
      requests++;
      assert.equal(params.Bucket, config.OBJECT_COS_BUCKET);
      assert.equal(params.Region, config.OBJECT_COS_REGION);
      assert.equal(params.Prefix, "manager/");
      return { Contents: [] };
    },
  });
  const local = provider.open();
  const file = await local.put("local.txt", Buffer.from("first"));
  assert.equal(requests, 0);
  assert.deepEqual(await fs.readdir(dir), ["cos-mock"]);
  assert.equal(provider.cosConfigured, true);
  assert.deepEqual(await provider.open("cos").list(), []);
  assert.equal(requests, 1);
  assert.deepEqual(await provider.open("local").list(), [file]);
  assert.deepEqual(await createObjectProvider({ BLOG_DATA_DIR: dir }).open().list(), [file]);
  assert.throws(() => provider.open("other"), { status: 400 });
});

test("invalid or incomplete COS settings do not disable local storage or fall back to it on a COS request", () => {
  const inherited = { COS_SECRET_ID: "pair-id", COS_SECRET_KEY: "pair-key" };
  for (const invalid of [
    {}, { ...inherited, COS_BUCKET: config.OBJECT_COS_BUCKET, COS_REGION: config.OBJECT_COS_REGION },
    { ...config, OBJECT_COS_BUCKET: "" }, { ...config, OBJECT_COS_REGION: "a.invalid" },
    { ...config, OBJECT_COS_BUCKET: "../private" }, { ...config, ...inherited, OBJECT_COS_SECRET_KEY: "" },
    { ...config, ...inherited, OBJECT_COS_SECRET_ID: "" },
    ...["/", "/home", "bad//dir", "../bad", "a/./b", "abc\\x", "a/%2f"].map(OBJECT_COS_PREFIX => ({ ...config, OBJECT_COS_PREFIX })),
  ]) {
    const provider = createObjectProvider(invalid);
    assert.equal(provider.cosConfigured, false);
    assert.throws(() => provider.open("cos"), { status: 409 });
    assert.ok(provider.open("local"));
  }
  const fallback = { ...config, ...inherited, OBJECT_COS_SECRET_KEY: "", OBJECT_COS_SECRET_ID: "" };
  assert.equal(createObjectProvider(fallback).cosConfigured, true);
});

test("overlapping article and attachment prefixes cannot be opened on a shared COS bucket", () => {
  for (const shared of [
    { COS_BUCKET: config.OBJECT_COS_BUCKET, COS_PREFIX: "personal/blog" },
    { ATTACHMENT_COS_BUCKET: config.OBJECT_COS_BUCKET, ATTACHMENT_COS_PREFIX: "personal/blog" },
    { COS_BUCKET: config.OBJECT_COS_BUCKET, ATTACHMENT_COS_PREFIX: "personal/blog" },
  ]) {
    for (const prefix of ["personal/", "personal/blog", "personal/blog/user/"]) {
      const provider = createObjectProvider({ ...config, ...shared, OBJECT_COS_PREFIX: prefix });
      assert.equal(provider.cosConfigured, false);
      assert.throws(() => provider.open("cos"), { status: 409 });
    }
    assert.equal(createObjectProvider({ ...config, ...shared, OBJECT_COS_PREFIX: "personal/blog-media" }).cosConfigured, true);
  }
});

test("COS lists implicit folders, scopes uploads to its prefix, and scrubs SDK errors", async () => {
  let uploaded;
  const client = {
    async getBucket({ Prefix }) {
      const row = { LastModified: updatedAt, Size: 1, ETag };
      return { Contents: [
        { ...row, Key: Prefix + "相册/", Size: 0 },
        { ...row, Key: Prefix + "相册/周末/一.png" },
        { ...row, Key: Prefix + "相册/周末/二.png" },
        { ...row, Key: "blog/articles/secret" },
      ] };
    },
    async getBucketVersioning() { return { VersioningConfiguration: {} }; },
    async putObject(params) {
      uploaded = params;
      return { ETag, headers: { date: updatedAt } };
    },
    async headObject() { throw new Error("test-key in signed URL"); },
  };
  const cloud = createObjectProvider({ ...config, OBJECT_COS_PREFIX: "standalone" }, client).open("cos");
  const items = await cloud.list();
  assert.equal(items.length, 4);
  assert.equal(items.find(row => row.key === "相册/").etag, "abcdef");
  assert.deepEqual(items.find(row => row.key === "相册/周末/"), {
    key: "相册/周末/", size: 0, updatedAt, etag: "", implicit: true,
  });
  await cloud.put("相册/周末/三.png", Buffer.from("x"));
  assert.equal(uploaded.Key, "standalone/相册/周末/三.png");
  assert.equal(uploaded.Headers["x-cos-forbid-overwrite"], "true");
  await assert.rejects(cloud.put("../out", Buffer.from("x")), { status: 400 });
  await assert.rejects(cloud.get("secret"), error => error.status === 502 && !String(error).includes("test-key"));
  client.headObject = async () => { throw { code: "404", statusCode: 404, error: { Code: "NoSuchBucket" } }; };
  await assert.rejects(cloud.get("missing"), { status: 502 });
  client.headObject = async () => ({ ETag, headers: { "content-length": "1", "last-modified": updatedAt } });
  await assert.rejects(cloud.remove("secret", "abcdef"), { status: 501 });
});
