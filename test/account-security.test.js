const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../src/server");
const { adminHash, adminVerifier } = require("../src/accounts");

const password = () => randomBytes(24).toString("hex");
const change = "/api/auth/password";
const revoke = "/api/auth/logout-others";
const cookieOf = response => response.headers.get("set-cookie").split(";", 1)[0];

test("admin hash uses a unique salt, rejects malformed configuration and supersedes legacy credentials", async () => {
  const secret = password();
  const old = password();
  const hash = await adminHash(secret);
  assert.ok(!hash.includes(secret));
  assert.notEqual(hash, await adminHash(secret));
  await assert.rejects(adminHash("short"), /12/);
  await assert.rejects(adminVerifier({ BLOG_ADMIN_PASSWORD_HASH: "bad", BLOG_ADMIN_PASSWORD: old }),
    /BLOG_ADMIN_PASSWORD_HASH/);
  const verify = await adminVerifier({ BLOG_ADMIN_PASSWORD_HASH: hash, BLOG_ADMIN_PASSWORD: old });
  assert.ok(await verify(secret));
  assert.ok(!await verify(old));
  assert.ok(await createApp({ NODE_ENV: "production", BLOG_ADMIN_PASSWORD_HASH: hash }, {}));
});

async function site(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-security-"));
  const admin = { username: "admin", password: password() };
  const user = { username: "reader", password: password() };
  const env = { BLOG_ADMIN_PASSWORD: admin.password, BLOG_DATA_DIR: dir, BLOG_STORAGE: "local", BLOG_DEMO_CONTENT: "false" };
  let server;
  const stop = () => new Promise(resolve => server.close(resolve));
  t.after(async () => {
    if (server?.listening) await stop();
    await fs.rm(dir, { recursive: true, force: true });
  });
  async function restart() {
    if (server) await stop();
    server = (await createApp(env, undefined, { secureCookies: true })).listen(0, "127.0.0.1");
    await once(server, "listening");
  }
  await restart();

  async function request(url, status, cookie, body, marker = true) {
    const raw = Buffer.isBuffer(body);
    const headers = cookie ? { Cookie: cookie } : {};
    if (body) {
      headers["Content-Type"] = raw ? "application/octet-stream" : "application/json";
      if (raw) headers["X-Blog-Filename"] = "notes.png";
      if (marker) headers["X-Blog-Request"] = "1";
    }
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
      method: body ? "POST" : "GET", headers, body: raw ? body : JSON.stringify(body),
    });
    assert.ok([].concat(status).includes(response.status), `${url} returned ${response.status}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
    if (!response.ok) {
      const error = await response.json();
      assert.deepEqual(Object.keys(error), ["error"]);
      for (const [name, value] of Object.entries(body || {})) {
        if (/password/i.test(name)) assert.ok(!error.error.includes(value));
      }
    }
    return response;
  }
  const login = async account => cookieOf(await request("/api/auth/login", 200, null, account));
  const first = cookieOf(await request("/api/auth/register", 201, null, user));
  return { request, restart, login, admin, user, first, dir };
}

test("signing out other sessions is scoped to the caller, including the legacy admin login", async t => {
  const { request, login, first, user, admin } = await site(t);
  const second = await login(user);
  const owner = await login(admin);
  const studio = cookieOf(await request("/api/admin/login", 200, null, { password: admin.password }));
  await request(revoke, 401, null, {});
  await request(revoke, 403, first, {}, false);
  assert.deepEqual(await (await request(revoke, 200, first, {})).json(), { revoked: 1 });
  await request("/api/writer/articles", 401, second);
  await request("/api/admin/articles", 200, studio);
  assert.deepEqual(await (await request(revoke, 200, owner, {})).json(), { revoked: 1 });
  await request("/api/admin/articles", 401, studio);
  await request("/api/admin/articles", 200, owner);
  assert.deepEqual(await (await request(revoke, 200, first, {})).json(), { revoked: 0 });
});

test("password changes require an authenticated member, current password and valid replacement", async t => {
  const { request, login, first, user, admin } = await site(t);
  const body = { currentPassword: user.password, newPassword: password() };
  await request(change, 401, null, body);
  await request(change, 403, first, body, false);
  await request(change, 403, await login(admin), { ...body, currentPassword: admin.password });
  await request(change, 400, first, { newPassword: body.newPassword });
  await request(change, 400, first, { ...body, currentPassword: password() });
  await request(change, 400, first, { ...body, newPassword: user.password });
  await request(change, 400, first, { ...body, newPassword: password().slice(0, 8) });
  await login(user);
});

test("changing password revokes old logins and preserves drafts and their attachments across restart", async t => {
  const { request, restart, login, first, user, admin, dir } = await site(t);
  const accounts = path.join(dir, "accounts");
  const file = path.join(accounts, (await fs.readdir(accounts))[0]);
  const before = JSON.parse(await fs.readFile(file, "utf8"));
  const other = await login(user);
  const owner = await login(admin);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aT9sAAAAASUVORK5CYII=", "base64");
  const { attachment } = await (await request("/api/writer/attachments", 201, first, png)).json();
  const attachmentUrl = "/api/writer/attachments/" + attachment.key;
  const draft = { title: "笔记", summary: "", body: `![笔记](/media/${attachment.key})`, status: "draft" };
  const { article } = await (await request("/api/writer/articles", 201, first, draft)).json();
  const url = "/api/writer/articles/" + article.id;
  const newPassword = password();
  const changed = await request(change, 200, first, { currentPassword: user.password, newPassword });
  assert.deepEqual(await changed.json(), { revoked: 1 });
  const rotated = cookieOf(changed);
  assert.ok(rotated !== first && rotated !== other);
  for (const flag of ["Secure", "HttpOnly", "SameSite=Strict"]) assert.ok(changed.headers.get("set-cookie").includes(flag));
  for (const cookie of [first, other]) {
    await request(url, 401, cookie);
    await request(attachmentUrl, 401, cookie);
  }
  await request("/api/admin/articles", 200, owner);
  await request(url, 404, owner);
  await request(attachmentUrl, 404, owner);
  const saved = await fs.readFile(file, "utf8");
  assert.ok(!saved.includes(user.password) && !saved.includes(newPassword));
  const after = JSON.parse(saved);
  assert.equal(after.id, before.id);
  assert.ok(after.salt !== before.salt && after.hash !== before.hash);
  async function verifyDraft(cookie) {
    assert.deepEqual((await (await request(url, 200, cookie)).json()).article, article);
    assert.deepEqual(Buffer.from(await (await request(attachmentUrl, 200, cookie)).arrayBuffer()), png);
  }
  await verifyDraft(rotated);
  await restart();
  await request("/api/auth/login", 401, null, user);
  await verifyDraft(await login({ ...user, password: newPassword }));
});

test("only one concurrent replacement can succeed for the same current password", async t => {
  const { request, login, first, user } = await site(t);
  const sessions = [first, await login(user)];
  const replacements = [password(), password()];
  const responses = await Promise.all(sessions.map((cookie, i) => request(change, [200, 400, 401, 409], cookie, {
    currentPassword: user.password, newPassword: replacements[i],
  })));
  assert.equal(responses.filter(response => response.ok).length, 1);
  const winner = responses.findIndex(response => response.ok);
  await request("/api/writer/articles", 200, cookieOf(responses[winner]));
  await login({ ...user, password: replacements[winner] });
});
