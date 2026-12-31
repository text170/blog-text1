"use strict";

const express = require("express");
const { randomBytes } = require("node:crypto");
const { createAccounts, normalizeUsername, adminVerifier } = require("./accounts");

const ttl = 8 * 60 * 60 * 1000;
const cooldown = 15 * 60 * 1000;
const fail = (res, status, error) => res.status(status).json({ error });
const administrator = Object.freeze({ username: "admin", role: "admin" });

function privateResponse(_req, res, next) {
  res.set("Cache-Control", "no-store");
  next();
}

// Count attempts before asynchronous password checks, with separate budgets so
// that a burst of signups cannot lock the site owner out of the writing desk.
function createLimiter() {
  const counters = new Map();
  return (req, res, group, limit) => {
    const key = group + ":" + req.ip;
    const now = Date.now();
    let bucket = counters.get(key);
    if (!bucket || bucket.until <= now) {
      if (counters.size >= 4096) {
        for (const [name, row] of counters) if (row.until <= now) counters.delete(name);
        if (counters.size >= 4096) counters.delete(counters.keys().next().value);
      }
      bucket = { count: 0, until: now + cooldown };
      counters.set(key, bucket);
    }
    if (bucket.count >= limit) {
      res.set("Retry-After", String(Math.ceil((bucket.until - now) / 1000)));
      fail(res, 429, "尝试次数过多，请稍后再试。");
      return null;
    }
    bucket.count++;
    return bucket;
  };
}

