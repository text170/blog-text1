"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../src/server");

const secret = () => randomBytes(24).toString("hex");
const cookieOf = response => response.headers.get("set-cookie").split(";", 1)[0];

async function site(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-members-"));
  const env = { BLOG_ADMIN_PASSWORD: secret(), BLOG_DATA_DIR: dir, BLOG_DEMO_CONTENT: "false" };
  const owner = { username: "admin", password: env.BLOG_ADMIN_PASSWORD };
  const reader = { username: "reader", password: secret() };
  let server;
  const stop = () => new Promise(resolve => server.close(resolve));
  t.after(async () => {
    if (server?.listening) await stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  async function restart() {
    if (server) await stop();
    server = (await createApp(env)).listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  await restart();
  async function request(route, status, cookie, body, marker = true) {
    const headers = cookie ? { Cookie: cookie } : {};
    if (body) {
      headers["Content-Type"] = "application/json";
      if (marker) headers["X-Blog-Request"] = "1";
    }
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/${route}`, {
      method: body ? "POST" : "GET", headers, body: JSON.stringify(body),
    });
    assert.equal(response.status, status, route);
    assert.equal(response.headers.get("cache-control"), "no-store");
    if (!response.ok) assert.deepEqual(Object.keys(await response.json()), ["error"]);
    return response;
  }
  const login = async account => cookieOf(await request("login", 200, null, account));
  const register = async account => cookieOf(await request("register", 201, null, account));
  const session = async cookie => (await (await request("session", 200, cookie)).json()).user?.username;
  const members = async cookie => (await request("members", 200, cookie)).json();
  return { request, register, login, session, members, owner, reader, restart, dir };
}

test("only the admin can list members or manage ordinary accounts, and no credentials are returned", async t => {
  const { request, register, login, members, owner, reader, dir } = await site(t);
  const admin = await login(owner);
  assert.deepEqual(await members(admin), { members: [] });
  const member = await register(reader);
  const folder = path.join(dir, "accounts");
  const account = path.join(folder, (await fs.readdir(folder))[0]);
  await fs.copyFile(account, path.join(folder, "0".repeat(64) + ".json"));
  await fs.writeFile(path.join(folder, "1".repeat(64) + ".json"), "{");
  await fs.writeFile(path.join(folder, "2".repeat(64) + ".json"), "x".repeat(2049));
  for (const [cookie, status] of [[null, 401], [member, 403]]) {
    await request("members", status, cookie);
    await request("members/reader/status", status, cookie, { disabled: true });
    await request("members/reader/logout", status, cookie, {});
  }
  for (const [op, body] of [["status", { disabled: true }], ["logout", {}]]) {
    await request("members/reader/" + op, 403, admin, body, false);
    await request("members/ＡＤＭＩＮ/" + op, 400, admin, body);
    await request("members/unknown/" + op, 404, admin, body);
  }
  for (const disabled of [undefined, 1, "false", null]) {
    await request("members/reader/status", 400, admin, { disabled });
  }
  assert.deepEqual(await members(admin), { members: [{ username: "reader", disabled: false, sessions: 1 }] });
});

test("disabling a member survives restart, revokes only their logins and leaves credentials intact", async t => {
  const { request, register, login, session, members, owner, reader, restart } = await site(t);
  const admin = await login(owner);
  const first = await register(reader);
  const second = await login(reader);
  const other = await register({ username: "朋友甲", password: secret() });
  const route = "members/ＲＥＡＤＥＲ/status";
  const status = async (cookie, disabled) => (await request(route, 200, cookie, { disabled })).json();
  assert.equal((await members(admin)).members.find(row => row.username === "reader").sessions, 2);
  assert.deepEqual(await status(admin, true), { username: "reader", disabled: true, revoked: 2 });
  assert.equal(await session(first), undefined);
  assert.equal(await session(second), undefined);
  assert.equal(await session(other), "朋友甲");
  assert.equal(await session(admin), "admin");
  assert.equal((await status(admin, true)).revoked, 0);
  await request("login", 401, null, reader);
  await request("register", 409, null, reader);
  await restart();
  await request("login", 401, null, reader);
  const fresh = await login(owner);
  const row = (await members(fresh)).members.find(item => item.username === "reader");
  assert.deepEqual(row, { username: "reader", disabled: true, sessions: 0 });
  assert.deepEqual(await status(fresh, false), { username: "reader", disabled: false, revoked: 0 });
  assert.equal(await session(await login(reader)), "reader");
});

test("a forced logout cancels in-flight member sign-in without disabling future access", async t => {
  const { request, login, register, session, owner, reader } = await site(t);
  const admin = await login(owner);
  const first = await register(reader);
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const original = fs.open;
  const mock = t.mock.method(fs, "open", async (...args) => {
    mock.mock.restore();
    started.resolve();
    await resume.promise;
    return original(...args);
  });
  const pending = request("login", 401, null, reader);
  try {
    await started.promise;
    const response = await request("members/reader/logout", 200, admin, {});
    assert.deepEqual(await response.json(), { revoked: 1 });
  } finally {
    resume.resolve();
  }
  assert.equal((await pending).headers.get("set-cookie"), null);
  assert.equal(await session(first), undefined);
  assert.equal(await session(admin), "admin");
  assert.equal(await session(await login(reader)), "reader");
});

test("expired sessions do not count as active member logins", async t => {
  const { register, login, members, owner, reader } = await site(t);
  const now = Date.now();
  await register(reader);
  t.mock.method(Date, "now", () => now + 9 * 60 * 60 * 1000);
  const admin = await login(owner);
  assert.deepEqual(await members(admin), { members: [{ username: "reader", disabled: false, sessions: 0 }] });
});
