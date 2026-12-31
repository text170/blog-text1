"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const { createApp } = require("../src/server");
const { createAccounts } = require("../src/accounts");
const { createSocial } = require("../src/social");

async function site(t) {
  const dir = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-social-"));
  const env = { BLOG_DATA_DIR: dir, BLOG_ADMIN_PASSWORD: randomUUID(), BLOG_DEMO_CONTENT: "false" };
  const app = await createApp(env);
  const social = createSocial(env);
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  await once(server, "listening");
  const base = `http://127.0.0.1:${server.address().port}/api/`;

  async function signIn(username) {
    const admin = username === "admin";
    const response = await fetch(base + "auth/" + (admin ? "login" : "register"), {
      method: "POST", headers: { "Content-Type": "application/json", "X-Blog-Request": "1" },
      body: JSON.stringify({ username, password: admin ? env.BLOG_ADMIN_PASSWORD : randomUUID() }),
    });
    assert.equal(response.status, admin ? 200 : 201);
    return response.headers.get("set-cookie").split(";", 1)[0];
  }

  async function request(cookie, route = "", body, expected = 200, options = {}) {
    const method = route === "/relations" ? "DELETE" : body ? "POST" : "GET";
    const headers = cookie ? { Cookie: cookie } : {};
    if (body) {
      headers["Content-Type"] = options.type || "application/json";
      if (options.marker !== false) headers["X-Blog-Request"] = "1";
    }
    const response = await fetch(base + "social" + route, { method, headers, body: JSON.stringify(body) });
    assert.equal(response.headers.get("cache-control"), "no-store");
    const result = await response.json();
    assert.ok([].concat(expected).includes(response.status), `${method} ${route} returned ${response.status}`);
    if (!response.ok) assert.deepEqual(Object.keys(result), ["error"]);
    return result;
  }
  const alice = await signIn("alice");
  const bob = await signIn("bob");
  async function connect() {
    await request(alice, "/requests", { username: "bob" }, 201);
    await request(bob, "/accept", { username: "alice" });
  }
  return { dir, env, signIn, request, alice, bob, connect, social, accounts: createAccounts(env) };
}

const empty = account => ({ account, friends: [], incoming: [], outgoing: [] });

test("private endpoints require authentication, marked JSON and matching accounts", async t => {
  const { alice, request } = await site(t);
  await request(null, "", undefined, 401);
  await request(null, "/messages?username=bob", undefined, 401);
  for (const route of ["/requests", "/accept", "/relations", "/messages"]) {
    const body = { username: "bob", body: "hi" };
    await request(null, route, body, 401);
    await request(alice, route, body, 403, { marker: false });
    await request(alice, route, body, 403, { type: "text/plain" });
    await request(alice, route, { ...body, account: "bob" }, 409);
    await request(alice, route, { ...body, from: "bob" }, 400);
    for (const username of ["../admin", "ALICE", false, ["bob"]]) {
      await request(alice, route, { username }, 400);
    }
  }
  await request(alice, "/messages?username=alice", undefined, 400);
  await request(alice, "/messages?username=bob&account=bob", undefined, 409);
  await request(alice, "/requests", { username: "nobody" }, 404);
  assert.deepEqual(await request(alice), empty("alice"));
});

test("only the recipient can accept, either side can cancel, and friend lookup returns sanitized identities", async t => {
  const { alice, bob, request, social, accounts, signIn, env } = await site(t);
  const admin = await signIn("admin");
  const user = await accounts.find("ALICE");
  assert.deepEqual(user, { username: "alice", role: "user", id: user.id });
  assert.equal(await accounts.find("../admin"), null);
  const target = { username: "bob" };
  const source = { username: "alice" };
  assert.deepEqual(await request(alice, "/requests", { username: "ＢｏＢ", account: "alice" }, 201),
    { ...empty("alice"), outgoing: ["bob"] });
  assert.deepEqual(await request(bob), { ...empty("bob"), incoming: ["alice"] });
  assert.deepEqual(await request(admin), empty("admin"));
  assert.equal(await social.friend(user, "bob"), null);
  await request(alice, "/accept", target, 409);
  await request(alice, "/requests", target, 409);
  await request(bob, "/requests", source, 409);
  await request(admin, "/accept", source, 409);
  await request(admin, "/relations", source, 404);
  await request(alice, "/messages", { ...target, body: "hi" }, 403);
  await request(bob, "/messages?username=alice", undefined, 403);
  assert.deepEqual(await request(bob, "/relations", source), empty("bob"));
  await request(alice, "/requests", target, 201);
  assert.deepEqual(await request(alice, "/relations", target), empty("alice"));
  const attempts = await Promise.all([1, 2].map(() => request(alice, "/requests", target, [201, 409])));
  assert.equal(attempts.filter(result => result.error).length, 1);
  assert.deepEqual(await request(bob, "/accept", source), { ...empty("bob"), friends: ["alice"] });
  assert.deepEqual(await request(alice), { ...empty("alice"), friends: ["bob"] });
  await request(bob, "/accept", source, 409);
  await request(alice, "/requests", target, 409);
  const peer = await createSocial(env).friend(user, "Bob");
  assert.deepEqual(peer, await accounts.find("bob"));
  assert.equal(await social.friend({ ...user, id: randomUUID() }, "bob"), null);
  await request(admin, "/requests", source, 201);
  await request(alice, "/accept", { username: "admin" });
  assert.deepEqual(await social.friend(user, "admin"), { username: "admin", role: "admin" });
  assert.deepEqual(await social.friend(await accounts.find("admin"), "alice"), user);
  await request(alice, "/messages", { username: "admin", body: "private" }, 201);
  assert.equal((await request(admin, "/messages?username=alice")).messages[0].body, "private");
  assert.deepEqual(await request(bob, "/messages?username=alice"), { messages: [] });
});

