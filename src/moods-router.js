"use strict";

const express = require("express");
const { marked } = require("marked");
const sanitize = require("sanitize-html");
const { createMoodStore, moods, serializeMood } = require("./moods");

const fail = (res, status, error) => res.status(status).json({ error });

function ownerOf(user) {
  if (user?.role === "admin") return "admin";
  if (user?.role === "user" && user.id !== "admin") return user.id;
  return null;
}

function createMoodRouter(env, social) {
  const store = createMoodStore(env);
  const router = express.Router();
  router.use((req, res, next) => {
    req.moodOwner = ownerOf(req.blogUser);
    if (!req.moodOwner) return fail(res, 403, "无法识别当前账号。");
    if (["GET", "HEAD"].includes(req.method)) return next();
    if (req.get("X-Blog-Request") !== "1" || !req.is("application/json")) {
      return fail(res, 403, "请通过心情手记提交。");
    }
    next();
  }, express.json({ limit: "36kb", inflate: false }), (req, res, next) => {
    // Another tab can change the session midway through composing a note.
    if ([req.body?.account, req.query.account].some(account => account !== undefined && account !== req.blogUser.username)) {
      return fail(res, 409, "登录账号已切换，请重新打开手记。");
    }
    next();
  });

  async function journal(owner) {
    const [profile, entries] = await Promise.all([store.getProfile(owner), store.list(owner)]);
    return { profile, entries };
  }
  router.get("/", async (req, res) => {
    res.json({ account: req.blogUser.username, moods, ...await journal(req.moodOwner) });
  });
  router.get("/friends/:username", async (req, res) => {
    const friend = await social.friend(req.blogUser, req.params.username);
    const owner = ownerOf(friend);
    if (!owner) return fail(res, 403, "仅好友可以查看分享的手记。");
    const { profile, entries } = await journal(owner);
    // A friendship can be removed while the journal is being read.
    if (ownerOf(await social.friend(req.blogUser, friend.username)) !== owner) {
      return fail(res, 403, "仅好友可以查看分享的手记。");
    }
    res.json({
      account: friend.username,
      profile: profile?.visibility === "friends" ? profile : null,
      entries: entries.filter(entry => entry.visibility === "friends"),
    });
  });
  router.get("/:id/download", async (req, res) => {
    const entry = await store.get(req.moodOwner, req.params.id);
    if (!entry) return fail(res, 404, "未找到这条手记。");
    res.attachment("mood-" + entry.id + ".md").type("text/markdown").send(serializeMood(entry));
  });
  router.post("/preview", (req, res) => {
    const body = req.body?.body;
    if (typeof body !== "string" || body.length > 5000) return fail(res, 400, "手记最多 5000 个字符。");
    // Private previews must not fetch third-party images or activate embedded links.
    const html = sanitize(marked.parse(body), {
      allowedTags: ["p", "em", "strong", "del", "br", "hr", "pre", "code", "blockquote",
        "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td"],
      allowedAttributes: {},
    });
    res.json({ html });
  });
  async function save(req, res) {
    const { mood, body, visibility, updatedAt } = req.body ?? {};
    const entry = await store.save(req.moodOwner, { mood, body, visibility }, req.params.id, updatedAt);
    res.status(req.params.id ? 200 : 201).json({ entry });
  }
  router.post("/", save);
  router.put("/profile", async (req, res) => {
    const profile = await store.setProfile(req.moodOwner, req.body);
    res.json({ profile });
  });
  router.put("/:id", save);
  router.delete("/:id", async (req, res) => {
    await store.remove(req.moodOwner, req.params.id, req.body?.updatedAt);
    res.json({ deleted: true });
  });

  router.use((err, _req, res, next) => {
    if (err.status === 409) return fail(res, 409, "手记已在其他窗口更新。请保留你的修改，再刷新页面。");
    if (err.status === 404) return fail(res, 404, "未找到这条手记。");
    if (err.status === 400) return fail(res, 400, "请检查心情、可见范围、内容长度和手记版本。");
    next(err);
  });
  return router;
}

module.exports = { createMoodRouter };
