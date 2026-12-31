const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createAttachmentProvider, inspectUpload } = require("../src/attachments");
const { migrateAttachments } = require("../scripts/migrate-attachments");

const member = "524be593-1e0a-4c00-9fff-22ea31ce792a";
const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT9sAAAAASUVORK5CYII=", "base64");

async function fixture(t) {
  const data = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-migrate-"));
  t.after(() => fs.rm(data, { recursive: true, force: true }));
  const env = { BLOG_DATA_DIR: data, BLOG_ATTACHMENT_STORAGE: "local" };
  const store = createAttachmentProvider(env).forOwner;
  const upload = async owner => store(owner).save(await inspectUpload("相册.png", bytes), bytes);
  const adminFile = await upload("admin");
  const memberFile = await upload(member);
  const base = path.join(data, "attachments");
  const memberPath = path.join(base, member, memberFile.key);
  const cloud = new Map();
  const modes = [];
  function createProvider(options) {
    const mode = options.BLOG_ATTACHMENT_STORAGE;
    modes.push(mode);
    if (mode === "local") return createAttachmentProvider(options);
    assert.equal(mode, "cos");
    return { mode, forOwner: owner => ({
      read: async key => cloud.get(`${owner}/${key}`) || null,
      async importFile(attachment, body) {
        const id = `${owner}/${attachment.key}`;
        assert.equal(cloud.has(id), false, "never overwrite an existing object");
        cloud.set(id, { attachment: { ...attachment }, body: Buffer.from(body) });
      },
    }) };
  }
  return { base, memberPath, adminFile, memberFile, store, cloud, modes, env, createProvider };
}

test("migration defaults to local preflight and rejects ambiguous options before opening COS", async t => {
  const options = await fixture(t);
  options.env.BLOG_ATTACHMENT_STORAGE = "cos";
  await fs.writeFile(path.join(options.base, ".DS_Store"), "ignore me");
  await fs.mkdir(path.join(options.base, ".upload-partial"));
  await assert.rejects(migrateAttachments(["--apply", "--all"], options), /--apply/);
  assert.deepEqual(await migrateAttachments([], options), { checked: 2, bytes: bytes.length * 2, uploaded: 0, skipped: 0 });
  assert.deepEqual(options.modes, ["local"]);
  assert.equal(options.cloud.size, 0);
});

test("migration preserves each author's media keys and metadata, keeps local originals and resumes safely", async t => {
  const options = await fixture(t);
  const { store, adminFile, memberFile, cloud } = options;
  assert.equal((await migrateAttachments(["--apply"], options)).uploaded, 2);
  for (const [owner, attachment] of [["admin", adminFile], [member, memberFile]]) {
    const source = { attachment, body: bytes };
    assert.deepEqual(cloud.get(`${owner}/${attachment.key}`), source);
    assert.deepEqual(await store(owner).read(attachment.key), source);
  }
  assert.equal((await migrateAttachments(["--apply"], options)).skipped, 2);
  const copy = cloud.get(`admin/${adminFile.key}`);
  copy.attachment.name = "其他.png";
  await assert.rejects(migrateAttachments(["--apply"], options), /不同/);
  copy.attachment.name = adminFile.name;
  copy.body[0] ^= 1;
  await assert.rejects(migrateAttachments(["--apply"], options), /不同/);
});

test("migration detects corrupt remote readback", async t => {
  const options = await fixture(t);
  const { cloud } = options;
  cloud.set = (key, value) => Map.prototype.set.call(cloud, key, { ...value, body: Buffer.alloc(bytes.length) });
  await assert.rejects(migrateAttachments(["--apply"], options), /读回校验失败/);
  assert.equal(cloud.size, 1);
});

test("migration omits paths, account IDs and SDK request details from reported errors", async t => {
  const options = await fixture(t);
  options.cloud.get = () => { throw new Error(`SecretKey and account ${member} at ${options.memberPath}`); };
  await assert.rejects(migrateAttachments(["--apply"], options), error => {
    assert.doesNotMatch(error.message, /SecretKey|相册|524be593|blog-test-migrate/);
    assert.match(error.message, /COS/);
    return true;
  });
  await fs.unlink(path.join(options.memberPath, "content"));
  await assert.rejects(migrateAttachments([], options), { message: "请检查本地附件目录和文件完整性。" });
});

test("migration refuses missing, truncated and disguised files before the first cloud call", async t => {
  const options = await fixture(t);
  const file = path.join(options.memberPath, "content");
  await fs.writeFile(file, Buffer.alloc(bytes.length));
  await assert.rejects(migrateAttachments(["--apply"], options), /格式/);
  await fs.writeFile(file, bytes.subarray(0, 10));
  await assert.rejects(migrateAttachments(["--apply"], options));
  await fs.unlink(file);
  await assert.rejects(migrateAttachments(["--apply"], options));
  await fs.writeFile(file, bytes);
  await fs.unlink(path.join(options.memberPath, "metadata.json"));
  await assert.rejects(migrateAttachments(["--apply"], options));
  assert.ok(options.modes.every(mode => mode === "local"));
});

test("migration never follows a symlink to attachment contents", async t => {
  const options = await fixture(t);
  const file = path.join(options.memberPath, "content");
  await fs.unlink(file);
  try {
    await fs.symlink(path.join(options.base, options.adminFile.key, "content"), file, "file");
  } catch (error) {
    if (error.code === "EPERM") return t.skip("Symlink creation unavailable");
    throw error;
  }
  await assert.rejects(migrateAttachments(["--apply"], options), /符号链接/);
  assert.deepEqual(options.modes, ["local"]);
});
