"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes, randomUUID } = require("node:crypto");
const { gzipSync, gunzipSync } = require("node:zlib");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { zipSync } = require("fflate");
const { createAttachmentProvider, createAttachmentStore, inspectUpload, maxFileSize } = require("../src/attachments");
const { CosAttachmentError } = require("../src/cos-attachments");
const { validPacking } = require("../src/attachment-packing");
const { createStorage } = require("../src/storage");
const { stagePages } = require("../scripts/stage-pages");
const { migrateAttachments } = require("../scripts/migrate-attachments");

const pdf = Buffer.from("%PDF-1.4\n" + "附件无损压缩\n".repeat(4096) + "%%EOF\n");
const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7", "base64");
const comment = Buffer.concat([Buffer.from([255]), Buffer.alloc(255, 65)]);
const longGif = Buffer.concat([gif.subarray(0, -1), Buffer.from([33, 254]), ...Array(16).fill(comment), Buffer.from([0, 59])]);
const zip = Buffer.from(zipSync({ "notes.pdf": pdf }, { level: 0 }));

async function local(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-attachment-packing-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const env = { BLOG_DATA_DIR: dir, BLOG_DEMO_CONTENT: "false" };
  return { dir, env, store: createAttachmentStore(env) };
}

function offlineCos() {
  const objects = new Map();
  const client = {
    async putObject(params) { objects.set(params.Key, params); },
    async getBucketVersioning() { return { VersioningConfiguration: {} }; },
    async getBucket() { return { Contents: [...objects.keys()].map(Key => ({ Key })) }; },
    async headObject({ Key }) {
      const row = objects.get(Key);
      if (!row) throw { code: "NoSuchKey" };
      return { headers: {
        ...row.Headers, "content-length": String(row.ContentLength), "content-type": row.ContentType,
        "content-encoding": row.ContentEncoding,
      } };
    },
    async getObject(params) {
      const { headers } = await this.headObject(params);
      const { Body } = objects.get(params.Key);
      headers["content-range"] = "bytes 0-" + (Body.length - 1) + "/" + Body.length;
      return { headers, Body };
    },
  };
  const provider = createAttachmentProvider({
    BLOG_ATTACHMENT_STORAGE: "cos", COS_BUCKET: "offline-1250000000", COS_REGION: "ap-guangzhou",
    COS_SECRET_ID: "test-id", COS_SECRET_KEY: "test-key",
  }, client);
  return { provider, objects, store: provider.forOwner() };
}

test("local and COS storage preserve the original bytes, metadata and names of packed PDF, GIF and ZIP files", async t => {
  const disk = await local(t);
  const cloud = offlineCos();
  for (const [name, body] of [["图册.pdf", pdf], ["动画.gif", longGif], ["图册.zip", zip]]) {
    const info = await inspectUpload(name, body);
    assert.ok(info);
    for (const store of [disk.store, cloud.store]) {
      const attachment = await store.save(info, body);
      assert.deepEqual(Object.keys(attachment).sort(), ["createdAt", "key", "name", "size", "type"]);
      assert.equal(attachment.name, name);
      assert.equal(attachment.size, body.length);
      assert.deepEqual(await store.get(attachment.key), attachment);
      assert.deepEqual((await store.list()).find(row => row.key === attachment.key), attachment);
      const result = await store.read(attachment.key);
      assert.deepEqual(result.attachment, attachment);
      assert.deepEqual(result.body, body);
      assert.ok(result.gzip.length <= 0.95 * body.length);
      assert.deepEqual(gunzipSync(result.gzip), body);
      if (store === disk.store) {
        const file = path.join(disk.dir, "attachments", attachment.key, "content");
        assert.deepEqual(await fs.readFile(file), result.gzip);
      } else {
        const row = cloud.objects.get("blog/attachments/admin/" + attachment.key);
        assert.equal(row.ContentEncoding, "gzip");
        assert.equal(row.ContentLength, result.gzip.length);
        assert.deepEqual(row.Body, result.gzip);
      }
    }
  }
});

