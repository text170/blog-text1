"use strict";

const express = require("express");
const fs = require("node:fs/promises");
const { constants } = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createAccounts, normalizeUsername } = require("./accounts");

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const maxRelationsBytes = 4 * 1024 * 1024;
const historyLength = 100;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const fail = (status, message) => Object.assign(new Error(message), { status, code: "SOCIAL_INPUT" });
const invalid = () => fail(500, "暂时无法读取好友或私信记录。");
const validBody = body => typeof body === "string" && body.length <= 2000 && body.isWellFormed() && !!body.trim();

function member(user) {
  if (!user || user.role !== (user.username === "admin" ? "admin" : "user")) throw fail(403, "无法识别当前账号。");
  return { username: user.username, id: user.role === "admin" ? "admin" : user.id };
}

function validMember(value) {
  return typeof value?.username === "string" && normalizeUsername(value.username) === value.username &&
    (value.username === "admin" ? value.id === "admin" : typeof value.id === "string" && uuid.test(value.id));
}

const same = (a, b) => a.id === b.id && a.username === b.username;
const pair = (a, b) => [a.id, b.id].sort().join("_");
const other = (row, me) => same(row.from, me) ? row.to : same(row.to, me) ? row.from : null;
const relation = (rows, me, peer) => rows.find(row => {
  const target = other(row, me);
  return target && same(target, peer);
});

function roster(rows, me) {
  const result = { account: me.username, friends: [], incoming: [], outgoing: [] };
  for (const row of rows) {
    const peer = other(row, me);
    if (!peer) continue;
    const group = row.accepted ? "friends" : same(row.from, me) ? "outgoing" : "incoming";
    result[group].push(peer.username);
  }
  return result;
}

function orMissing(error) {
  if (error.code === "ENOENT") return null;
  throw error;
}