async function createAuth(env, secure) {
  const accounts = createAccounts(env);
  const registrationEnabled = (env.BLOG_REGISTRATION ?? "true").trim().toLowerCase() === "true";
  const verifyAdmin = await adminVerifier(env);
  const name = secure ? "__Host-blog_session" : "blog_session";
  const options = { httpOnly: true, sameSite: "strict", secure, path: "/" };
  const sessions = new Map();
  const pendingLogins = new Set();
  const attempt = createLimiter();

  function token(req) {
    const cookie = (req.headers.cookie || "").split(";").map(x => x.trim()).find(x => x.startsWith(name + "="));
    return cookie?.slice(name.length + 1);
  }

  function current(req) {
    const key = token(req);
    const session = sessions.get(key);
    if (session?.expires > Date.now()) return session.identity;
    sessions.delete(key);
    return null;
  }

  function describe(identity, legacy) {
    if (legacy) return { authenticated: identity?.role === "admin" };
    const user = identity && { username: identity.username, role: identity.role };
    return { authenticated: !!user, user, registrationEnabled };
  }

  function rotate(req, res, identity) {
    const now = Date.now();
    for (const [key, session] of sessions) if (session.expires <= now) sessions.delete(key);
    sessions.delete(token(req));
    if (sessions.size >= 1024) sessions.delete(sessions.keys().next().value);
    const next = randomBytes(32).toString("hex");
    sessions.set(next, { expires: now + ttl, identity });
    res.cookie(name, next, { ...options, maxAge: ttl });
  }

  function signIn(req, res, identity, legacy, status = 200) {
    rotate(req, res, identity);
    return res.status(status).json(describe(identity, legacy));
  }

  function revokeSessions(user, keep) {
    // Don't issue a fresh session for a verification that started before revocation.
    for (const pending of pendingLogins) {
      if (pending.username === user.username) pendingLogins.delete(pending);
    }
    let revoked = 0;
    for (const [key, { identity, expires }] of sessions) {
      if (key !== keep && identity.role === user.role && identity.id === user.id && identity.username === user.username) {
        sessions.delete(key);
        if (expires > Date.now()) revoked++;
      }
    }
    return revoked;
  }

  function requireUser(req, res, next) {
    req.blogUser = current(req);
    if (!req.blogUser) return fail(res, 401, "请先登录。");
    next();
  }

  function adminOnly(req, res, next) {
    requireUser(req, res, () => {
      if (req.blogUser.role !== "admin") return fail(res, 403, "此操作仅限管理员。");
      next();
    });
  }

  const login = legacy => async (req, res) => {
    const username = legacy ? "admin" : normalizeUsername(req.body?.username);
    const candidate = req.body?.password;
    const owner = username === "admin";
    const bucket = attempt(req, res, owner ? "admin" : "login", 10);
    if (!bucket) return;
    const pending = { username };
    pendingLogins.add(pending);
    try {
      let identity;
      if (owner) {
        if (!verifyAdmin) return fail(res, 503, "尚未启用管理员登录。");
        if (await verifyAdmin(candidate)) identity = administrator;
      } else {
        identity = await accounts.authenticate(username, candidate);
      }
      if (!identity || !pendingLogins.has(pending)) return fail(res, 401, "用户名或密码不正确。");
      bucket.count--;
      return signIn(req, res, identity, legacy);
    } finally {
      pendingLogins.delete(pending);
    }
  };

  const logout = legacy => (req, res) => {
    sessions.delete(token(req));
    res.clearCookie(name, options);
    return res.json(describe(null, legacy));
  };

  const router = express.Router();
  router.use(privateResponse, (req, res, next) => {
    if (req.method === "POST" && (req.get("X-Blog-Request") !== "1" || !req.is("application/json"))) {
      return fail(res, 403, "请通过本站登录或注册。");
    }
    next();
  }, express.json({ limit: "8kb", inflate: false }));
  router.get("/session", (req, res) => res.json(describe(current(req), false)));
  router.post("/login", login(false));
  router.post("/logout", logout(false));
  router.post("/logout-others", requireUser, (req, res) =>
    res.json({ revoked: revokeSessions(req.blogUser, token(req)) }));
  router.post("/password", requireUser, async (req, res) => {
    const user = req.blogUser;
    if (user.role !== "user") return fail(res, 403, "管理员密码由服务器配置管理。");
    const bucket = attempt(req, res, "password:" + user.id, 8);
    if (!bucket) return;
    const stillSignedIn = () => current(req) === user;
    await accounts.changePassword(user, req.body?.currentPassword, req.body?.newPassword, stillSignedIn);
    bucket.count--;
    const revoked = revokeSessions(user, token(req));
    if (!stillSignedIn()) return fail(res, 401, "密码已修改，请用新密码重新登录。");
    rotate(req, res, user);
    res.json({ revoked });
  });
  router.post("/register", async (req, res) => {
    if (!registrationEnabled) return fail(res, 403, "暂未开放注册。");
    if (!attempt(req, res, "signup", 10)) return;
    const identity = await accounts.register(req.body?.username, req.body?.password);
    return signIn(req, res, identity, false, 201);
  });

  router.get("/members", adminOnly, async (req, res) => {
    const members = await accounts.listMembers();
    if (current(req) !== req.blogUser) return fail(res, 401, "请重新登录。");
    const now = Date.now();
    const counts = new Map();
    for (const { identity, expires } of sessions.values()) {
      if (identity.role !== "user" || expires <= now) continue;
      counts.set(identity.id, (counts.get(identity.id) || 0) + 1);
    }
    res.json({ members: members.map(({ username, disabled, id }) => ({
      username, disabled, sessions: counts.get(id) || 0,
    })) });
  });
  router.post("/members/:username/status", adminOnly, async (req, res) => {
    const username = normalizeUsername(req.params.username);
    const disabled = req.body?.disabled;
    const user = await accounts.setDisabled(username, disabled, () => current(req) === req.blogUser);
    const revoked = disabled ? revokeSessions(user) : 0;
    res.json({ username, disabled, revoked });
  });
  router.post("/members/:username/logout", adminOnly, async (req, res) => {
    const username = normalizeUsername(req.params.username);
    if (!username || username === "admin") return fail(res, 400, "请指定普通成员。");
    const user = await accounts.find(username);
    if (!user) return fail(res, 404, "未找到该成员。");
    if (current(req) !== req.blogUser) return fail(res, 401, "请重新登录。");
    res.json({ revoked: revokeSessions(user) });
  });

  router.use((error, _req, res, next) => {
    if (error.code === "ACCOUNT_INPUT") return fail(res, error.status, error.message);
    next(error);
  });

  return {
    router, current, requireUser, adminOnly, adminLogin: login(true), adminLogout: logout(true),
    adminSession: (req, res) => res.json(describe(current(req), true)),
  };
}

module.exports = { createAuth, privateResponse };