test("tiny, incompressible and already optimized files retain the original unencoded format", async t => {
  const disk = await local(t);
  const cloud = offlineCos();
  const noisyPdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), randomBytes(8192)]);
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a0000000d49484452", "hex"), Buffer.alloc(4096)]);
  for (const [name, bytes] of [["tiny.gif", gif], ["scan.pdf", noisyPdf], ["photo.png", png]]) {
    const info = await inspectUpload(name, bytes);
    assert.ok(info);
    for (const store of [disk.store, cloud.store]) {
      const attachment = await store.save(info, bytes);
      assert.deepEqual(await store.read(attachment.key), { attachment, body: bytes });
    }
  }
  for (const item of cloud.objects.values()) {
    assert.equal(item.ContentEncoding, undefined);
    assert.equal(item.Headers["x-cos-meta-blog-size"], undefined);
  }
  assert.ok(validPacking({ type: "application/pdf", size: 1000 }, "gzip", 950));
  assert.ok(!validPacking({ type: "application/pdf", size: 1000 }, "gzip", 951));
});

test("compressed attachments keep their key and uncompressed contents for migration and Pages staging", async t => {
  const { env, dir, store } = await local(t);
  const cloud = offlineCos();
  const file = await store.save(await inspectUpload("文档.pdf", pdf), pdf);
  const createProvider = settings => settings.BLOG_ATTACHMENT_STORAGE === "cos" ? cloud.provider : createAttachmentProvider(settings);
  const stats = await migrateAttachments(["--apply"], { env, createProvider });
  assert.equal(stats.bytes, pdf.length);
  assert.equal(stats.uploaded, 1);
  assert.deepEqual((await cloud.store.read(file.key)).body, pdf);
  assert.equal((await migrateAttachments(["--apply"], { env, createProvider })).skipped, 1);
  const id = randomUUID();
  const time = new Date().toISOString();
  await (await createStorage(env)).save({
    id, status: "published", title: "导出", body: "[文档](/media/" + file.key + ")", summary: "",
    createdAt: time, publishedAt: time, updatedAt: time,
  });
  const contentDir = path.join(dir, "pages");
  await stagePages(id, { env, contentDir });
  assert.deepEqual(await fs.readFile(path.join(contentDir, "media", file.key)), pdf);
});

test("packed attachments reject forged sizes, concatenated gzip expansion and corrupt data", async t => {
  const { dir, store } = await local(t);
  const cloud = offlineCos();
  const info = await inspectUpload("文档.pdf", pdf);
  const file = await store.save(info, pdf);
  const folder = path.join(dir, "attachments", file.key);
  const metadata = path.join(folder, "metadata.json");
  const row = JSON.parse(await fs.readFile(metadata, "utf8"));
  await fs.writeFile(metadata, JSON.stringify({ ...row, size: maxFileSize + 1 }));
  await assert.rejects(store.read(file.key), /metadata/);
  const compressed = gzipSync(pdf);
  const doubled = Buffer.concat([compressed, compressed]);
  await fs.writeFile(metadata, JSON.stringify({ ...row, storedSize: doubled.length }));
  await fs.writeFile(path.join(folder, "content"), doubled);
  await assert.rejects(store.read(file.key), { code: "ERR_BUFFER_TOO_LARGE" });
  const remote = await cloud.store.save(info, pdf);
  const item = cloud.objects.get("blog/attachments/admin/" + remote.key);
  item.Headers["x-cos-meta-blog-size"] = String(maxFileSize + 1);
  await assert.rejects(cloud.store.get(remote.key), CosAttachmentError);
  item.Headers["x-cos-meta-blog-size"] = String(pdf.length);
  item.Body[0] ^= 1;
  await assert.rejects(cloud.store.read(remote.key), CosAttachmentError);
});
