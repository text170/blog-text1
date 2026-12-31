const { test } = require("node:test");
const assert = require("node:assert/strict");
const https = require("node:https");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createApp } = require("../src/server");
const { startBlog } = require("../src/transport");

function stop(server) {
  return new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
}

test("loopback redirects pages to a fixed HTTPS origin and never processes plaintext writes", async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "blog-https-"));
  const dir = path.join(root, "tls");
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const env = { PORT: "0", BLOG_HTTPS_PORT: "0", BLOG_ADMIN_PASSWORD: "a-test-passphrase" };
  const app = await createApp(env, {}, { secureCookies: true });
  const first = await startBlog(app, env, dir);
  await Promise.all([stop(first.secure), stop(first.redirect)]);
  const { secure, redirect, origin, fingerprint } = await startBlog(app, env, dir);
  t.after(() => Promise.all([stop(secure), stop(redirect)]));
  assert.equal(first.fingerprint, fingerprint);
  const base = "http://127.0.0.1:" + redirect.address().port;
  const moved = await fetch(base + "/admin?preview=1", { redirect: "manual" });
  assert.equal(moved.status, 307);
  assert.equal(moved.headers.get("location"), origin + "/admin?preview=1");
  const block = await fetch(base + "/api/admin/login", { method: "POST", body: "{}" });
  assert.equal(block.status, 403);
  assert.equal(block.headers.get("set-cookie"), null);
  const ca = await fs.readFile(path.join(dir, "localhost.crt"));
  for (const version of ["TLSv1.2", "TLSv1.3"]) {
    await new Promise((resolve, reject) => {
      const req = https.request(origin + "/api/admin/login", {
        method: "POST", agent: false, ca, minVersion: version, maxVersion: version,
        headers: { "Content-Type": "application/json", "X-Blog-Request": "1" },
      }, res => {
        try {
          assert.equal(res.statusCode, 200);
          assert.equal(res.socket.getProtocol(), version);
          const cookie = res.headers["set-cookie"][0];
          assert.match(cookie, /^__Host-blog_session=/);
          for (const flag of ["Secure", "HttpOnly", "SameSite=Strict"]) assert.ok(cookie.includes(flag));
          res.resume();
          res.on("end", resolve);
        } catch (err) { reject(err); }
      });
      req.on("error", reject);
      req.end(JSON.stringify({ password: env.BLOG_ADMIN_PASSWORD }));
    });
  }
});

test("production accepts requests behind its configured HTTPS proxy and rejects cleartext", async t => {
  const env = { NODE_ENV: "production", PORT: "0", BLOG_ADMIN_PASSWORD: "prod-test-password", BLOG_TRUST_PROXY: "true" };
  const app = await createApp(env, {});
  const { backend } = await startBlog(app, env);
  t.after(() => stop(backend));
  const url = "http://127.0.0.1:" + backend.address().port + "/healthz";
  assert.equal((await fetch(url)).status, 403);
  const page = await fetch(url, { headers: { "X-Forwarded-Proto": "https" } });
  assert.equal(page.status, 200);
  assert.match(page.headers.get("strict-transport-security"), /max-age=/);
  await assert.rejects(startBlog(app, { ...env, BLOG_TRUST_PROXY: undefined }), /BLOG_TRUST_PROXY/);
});
