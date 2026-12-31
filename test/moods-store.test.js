"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { createMoodStore, moods, serializeMood } = require("../src/moods");

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-moods-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const dir = path.join(temp, "data");
  const root = path.join(dir, "moods");
  const env = { BLOG_DATA_DIR: dir, BLOG_STORAGE: "cos" };
  return { dir, root, env, store: createMoodStore(env) };
}

const note = { mood: "平静", body: "\n# 雨后 🌧️\r\n\r\n---\n\n- **苔藓**  \n  " };

test("private moods persist in local Markdown without modifying the body or requiring COS", async t => {
  const { dir, root, env, store } = await fixture(t);
  assert.deepEqual(moods, ["开心", "平静", "期待", "感动", "疲惫", "焦虑", "难过", "生气"]);
  assert.deepEqual(await store.list("admin"), []);
  assert.equal(await store.get("admin", randomUUID()), null);
  await assert.rejects(fs.stat(dir), { code: "ENOENT" });

  const entry = await store.save("admin", { ...note, id: "../", createdAt: "old", updatedAt: "old" });
  const { id, createdAt } = entry;
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(new Date(createdAt).toISOString(), createdAt);
  assert.deepEqual(entry, { id, ...note, createdAt, updatedAt: createdAt });
  const folder = path.join(root, "admin");
  assert.deepEqual(await fs.readdir(folder), [id + ".md"]);
  const file = path.join(folder, id + ".md");
  const markdown = await fs.readFile(file, "utf8");
  assert.equal(serializeMood(entry), markdown);
  assert.equal(markdown,
    `---\nmood: 平静\ncreatedAt: ${createdAt}\nupdatedAt: ${createdAt}\n---\n${note.body}`);
  if (process.platform !== "win32") {
    assert.equal((await fs.stat(folder)).mode & 0o077, 0);
    assert.equal((await fs.stat(file)).mode & 0o077, 0);
  }
  assert.deepEqual(await createMoodStore(env).get("admin", id), entry);
  const empty = await store.save("admin", { mood: "期待", body: "" });
  const edited = await store.save("admin", { mood: "开心", body: "😊".repeat(2500) }, id, createdAt);
  assert.equal(edited.createdAt, createdAt);
  assert.ok(edited.updatedAt > createdAt);
  assert.equal(serializeMood(edited), await fs.readFile(file, "utf8"));
  assert.deepEqual(await createMoodStore(env).list("admin"), [empty, edited]);
  await store.remove("admin", id, edited.updatedAt);
  assert.equal(await store.get("admin", id), null);
  assert.deepEqual(await fs.readdir(folder), [empty.id + ".md"]);
  await assert.rejects(store.remove("admin", id, edited.updatedAt), { status: 404 });
});

test("only the owner's directory and matching UUID entry are accessible", async t => {
  const { root, store } = await fixture(t);
  const user = randomUUID();
  const row = await store.save(user, note);
  assert.deepEqual(await fs.readdir(path.join(root, user)), [row.id + ".md"]);
  for (const other of ["admin", randomUUID()]) {
    assert.deepEqual(await store.list(other), []);
    assert.equal(await store.get(other, row.id), null);
    await assert.rejects(store.save(other, note, row.id, row.updatedAt), { status: 404 });
    await assert.rejects(store.remove(other, row.id, row.updatedAt), { status: 404 });
  }
  assert.deepEqual(await store.list(user), [row]);
});

test("invalid owners, filenames, mood values, ill-formed and oversized text are rejected", async t => {
  const { dir, store } = await fixture(t);
  for (const value of ["", ".", "..", "../admin", "a\\b", "ADMIN", "A".repeat(8) + randomUUID().slice(8), null, [randomUUID()]]) {
    await assert.rejects(store.save(value, note), { status: 400 });
    await assert.rejects(store.list(value), { status: 400 });
    await assert.rejects(store.get("admin", value), { status: 400 });
    await assert.rejects(store.save("admin", note, value, new Date().toISOString()), { status: 400 });
    await assert.rejects(store.remove("admin", value, new Date().toISOString()), { status: 400 });
  }
  for (const input of [null, {}, { mood: "开心" }, { mood: "平静\n---", body: "" }, { ...note, mood: "happy" },
    { ...note, body: false }, { ...note, body: "\ud800" }, { ...note, body: "😊".repeat(2500) + "x" }]) {
    await assert.rejects(store.save("admin", input), { status: 400 });
  }
  await assert.rejects(fs.stat(dir), { code: "ENOENT" });
});

