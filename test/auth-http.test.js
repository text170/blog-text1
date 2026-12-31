const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { createApp } = require("../src/server");

const admin = { username: "admin", password: "test-admin-password" };
const alice = { username: "alice", password: "alice-test-1" };
const bob = { username: "bob", password: "bob-test-password" };
const guest = { authenticated: false, user: null, registrationEnabled: true };
const signedIn = (username, role = "user") => ({ ...guest, authenticated: true, user: { username, role } });
const cookieOf = (response) => response.headers.get("set-cookie").split(";", 1)[0];

async function site(t, env = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-auth-http-"));
  let server;
  t.after(async () => {
    if (server) await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const app = await createApp({
    BLOG_DATA_DIR: dir, BLOG_STORAGE: "local", BLOG_ADMIN_PASSWORD: admin.password, ...env,
  });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}`;

  async function request(url, status = 200, options = {}) {
    const { cookie, body, method = body ? "POST" : "GET", marker = true } = options;
    const headers = cookie ? { Cookie: cookie } : {};
    const raw = Buffer.isBuffer(body);
    if (body) {
      headers["Content-Type"] = raw ? "application/octet-stream" : "application/json";
      if (marker) headers["X-Blog-Request"] = "1";
    }
    const response = await fetch(base + url, {
      method, headers: { ...headers, ...options.headers }, body: raw ? body : JSON.stringify(body),
    });
    if (Array.isArray(status)) assert.ok(status.includes(response.status), `${method} ${url} returned ${response.status}`);
    else assert.equal(response.status, status, `${method} ${url}`);
    return response;
  }
  const session = async cookie => (await request("/api/auth/session", 200, { cookie })).json();
  async function register(body) {
    const response = await request("/api/auth/register", 201, { body });
    assert.deepEqual(await response.json(), signedIn(body.username));
    return cookieOf(response);
  }
  return { request, session, register };
}

test("storage entry points and registration policy", async t => {
  const { request, session, register } = await site(t);
  const home = await (await request("/")).text();
  assert.match(home, /<a\b(?=[^>]*class="nav-storage")(?=[^>]*href="\/storage")[^>]*\shidden\b/);
  assert.match(home, /href="\/admin"/);
  assert.match(home, /href="\/account".*登录 \/ 注册/);
  assert.match(await (await request("/account")).text(), /class="nav-account"/);
  for (const file of ["/account.js", "/center.js", "/center.css", "/security.js"]) await request(file);
  for (const url of ["/storage", "/admin/cos"]) assert.match(await (await request(url)).text(), /<html/i);
  assert.deepEqual(await session(), guest);
  await request("/api/objects", 401);
  for (const action of ["register", "login", "logout"]) {
    const body = action === "logout" ? {} : alice;
    await request(`/api/auth/${action}`, 403, { body, marker: false });
    await request(`/api/auth/${action}`, 403, { body, headers: { "Content-Type": "text/plain" } });
  }
  await request("/api/auth/register", 400, { body: admin });
  await request("/api/auth/register", 400, { body: { ...alice, password: "12345678901" } });
  const cookie = await register(alice);
  assert.deepEqual(await session(cookie), signedIn("alice"));
  await request("/api/auth/register", 409, { body: { ...alice, username: "ＡＬＩＣＥ" } });
});

test("registration can be closed without locking out the administrator", async t => {
  const { request, session } = await site(t, { BLOG_REGISTRATION: "false" });
  assert.deepEqual(await session(), { ...guest, registrationEnabled: false });
  await request("/api/auth/register", 403, { body: alice });
  const login = await request("/api/auth/login", 200, { body: admin });
  assert.deepEqual(await login.json(), { ...signedIn("admin", "admin"), registrationEnabled: false });
  await request("/api/admin/articles", 200, { cookie: cookieOf(login) });
});

test("registration and login attempts have separate limits from the admin login", async t => {
  const { request } = await site(t);
  for (let n = 0; n < 10; n++) {
    await request("/api/auth/register", 400, { body: { username: "admin" } });
    await request("/api/auth/login", 401, { body: { username: "alice", password: "" } });
  }
  const limited = await request("/api/auth/register", 429, { body: alice });
  assert.ok(Number(limited.headers.get("Retry-After")) > 0);
  await request("/api/auth/login", 429, { body: alice });
  const owner = await request("/api/admin/login", 200, { body: { password: admin.password } });
  const files = await request("/api/objects", 200, { cookie: cookieOf(owner) });
  assert.equal(files.headers.get("cache-control"), "no-store");
});

test("login rotates the session and logout revokes it", async t => {
  const { request, session, register } = await site(t);
  const first = await register(alice);
  await request("/api/auth/login", 401, { body: { ...alice, password: bob.password } });
  const login = await request("/api/auth/login", 200, { body: alice, cookie: first });
  assert.deepEqual(await login.json(), signedIn("alice"));
  const cookie = cookieOf(login);
  assert.notEqual(cookie, first);
  assert.deepEqual(await session(first), guest);
  assert.deepEqual(await session(cookie), signedIn("alice"));
  const logout = await request("/api/auth/logout", 200, { cookie, body: {} });
  assert.deepEqual(await logout.json(), guest);
  assert.deepEqual(await session(cookie), guest);
  await request("/api/objects", 401, { cookie });
});

test("ordinary accounts cannot access blog administration or the legacy object API", async t => {
  const { request, register } = await site(t);
  const signup = await request("/api/auth/register", [201, 400, 403], { body: { ...alice, role: "admin" } });
  if (signup.ok) assert.deepEqual(await signup.json(), signedIn("alice"));
  const cookie = signup.ok ? cookieOf(signup) : await register(alice);
  const legacy = await request("/api/admin/session", 200, { cookie });
  assert.deepEqual(await legacy.json(), { authenticated: false });
  for (const route of ["articles", "attachments", "objects"]) {
    await request(`/api/admin/${route}`, 403, { cookie });
  }
  await request("/api/admin/preview", 403, { cookie, body: { body: "private", role: "admin" } });
  await request("/api/admin/attachments", 403, { cookie, body: Buffer.from("private") });
  await request("/api/admin/objects?key=file", 403, { cookie, method: "PUT", body: Buffer.from("private") });
});

test("only the administrator can manage objects through either route or storage mode", async t => {
  const { request, session, register } = await site(t);
  const login = await request("/api/admin/login", 200, { body: { password: admin.password } });
  const owner = cookieOf(login);
  assert.deepEqual(await session(owner), signedIn("admin", "admin"));
  const member = await register(alice);
  const key = "private.txt";
  const saved = await request(`/api/admin/objects?mode=local&key=${key}`, 201, {
    cookie: owner, method: "PUT", body: Buffer.from("admin notes"),
  });
  const { object } = await saved.json();
  const operations = [
    ["GET", ""],
    ["GET", `/download?key=${key}`],
    ["PUT", "?key=new.txt", Buffer.from("new file")],
    ["POST", "/folders", { key: "folder/" }],
    ["DELETE", "", { key, etag: object.etag }],
  ];
  for (const route of ["/api/objects", "/api/admin/objects"]) {
    for (const mode of ["local", "cos"]) {
      for (const [method, path, body] of operations) {
        const url = route + path + (path.includes("?") ? "&" : "?") + "mode=" + mode;
        for (const [cookie, status] of [[null, 401], [member, 403]]) {
          const response = await request(url, status, {
            method, cookie, body, headers: { "X-User": "admin", "X-Role": "admin" },
          });
          assert.equal(response.headers.get("cache-control"), "no-store");
          assert.deepEqual(Object.keys(await response.json()), ["error"]);
        }
      }
    }
    await request(route, 403, { cookie: member });
    assert.deepEqual((await (await request(route, 200, { cookie: owner })).json()).objects, [object]);
    const download = await request(`${route}/download?mode=local&key=${key}`, 200, { cookie: owner });
    assert.equal(await download.text(), "admin notes");
  }
  await request("/api/writer/attachments", 200, { cookie: member });
});
