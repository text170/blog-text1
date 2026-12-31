"use strict";

const ttl = 30_000;
const maxArticles = 4096;
const maxMedia = 16_384;

function publicArticle({ id, title, summary, publishedAt, updatedAt, mood, visibility = "public" }) {
  const row = { id, title, summary, publishedAt, updatedAt };
  if (mood) row.mood = mood;
  if (visibility !== "public") row.visibility = visibility;
  return row;
}

function buildIndex(articles, references) {
  const published = [];
  const restricted = [];
  const restrictedMedia = new Map();
  const admin = [];
  // A key is present for any reference, but only public references grant access.
  const media = new Map();
  for (const { body, ...article } of articles) {
    const live = article.status === "published";
    const visible = live && (article.visibility === undefined || article.visibility === "public");
    if (visible) published.push(publicArticle(article));
    else if (live) restricted.push(publicArticle(article));
    admin.push(article);
    for (const key of references(body)) {
      if (visible || !media.has(key)) media.set(key, visible);
      if (live && !visible && restrictedMedia.get(key) !== "friends") {
        restrictedMedia.set(key, article.visibility === "friends" ? "friends" : "private");
      }
    }
  }
  published.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  admin.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { published, restricted, restrictedMedia, admin, media };
}

function createArticleIndex(store, references, now = Date.now) {
  let version = 0;
  let cached;
  let loading;

  function isCurrent(index) {
    return index.version === version && index.expiresAt > now();
  }

  function invalidate() {
    version++;
    cached = loading = undefined;
  }

  async function load(startedAtVersion) {
    const articles = await store.list();
    // A save overtook this listing. Its readers must join the new listing too.
    if (version !== startedAtVersion) return read();
    const index = { ...buildIndex(articles, references), version, expiresAt: now() + ttl };
    // Always return the complete result, including references beyond the limits.
    if (index.admin.length <= maxArticles && index.media.size <= maxMedia) {
      cached = index;
    }
    return index;
  }

  async function read() {
    if (cached && isCurrent(cached)) return cached;
    cached = undefined;
    if (!loading) {
      const current = version;
      loading = load(current).finally(() => {
        if (version === current) loading = undefined;
      });
    }
    return loading;
  }

  return { read, invalidate, isCurrent };
}

module.exports = { createArticleIndex, publicArticle };
