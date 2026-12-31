"use strict";

const fs = require("node:fs");
const http = require("node:http");
const https = require("node:https");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { X509Certificate } = require("node:crypto");

function openssl() {
  if (process.platform !== "win32") return "openssl";
  // Git for Windows includes OpenSSL without normally adding it to PATH.
  try {
    const git = execFileSync("where.exe", ["git.exe"], { encoding: "utf8" }).split(/\r?\n/)[0];
    const bin = path.resolve(path.dirname(git), "../usr/bin/openssl.exe");
    if (fs.existsSync(bin)) return bin;
  } catch { /* try the system executable */ }
  return "openssl";
}

function localCertificate(dir) {
  const read = () => ({
    cert: fs.readFileSync(path.join(dir, "localhost.crt")),
    key: fs.readFileSync(path.join(dir, "localhost.key")),
  });
  if (fs.existsSync(dir)) return read();
  const temp = fs.mkdtempSync(dir + "-");
  try {
    // A single leaf certificate. Nothing is installed in a browser or system store.
    fs.writeFileSync(path.join(temp, "openssl.cnf"), [
      "[req]", "prompt=no", "distinguished_name=dn", "x509_extensions=server",
      "[dn]", "CN=localhost", "[server]", "basicConstraints=critical,CA:FALSE",
      "extendedKeyUsage=serverAuth", "keyUsage=critical,digitalSignature",
      "subjectAltName=DNS:localhost,IP:127.0.0.1", "",
    ].join("\n"));
    execFileSync(openssl(), ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-nodes", "-sha256", "-days", "365", "-config", "openssl.cnf",
      "-keyout", "localhost.key", "-out", "localhost.crt"], { cwd: temp, stdio: "pipe" });
    fs.chmodSync(path.join(temp, "localhost.key"), 0o600);
    fs.unlinkSync(path.join(temp, "openssl.cnf"));
    fs.renameSync(temp, dir);
  } catch (error) {
    fs.rmSync(temp, { recursive: true, force: true });
    throw new Error(`无法生成本机 HTTPS 证书，请检查 OpenSSL 或 Git for Windows 及目录权限（${error.code ?? "OpenSSL"}）。`);
  }
  return read();
}

function listen(server, port, host) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

async function startBlog(app, env, certDir = path.resolve(".local-tls")) {
  const host = env.HOST || "127.0.0.1";
  const port = Number(env.PORT || 3000);
  if (env.NODE_ENV === "production") {
    // Docker Compose exposes only Caddy. The app checks HTTPS on that trusted hop.
    if (env.BLOG_TRUST_PROXY !== "true") throw new Error("生产环境请在 HTTPS 反向代理后设置 BLOG_TRUST_PROXY=true。");
    return { backend: await listen(http.createServer(app), port, host) };
  }
  if (host !== "127.0.0.1") throw new Error("本机自签名证书仅用于 HOST=127.0.0.1。公网请用 HTTPS 反向代理。");
  const credentials = localCertificate(certDir);
  const cert = new X509Certificate(credentials.cert);
  if (Date.parse(cert.validTo) <= Date.now()) throw new Error("本机证书已过期。请移走 .local-tls 目录并重启以重新生成。");
  const secure = await listen(https.createServer({ ...credentials, minVersion: "TLSv1.2" }, app),
    Number(env.BLOG_HTTPS_PORT || 3443), host);
  const origin = `https://127.0.0.1:${secure.address().port}`;
  try {
    const redirect = await listen(http.createServer((req, res) => {
      res.setHeader("Cache-Control", "no-store");
      if (!["GET", "HEAD"].includes(req.method) || !req.url.startsWith("/")) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8", Connection: "close" });
        return res.end("请通过 HTTPS 提交。");
      }
      res.writeHead(307, { Location: origin + req.url });
      res.end();
    }), port, host);
    return { secure, redirect, origin, fingerprint: cert.fingerprint256 };
  } catch (error) {
    secure.close();
    throw error;
  }
}

module.exports = { startBlog };
