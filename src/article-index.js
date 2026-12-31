"use strict";

const ttl = 30_000;
const maxArticles = 4096;
const maxMedia = 16_384;

// Articles written before member publishing belonged to the original administrator.
function withAuthor(article) {
  return article && article.authorId === undefined && article.author === undefined
    ? { ...article, author: "admin", authorId: "admin" } : article;
}

function publicArticle({ id, title, summary, publishedAt, updatedAt, author = "admin", mood, visibility = "public" }) {
  const row = { id, title, summary, publishedAt, updatedAt, author };
  if (mood) row.mood = mood;
  if (visibility !== "public") row.visibility = visibility;
  return row;
}

function buildIndex(articles, references) {
  const published = [];
  const restricted = [];
  const mediaAccess = new Map();
  const admin = [];
  // A key is present for any reference, but only public references grant access.
  const media = new Map();
  for (const record of articles) {
    const { body, ...article } = withAuthor(record);
    const live = article.status === "published";
    const visible = live && (article.visibility === undefined || article.visibility === "public");
    if (visible) published.push(publicArticle(article));
    else if (live) restricted.push(article);
    admin.push(article);
    for (const key of references(body)) {
      if (visible || !media.has(key)) media.set(key, visible);
      // Each key belongs to one author. Use the broadest published audience for that key.
      if (!live) continue;
      const prior = mediaAccess.get(key);
      if (!prior || visible || (prior.visibility === "private" && article.visibility === "friends")) {
        mediaAccess.set(key, article);
      }
    }
  }
  published.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  admin.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { published, restricted, mediaAccess, admin, media };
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

module.exports = { createArticleIndex, publicArticle, withAuthor };
