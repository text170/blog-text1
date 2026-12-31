const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createAccounts, normalizeUsername } = require("../src/accounts");

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-accounts-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const env = { BLOG_DATA_DIR: dir };
  return { dir, root: path.join(dir, "accounts"), env, accounts: createAccounts(env) };
}

test("usernames are canonical and limited to the allowed characters and length", () => {
  assert.equal(normalizeUsername(" ＡｂＣ_作者-０ "), "abc_作者-0");
  assert.equal(normalizeUsername("ＡdMiN"), "admin");
  assert.equal(normalizeUsername("甲乙丙"), "甲乙丙");
  assert.equal(normalizeUsername("𠀀".repeat(24)), "𠀀".repeat(24));
  for (const input of [null, undefined, 123, {}, ["abc"], "", "ab", "汉".repeat(25),
    "../abc", "a\\b", "a／b", "a.b", "a b", "ab\0c", "😸abc", "étude"]) {
    assert.equal(normalizeUsername(input), null);
  }
});

test("invalid credentials and reserved admin variants cannot create or authenticate accounts", async (t) => {
  const { accounts, dir } = await fixture(t);
  const password = "valid-password";
  for (const name of ["AdMin", " ＡＤＭＩＮ ", "ab", "../invalid", { username: "abc" }]) {
    await assert.rejects(accounts.register(name, password), { status: 400 });
    assert.equal(await accounts.authenticate(name, password), null);
  }
  for (const value of [null, 12345, {}, " ".repeat(12), "x".repeat(11), "😀".repeat(11),
    "x".repeat(129), "long enough\ud800"]) {
    await assert.rejects(accounts.register("abc", value), { status: 400 });
    assert.equal(await accounts.authenticate("abc", value), null);
  }
  assert.equal(await accounts.authenticate("unknown", password), null);
  assert.deepEqual(await fs.readdir(dir), []);
});

test("accounts persist with private, independently salted records and expose only the user identity", async (t) => {
  const { accounts, env, root } = await fixture(t);
  const password = " p@ssword-123 ";
  const first = await accounts.register("Ａuthor_作者", password);
  const second = await accounts.register("another", password);
  assert.match(first.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.deepEqual(first, { id: first.id, username: "author_作者", role: "user" });
  assert.notEqual(first.id, second.id);
  const restarted = createAccounts(env);
  assert.deepEqual(await restarted.authenticate("AUTHOR_作者", password), first);
  assert.equal(await restarted.authenticate("author_作者", "different-password"), null);
  assert.equal(await restarted.authenticate("author_作者", password.trim()), null);
  const names = await fs.readdir(root);
  assert.equal(names.length, 2);
  const records = [];
  for (const name of names) {
    assert.match(name, /^[a-f0-9]{64}\.json$/);
    const file = path.join(root, name);
    if (process.platform !== "win32") {
      assert.equal((await fs.stat(root)).mode & 0o077, 0);
      assert.equal((await fs.stat(file)).mode & 0o077, 0);
    }
    const raw = await fs.readFile(file, "utf8");
    assert.ok(!raw.includes(password.trim()));
    records.push(JSON.parse(raw));
  }
  assert.notEqual(records[0].salt, records[1].salt);
  assert.notEqual(records[0].hash, records[1].hash);
});

test("racing equivalent registrations across instances publish exactly one account", async (t) => {
  const { env, root } = await fixture(t);
  const passwords = ["甲".repeat(12), "😀".repeat(128), "third-password"];
  const results = await Promise.allSettled(["Reader", "ｒＥＡＤｅｒ", "READER"].map((name, i) =>
    createAccounts(env).register(name, passwords[i])));
  const winner = results.findIndex(({ status }) => status === "fulfilled");
  assert.ok(winner >= 0);
  const restarted = createAccounts(env);
  await assert.rejects(restarted.register("READER", "replacement-password"), { status: 409 });
  assert.deepEqual(await restarted.authenticate("reader", passwords[winner]), results[winner].value);
  for (const [index, result] of results.entries()) {
    if (index === winner) continue;
    assert.equal(result.status, "rejected");
    assert.equal(result.reason.status, 409);
    assert.equal(await restarted.authenticate("reader", passwords[index]), null);
  }
  assert.equal((await fs.readdir(root)).length, 1);
});

test("a record cannot grant admin rights, supply an unsafe identity or authenticate a different username", async (t) => {
  const { accounts, root } = await fixture(t);
  const password = "test-password";
  const user = await accounts.register("example", password);
  const file = path.join(root, (await fs.readdir(root))[0]);
  const row = JSON.parse(await fs.readFile(file, "utf8"));
  await fs.writeFile(file, JSON.stringify({ ...row, role: "admin" }));
  assert.deepEqual(await accounts.authenticate("example", password), user);
  for (const value of [{ ...row, id: "../admin" }, { ...row, username: "admin" }, { ...row, hash: "" }]) {
    await fs.writeFile(file, JSON.stringify(value));
    assert.equal(await accounts.authenticate("example", password), null);
  }
  await fs.writeFile(file, "{");
  assert.equal(await accounts.authenticate("example", password), null);
});

test("a linked accounts directory cannot redirect registration or sign-in", async (t) => {
  const { dir, root, accounts } = await fixture(t);
  const outside = path.join(dir, "outside");
  await fs.mkdir(outside);
  await fs.symlink(outside, root, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(accounts.register("writer", "test-password"), /账号/);
  await assert.rejects(accounts.authenticate("writer", "test-password"), /账号/);
  assert.deepEqual(await fs.readdir(outside), []);
});

test("a symlink to an otherwise valid account record cannot be used for sign-in", async (t) => {
  const { dir, root, accounts } = await fixture(t);
  const password = "test-password";
  await accounts.register("writer", password);
  const file = path.join(root, (await fs.readdir(root))[0]);
  const outside = path.join(dir, "outside");
  await fs.rename(file, outside);
  try {
    await fs.symlink(outside, file, "file");
  } catch (error) {
    if (process.platform === "win32" && error.code === "EPERM") return t.skip("File symlinks unavailable");
    throw error;
  }
  assert.equal(await accounts.authenticate("writer", password), null);
});
