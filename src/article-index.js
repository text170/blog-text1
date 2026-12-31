"use strict";

const ttl = 30_000;
const maxArticles = 4096;
const maxMedia = 16_384;

function publicArticle({ id, title, summary, publishedAt, updatedAt }) {
  return { id, title, summary, publishedAt, updatedAt };
}

function buildIndex(articles, references, version) {
  const published = [];
  const admin = [];
  // A key is present for any reference, but only public references grant access.
  const media = new Map();
  for (const { body, ...article } of articles) {
    const visible = article.status === "published";
    if (visible) published.push(publicArticle(article));
    admin.push(article);
    for (const key of references(body)) {
      if (visible || !media.has(key)) media.set(key, visible);
    }
  }
  published.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  admin.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return { published, admin, media, version };
}

function createArticleIndex(store, references, now = Date.now) {
  let version = 0;
  let cached;
  let loading;

  function invalidate() {
    version++;
    cached = loading = undefined;
  }

  async function load(startedAtVersion) {
    const articles = await store.list();
    // A save overtook this listing. Its readers must join the new listing too.
    if (version !== startedAtVersion) return read();
    const index = buildIndex(articles, references, version);
    // Always return the complete result, including references beyond the limits.
    if (index.admin.length <= maxArticles && index.media.size <= maxMedia) {
      cached = { index, expiresAt: now() + ttl };
    }
    return index;
  }

  async function read() {
    if (cached && cached.expiresAt > now()) return cached.index;
    cached = undefined;
    if (!loading) {
      const current = version;
      loading = load(current).finally(() => {
        if (version === current) loading = undefined;
      });
    }
    return loading;
  }

  return { read, invalidate, isCurrent: (index) => index.version === version };
}

module.exports = { createArticleIndex, publicArticle };