async function openFile(file, append = false) {
  const info = await fs.lstat(file).catch(orMissing);
  if (!info) return append ? fs.open(file, "ax", 0o600) : null;
  if (!info.isFile() || info.nlink !== 1) throw invalid();
  const flags = append ? constants.O_RDWR | constants.O_APPEND : constants.O_RDONLY;
  const handle = await fs.open(file, flags | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.ino !== info.ino || stat.dev !== info.dev) throw invalid();
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function loadRelations(file) {
  const handle = await openFile(file);
  if (!handle) return [];
  try {
    if ((await handle.stat()).size > maxRelationsBytes) throw invalid();
    const rows = JSON.parse(utf8.decode(await handle.readFile()));
    if (!Array.isArray(rows)) throw invalid();
    const seen = new Set();
    for (const row of rows) {
      if (!validMember(row?.from) || !validMember(row.to) || row.from.id === row.to.id ||
          row.from.username === row.to.username || typeof row.accepted !== "boolean") throw invalid();
      const key = pair(row.from, row.to);
      if (seen.has(key)) throw invalid();
      seen.add(key);
    }
    return rows;
  } finally {
    await handle.close();
  }
}

async function saveRelations(file, rows) {
  const content = JSON.stringify(rows);
  if (Buffer.byteLength(content) > maxRelationsBytes) throw fail(409, "好友列表已满。");
  const temp = path.join(path.dirname(file), "." + randomUUID() + ".tmp");
  const handle = await fs.open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

// Quote every body line so even pasted Markdown cannot create a message header.
async function appendMessage(file, from, to, body) {
  const handle = await openFile(file, true);
  try {
    const { size } = await handle.stat();
    if (size) await readMessages(handle, size, from, to, 1);
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    const text = `## ${from} → ${to} · ${createdAt} <!-- ${id} -->\n> ${body.replaceAll("\n", "\n> ")}\n\n`;
    try {
      await handle.writeFile(text);
      await handle.sync();
    } catch (error) {
      await handle.truncate(size);
      throw error;
    }
    return { id, from, body, createdAt };
  } finally {
    await handle.close();
  }
}

async function history(file, me, peer) {
  const handle = await openFile(file);
  if (!handle) return [];
  try {
    const { size } = await handle.stat();
    return size ? await readMessages(handle, size, me, peer, historyLength) : [];
  } finally {
    await handle.close();
  }
}

async function readMessages(handle, size, me, peer, limit) {
  // Each UTF-16 code unit needs at most three bytes, including quote prefixes.
  const start = Math.max(0, size - limit * (2000 * 3 + 512));
  let bytes = Buffer.alloc(size - start);
  for (let offset = 0; offset < bytes.length;) {
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, start + offset);
    if (!bytesRead) throw invalid();
    offset += bytesRead;
  }
  if (start) {
    const boundary = bytes.indexOf("\n\n");
    if (boundary === -1) throw invalid();
    bytes = bytes.subarray(boundary + 2);
  }
  const text = utf8.decode(bytes);
  if (!text.endsWith("\n\n")) throw invalid();
  return text.slice(0, -2).split("\n\n").slice(-limit).map(record => {
    const header = /^## (\S+) → (\S+) · (\S+) <!-- (\S+) -->\n> /.exec(record);
    if (!header) throw invalid();
    const [, from, to, createdAt, id] = header;
    const body = record.slice(header[0].length).replaceAll("\n> ", "\n");
    if (!(from === me && to === peer || from === peer && to === me) || !uuid.test(id) ||
        new Date(createdAt).toISOString() !== createdAt || !validBody(body)) throw invalid();
    return { id, from, body, createdAt };
  });
}

// A single process owns this local directory. Order access checks, sends and
// relationship changes together so removal cannot race a checked send.
const pending = new Map();
async function serialize(root, work) {
  const result = (pending.get(root) || Promise.resolve()).then(work);
  const done = result.catch(() => {});
  pending.set(root, done);
  try {
    return await result;
  } finally {
    if (pending.get(root) === done) pending.delete(root);
  }
}

function createSocial(env = process.env) {
  const accounts = createAccounts(env);
  const base = path.resolve(env.BLOG_DATA_DIR || "./data");
  const root = path.join(base, "social");
  const file = path.join(root, "relations.json");
  const router = express.Router();

  function access(user, work, create = false) {
    return serialize(root, async () => {
      const me = member(user);
      if (!validMember(me)) throw fail(403, "无法识别当前账号。");
      for (const part of [base, root]) {
        let info = await fs.lstat(part).catch(orMissing);
        if (!info && create) {
          await fs.mkdir(part, { recursive: true, mode: 0o700 });
          info = await fs.lstat(part);
        }
        if (info && !info.isDirectory()) throw invalid();
      }
      return work(await loadRelations(file), me);
    });
  }

  async function confirmed(rows, me, username) {
    const peer = await accounts.find(username);
    if (!peer || peer.username === me.username) return null;
    return relation(rows, me, member(peer))?.accepted ? peer : null;
  }

  function friend(user, username) {
    return access(user, (rows, me) => confirmed(rows, me, username));
  }

  // One fresh relationship lookup per list, even when many friends have published.
  function friendsById(user) {
    return access(user, (rows, me) => {
      const peers = new Map();
      for (const row of rows) {
        const peer = row.accepted && other(row, me);
        if (peer) peers.set(peer.id, peer.username);
      }
      return peers;
    });
  }

  router.use((req, _res, next) => {
    if (!["GET", "HEAD"].includes(req.method) && (req.get("X-Blog-Request") !== "1" || !req.is("application/json"))) {
      throw fail(403, "请通过本站提交。");
    }
    next();
  }, express.json({ limit: "16kb", inflate: false }), (req, _res, next) => {
    for (const account of [req.query.account, req.body?.account]) {
      if (account !== undefined && account !== req.blogUser.username) throw fail(409, "登录账号已切换，请刷新页面。");
    }
    if (req.body && Object.keys(req.body).some(key => !["account", "username", "body"].includes(key))) {
      throw fail(400, "请求格式不正确。");
    }
    next();
  });
  router.get("/", async (req, res) => res.json(await access(req.blogUser, roster)));

  function change(action) {
    return async (req, res) => {
      const username = normalizeUsername(req.body?.username);
      if (!username || username === req.blogUser.username) throw fail(400, "请输入其他账号的用户名。");
      const result = await access(req.blogUser, async (rows, me) => {
        const target = await accounts.find(username);
        if (!target) throw fail(404, "未找到该账号。");
        const peer = member(target);
        const row = relation(rows, me, peer);
        if (action === "request") {
          if (row) throw fail(409, "已是好友或已有待处理的申请。");
          rows.push({ from: me, to: peer, accepted: false });
        } else if (action === "accept") {
          if (!row || row.accepted || !same(row.to, me)) throw fail(409, "没有待确认的好友申请。");
          row.accepted = true;
        } else {
          if (!row) throw fail(404, "未找到好友或申请。");
          rows.splice(rows.indexOf(row), 1);
        }
        await saveRelations(file, rows);
        return roster(rows, me);
      }, action === "request");
      res.status(action === "request" ? 201 : 200).json(result);
    };
  }
  router.post("/requests", change("request"));
  router.post("/accept", change("accept"));
  router.delete("/relations", change("remove"));

  async function messages(req, res) {
    const send = req.method === "POST";
    const username = normalizeUsername(send ? req.body?.username : req.query.username);
    const body = req.body?.body;
    if (!username || username === req.blogUser.username) throw fail(400, "请输入其他账号的用户名。");
    if (send && !validBody(body)) throw fail(400, "私信不能为空，最多 2000 个字符。");
    const result = await access(req.blogUser, async (rows, me) => {
      const user = await confirmed(rows, me, username);
      if (!user) throw fail(403, "仅好友之间可以收发私信。");
      const peer = member(user);
      const thread = path.join(root, pair(me, peer) + ".md");
      if (send) return { message: await appendMessage(thread, me.username, peer.username, body) };
      return { messages: await history(thread, me.username, peer.username) };
    });
    res.status(send ? 201 : 200).json(result);
  }
  router.get("/messages", messages);
  router.post("/messages", messages);
  router.use((error, _req, res, next) => {
    if (error.code === "SOCIAL_INPUT") return res.status(error.status).json({ error: error.message });
    next(error);
  });
  return { router, friend, friendsById };
}

module.exports = { createSocial };