test("only one writer can consume a version, including across store instances", async t => {
  const { store, env } = await fixture(t);
  const { id, updatedAt } = await store.save("admin", note);
  for (const version of [undefined, null, true, "2026-02-30T00:00:00.000Z", "yesterday"]) {
    await assert.rejects(store.save("admin", note, id, version), { status: 400 });
    await assert.rejects(store.remove("admin", id, version), { status: 400 });
  }
  const results = await Promise.allSettled([store, createMoodStore(env)].map((writer, i) =>
    writer.save("admin", { ...note, body: String(i) }, id, updatedAt)));
  const winner = results.find(result => result.status === "fulfilled");
  assert.ok(winner);
  assert.equal(results.find(result => result.status === "rejected").reason.status, 409);
  await assert.rejects(store.remove("admin", id, updatedAt), { status: 409 });
  await assert.rejects(store.save("admin", note, id, updatedAt), { status: 409 });
  assert.deepEqual(await store.get("admin", id), winner.value);
  const [edit, removal] = await Promise.allSettled([
    store.save("admin", note, id, winner.value.updatedAt),
    createMoodStore(env).remove("admin", id, winner.value.updatedAt),
  ]);
  assert.equal(edit.status, "fulfilled");
  assert.equal(removal.reason.status, 409);
  assert.deepEqual(await store.get("admin", id), edit.value);
});

test("linked directories are rejected without creating or exposing any entries", async t => {
  const { dir, root, store } = await fixture(t);
  const outside = path.join(path.dirname(dir), "outside");
  await fs.mkdir(outside);
  for (const target of [dir, root, path.join(root, "admin")]) {
    await fs.symlink(outside, target, process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(store.list("admin"));
    await assert.rejects(store.get("admin", randomUUID()));
    await assert.rejects(store.save("admin", note));
    assert.deepEqual(await fs.readdir(outside), []);
    await fs.unlink(target);
    await fs.mkdir(target);
  }
});

test("linked files and malformed entries cannot be read, overwritten or removed", async t => {
  const { dir, root, store } = await fixture(t);
  const { id, updatedAt } = await store.save("admin", note);
  const file = path.join(root, "admin", id + ".md");
  const outside = path.join(dir, "private.md");
  await fs.rename(file, outside);
  const text = await fs.readFile(outside, "utf8");
  async function inaccessible() {
    assert.deepEqual(await store.list("admin"), []);
    assert.equal(await store.get("admin", id), null);
    await assert.rejects(store.save("admin", note, id, updatedAt), { status: 404 });
    await assert.rejects(store.remove("admin", id, updatedAt), { status: 404 });
    assert.equal(await fs.readFile(outside, "utf8"), text);
  }
  await fs.link(outside, file);
  await inaccessible();
  await fs.unlink(file);
  for (const bad of ["---\n", text.replace("平静", "未知"), text.replace(updatedAt, "2026-02-30T00:00:00.000Z"),
    text + "a".repeat(5000), Buffer.concat([Buffer.from(text), Buffer.from([0xff])])]) {
    await fs.writeFile(file, bad);
    await inaccessible();
    assert.deepEqual(await fs.readFile(file), Buffer.from(bad));
  }
  await fs.unlink(file);
  try {
    await fs.symlink(outside, file, "file");
  } catch (error) {
    if (process.platform === "win32" && error.code === "EPERM") return;
    throw error;
  }
  await inaccessible();
  assert.ok((await fs.lstat(file)).isSymbolicLink());
});
