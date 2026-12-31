const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createLocalObjects } = require("../src/objects/local");

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-objects-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const env = { BLOG_DATA_DIR: dir };
  return { dir, root: path.join(dir, "cos-mock"), env, store: createLocalObjects(env) };
}

test("local objects are created lazily and preserve binary data and folder markers across restarts", async (t) => {
  const { root, store, env } = await fixture(t);
  const key = "相册/照片 #1.png";
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.get(key), null);
  await assert.rejects(fs.stat(root), { code: "ENOENT" });

  const marker = await store.put("相册/", Buffer.alloc(0));
  const body = Buffer.from([0, 255, 1, 10, 13, 0]);
  const item = await store.put(key, body);
  assert.equal(item.key, key);
  assert.equal(item.size, body.length);
  assert.equal(new Date(item.updatedAt).toISOString(), item.updatedAt);
  assert.match(item.etag, /^[^"]+$/);
  const restarted = createLocalObjects(env);
  assert.deepEqual(await restarted.get(marker.key), { ...marker, body: Buffer.alloc(0) });
  assert.deepEqual(await restarted.get(key), { ...item, body });
  assert.deepEqual(new Set(await restarted.list()), new Set([marker, item]));
  assert.equal((await fs.readdir(root)).length, 2);
});

test("concurrent creates do not overwrite and a stale version cannot delete a replacement", async (t) => {
  const { store } = await fixture(t);
  const key = "file.bin";
  const bodies = [Buffer.from("first"), Buffer.from("other")];
  const results = await Promise.allSettled(bodies.map((body) => store.put(key, body)));
  const winner = results.findIndex(({ status }) => status === "fulfilled");
  assert.ok(winner >= 0);
  assert.equal(results[1 - winner].reason.status, 409);
  const initial = results[winner].value;
  assert.deepEqual(await store.get(key), { ...initial, body: bodies[winner] });
  await assert.rejects(store.remove(key, "wrong"), { status: 409 });
  await store.remove(key, initial.etag);
  await assert.rejects(store.remove(key, initial.etag), { status: 404 });
  const next = await store.put(key, bodies[winner]);
  assert.notEqual(initial.etag, next.etag);
  await assert.rejects(store.remove(key, initial.etag), { status: 409 });
  assert.deepEqual(await store.list(), [next]);
});

test("object keys never select filesystem paths or mix with article and attachment data", async (t) => {
  const { dir, root, store } = await fixture(t);
  const article = path.join(dir, "article.json");
  await fs.writeFile(article, "untouched");
  await fs.mkdir(path.join(dir, "attachments"));
  const keys = ["../article.json", "..\\article.json", article, "attachments/", "a/b", "a\\b"];
  for (const key of keys) await store.put(key, Buffer.from(key));
  assert.equal((await fs.readdir(root)).length, keys.length);
  assert.deepEqual(new Set((await store.list()).map((item) => item.key)), new Set(keys));
  assert.equal(await fs.readFile(article, "utf8"), "untouched");
  assert.deepEqual(await fs.readdir(path.join(dir, "attachments")), []);
});

test("a symbolic link replacing an object cannot expose or remove an external file", async (t) => {
  const { dir, root, store } = await fixture(t);
  const row = await store.put("private.pdf", Buffer.from("private"));
  const file = path.join(root, (await fs.readdir(root))[0]);
  const external = path.join(dir, "external");
  await fs.rename(file, external);
  try {
    await fs.symlink(external, file, "file");
  } catch (error) {
    if (process.platform === "win32" && error.code === "EPERM") return t.skip("File symlinks unavailable");
    throw error;
  }
  assert.deepEqual(await store.list(), []);
  assert.equal(await store.get(row.key), null);
  await assert.rejects(store.remove(row.key, row.etag), { status: 404 });
  await assert.rejects(store.put(row.key, Buffer.alloc(0)), { status: 409 });
  assert.ok((await fs.stat(external)).isFile());
});

test("a linked object directory is rejected for reads and writes", async (t) => {
  const { dir, root, store } = await fixture(t);
  const external = path.join(dir, "outside");
  await fs.mkdir(external);
  await fs.symlink(external, root, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(store.list(), /Unsafe/);
  await assert.rejects(store.get("file.bin"), /Unsafe/);
  await assert.rejects(store.put("file.bin", Buffer.alloc(0)), /Unsafe/);
  assert.deepEqual(await fs.readdir(external), []);
});