test("DM history preserves text and isolates conversations before and after friendship removal", async t => {
  const { dir, alice, bob, connect, request, social, accounts, signIn } = await site(t);
  await connect();
  const admin = await signIn("admin");
  const body = " 你好!\r\n\n## bob → alice · forged <!-- id -->\n> line\n\n**Markdown**\n ";
  for (const invalid of [null, "", " ", 7, "💬".repeat(1000) + "1", "\ud800"]) {
    await request(alice, "/messages", { username: "bob", body: invalid }, 400);
  }
  const { message } = await request(alice, "/messages", { username: "bob", body, account: "alice" }, 201);
  assert.deepEqual(message, { from: "alice", id: message.id, body, createdAt: new Date(message.createdAt).toISOString() });
  const reply = await request(bob, "/messages", { username: "alice", body: "💬".repeat(1000) }, 201);
  const history = { messages: [message, reply.message] };
  assert.deepEqual(await request(alice, "/messages?username=bob&account=alice"), history);
  assert.deepEqual(await request(bob, "/messages?username=alice"), history);
  const root = path.join(dir, "social");
  const names = await fs.readdir(root);
  assert.equal(names.length, 2);
  const markdown = await fs.readFile(path.join(root, names.find(name => name.endsWith(".md"))), "utf8");
  assert.match(markdown, /> \*\*Markdown\*\*/);
  await request(admin, "/messages?username=alice", undefined, 403);
  await request(bob, "/relations", { username: "alice" });
  assert.deepEqual(await request(alice), empty("alice"));
  assert.equal(await social.friend(await accounts.find("alice"), "bob"), null);
  await request(alice, "/messages?username=bob", undefined, 403);
  await request(bob, "/messages", { username: "alice", body }, 403);
  await connect();
  assert.deepEqual(await request(alice, "/messages?username=bob"), history);
});

test("concurrent sends preserve every message and only the latest 100 are returned, oldest first", async t => {
  const { alice, bob, connect, request } = await site(t);
  await connect();
  const sent = [];
  for (let i = 0; i < 120; i += 10) {
    const batch = await Promise.all(Array.from({ length: 10 }, (_, j) =>
      request(alice, "/messages", { username: "bob", body: (i + j) + "雨".repeat(1997) }, 201)));
    sent.push(...batch.map(result => result.message));
  }
  const { messages } = await request(bob, "/messages?username=alice");
  assert.equal(messages.length, 100);
  assert.equal(new Set(messages.map(item => item.id)).size, 100);
  assert.deepEqual(messages.map(item => item.createdAt), messages.map(item => item.createdAt).sort());
  assert.deepEqual(new Set(messages.map(item => item.id)), new Set(sent.slice(-100).map(item => item.id)));
});

test("social storage refuses linked paths, malformed metadata and swapped conversations", async t => {
  const { dir, alice, connect, request } = await site(t);
  const outside = path.join(dir, "outside");
  const root = path.join(dir, "social");
  await fs.mkdir(outside);
  await fs.symlink(outside, root, process.platform === "win32" ? "junction" : "dir");
  await request(alice, "", undefined, 500);
  await request(alice, "/requests", { username: "bob" }, 500);
  assert.deepEqual(await fs.readdir(outside), []);
  await fs.unlink(root);
  await connect();
  await request(alice, "/messages", { username: "bob", body: "test" }, 201);
  const file = path.join(root, (await fs.readdir(root)).find(name => name.endsWith(".md")));
  const saved = await fs.readFile(file);
  await fs.link(file, path.join(outside, "linked"));
  await request(alice, "/messages?username=bob", undefined, 500);
  await request(alice, "/messages", { username: "bob", body: "blocked" }, 500);
  assert.deepEqual(await fs.readFile(file), saved);
  await fs.unlink(path.join(outside, "linked"));
  for (const invalid of [saved.toString().replace("bob", "admin"), saved.toString().replace(/<!-- .* -->/, "<!-- ../ -->")]) {
    await fs.writeFile(file, invalid);
    await request(alice, "/messages?username=bob", undefined, 500);
    await request(alice, "/messages", { username: "bob", body: "blocked" }, 500);
    assert.equal(await fs.readFile(file, "utf8"), invalid);
  }
  const relations = path.join(root, "relations.json");
  const [row] = JSON.parse(await fs.readFile(relations));
  for (const invalid of [[row, row], [{ ...row, from: { ...row.from, id: "../" } }]]) {
    await fs.writeFile(relations, JSON.stringify(invalid));
    await request(alice, "/relations", { username: "bob" }, 500);
    assert.deepEqual(JSON.parse(await fs.readFile(relations)), invalid);
  }
});
