"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { randomUUID } = require("node:crypto");
const { gzipSync, gunzipSync } = require("node:zlib");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { unzipSync } = require("fflate");
const { createApp } = require("../src/server");

const library = "/api/writer/attachments";
const pdf = Buffer.from("%PDF-1.4\n" + "A note from the author.\n".repeat(8192) + "%%EOF\n");

async function site(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "blog-attachment-transfer-"));
  const password = randomUUID();
  let server;
  t.after(async () => {
    if (server?.listening) await new Promise(resolve => server.close(resolve));
    await fs.rm(dir, { recursive: true, force: true });
  });
  const app = await createApp({
    BLOG_DATA_DIR: dir, BLOG_STORAGE: "local", BLOG_ATTACHMENT_STORAGE: "local",
    BLOG_DEMO_CONTENT: "false", BLOG_ADMIN_PASSWORD: password,
  });
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");

  // fetch transparently decodes gzip. Measure exactly what went over the wire instead.
  async function request(url, expected, cookie, data, encoding = "identity") {
    const headers = cookie ? { Cookie: cookie } : {};
    const method = data ? "POST" : "GET";
    if (data) {
      headers["X-Blog-Request"] = "1";
      if (Buffer.isBuffer(data)) {
        headers["Content-Type"] = "application/octet-stream";
        headers["X-Blog-Filename"] = "notes.pdf";
        headers["Content-Encoding"] = encoding;
      } else {
        headers["Content-Type"] = "application/json";
        data = Buffer.from(JSON.stringify(data));
      }
      headers["Content-Length"] = data.length;
    } else {
      headers["Accept-Encoding"] = encoding;
    }
    const req = http.request({ host: "127.0.0.1", port: server.address().port, path: url, headers, method });
    const response = once(req, "response");
    req.end(data);
    const [res] = await response;
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    assert.equal(res.statusCode, expected, method + " " + url + " (" + encoding + ")");
    return { headers: res.headers, body: Buffer.concat(chunks) };
  }
  async function login(admin = false) {
    const url = admin ? "/api/admin/login" : "/api/auth/register";
    const data = admin ? { password } : { username: "alice", password: randomUUID() };
    const { headers } = await request(url, admin ? 200 : 201, null, data);
    return headers["set-cookie"][0].split(";", 1)[0];
  }
  return { request, login };
}

test("writers can transfer gzip PDFs losslessly while private links and ZIPs retain their original behavior", async t => {
  const { request, login } = await site(t);
  const writer = await login();
  const compressed = gzipSync(pdf);
  assert.ok(compressed.length < pdf.length);
  const upload = await request(library, 201, writer, compressed, "gzip");
  const { attachment } = JSON.parse(upload.body);
  assert.equal(attachment.size, pdf.length);
  assert.equal(attachment.type, "application/pdf");
  const media = "/media/" + attachment.key;
  const download = library + "/" + attachment.key + "?download=1";
  await request("/api/writer/articles", 201, writer, {
    title: "私人笔记", summary: "", body: "[笔记](" + media + ")", status: "published", visibility: "private",
  });
  await request(media, 404, null, null, "gzip");
  await request(download, 401, null, null, "gzip");
  for (const url of [download, media]) {
    const { headers, body } = await request(url, 200, writer, null, "gzip");
    assert.equal(headers["content-encoding"], "gzip");
    assert.match(headers.vary, /\bAccept-Encoding\b/i);
    assert.equal(Number(headers["content-length"]), body.length);
    assert.ok(body.length < pdf.length);
    assert.deepEqual(gunzipSync(body), pdf);
    for (const encoding of ["identity", "gzip;q=0"]) {
      const plain = await request(url, 200, writer, null, encoding);
      assert.equal(plain.headers["content-encoding"], undefined);
      assert.match(plain.headers.vary, /\bAccept-Encoding\b/i);
      assert.deepEqual(plain.body, pdf);
    }
  }
  const archive = await request(library + "/archive", 200, writer, { keys: [attachment.key] });
  assert.deepEqual(Buffer.from(unzipSync(archive.body)["01-notes.pdf"]), pdf);
});

test("invalid or oversized compressed uploads leave no files and admins can still send identity uploads", async t => {
  const { request, login } = await site(t);
  const admin = await login(true);
  await request(library, 415, admin, pdf, "br");
  await request(library, 400, admin, gzipSync(pdf).subarray(0, -5), "gzip");
  const oversized = Buffer.alloc(10 * 1024 * 1024 + 1);
  pdf.copy(oversized);
  await request(library, 413, admin, gzipSync(oversized), "gzip");
  assert.deepEqual(JSON.parse((await request(library, 200, admin)).body).attachments, []);
  const { attachment } = JSON.parse((await request(library, 201, admin, pdf, "identity")).body);
  const original = await request(library + "/" + attachment.key, 200, admin);
  assert.deepEqual(original.body, pdf);
});
