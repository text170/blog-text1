const { test } = require("node:test");
const assert = require("node:assert/strict");
const { buildFeed } = require("../src/feed");

const site = "https://journal.example";
const article = {
  id: "29e7c1d3-ab88-49ea-a278-44642cd456ff",
  title: "雨后",
  summary: "街头散步",
  publishedAt: "2025-04-01T10:00:00.000Z",
  updatedAt: "2025-04-03T09:00:00.000Z",
};

test("Atom links to the dynamic article and safely includes only public text", () => {
  const feed = buildFeed([{
    ...article,
    title: '雨后 <&> "树"\u0000\u001f🌱\ud800',
    summary: "一\ufffe\uffff\t二\n</summary><script>'三'</script>",
    body: "private body",
  }], site);
  const url = `${site}/articles/${article.id}`;
  assert.ok(feed.startsWith('<?xml version="1.0" encoding="UTF-8"?>'));
  assert.ok(feed.includes('<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="zh-CN">'));
  assert.ok(feed.includes(`<id>${url}</id>`));
  assert.ok(feed.includes(`<link rel="alternate" href="${url}"/>`));
  assert.ok(feed.includes("<title>雨后 &lt;&amp;&gt; &quot;树&quot;🌱</title>"));
  assert.ok(feed.includes("<summary>一\t二\n&lt;/summary&gt;&lt;script&gt;&apos;三&apos;&lt;/script&gt;</summary>"));
  assert.ok(feed.includes(`<published>${article.publishedAt}</published>`));
  assert.ok(feed.includes("<author><name>admin</name></author>"));
  assert.ok(!feed.includes("private body"));
});

test("Atom gives each public entry its own author without exposing account IDs or restricted posts", () => {
  const feed = buildFeed([
    { ...article, author: "读者甲", authorId: "private-account-id" },
    { ...article, id: "second", author: "A<&B>" },
    { ...article, visibility: "friends", author: "hidden-friends" },
    { ...article, visibility: "private", author: "hidden-private" },
  ], site);
  const entries = feed.split("<entry>").slice(1);
  assert.equal(entries.length, 2);
  assert.ok(entries[0].includes("<author><name>读者甲</name></author>"));
  assert.ok(entries[1].includes("<author><name>A&lt;&amp;B&gt;</name></author>"));
  assert.doesNotMatch(feed, /private-account-id|hidden-/);
});

test("Pages preserves the repository subpath for home, feed and directory links", () => {
  const base = `${site}/paper&pixels`;
  const feed = buildFeed([article], base, { staticPages: true });
  assert.equal(feed, buildFeed([article], `${base}/`, { staticPages: true }));
  const root = `${site}/paper&amp;pixels/`;
  assert.ok(feed.includes(`rel="self" href="${root}feed.xml"`));
  assert.ok(feed.includes(`rel="alternate" href="${root}"`));
  assert.ok(feed.includes(`href="${root}articles/${article.id}/"`));
});

test("Atom lists the latest 30 publications, with feed time tracking edits to older entries", () => {
  const articles = Array.from({ length: 31 }, (_, i) => {
    const publishedAt = new Date(Date.UTC(2025, 0, i + 1)).toISOString();
    return { ...article, id: String(i + 1), publishedAt, updatedAt: publishedAt };
  });
  articles[1].updatedAt = article.updatedAt;
  articles.push({ ...article, status: "draft", title: "private draft" });
  const feed = buildFeed(articles, site);
  assert.ok(!feed.includes("private draft"));
  assert.equal(feed.match(/<updated>(.*?)<\/updated>/)[1], article.updatedAt);
  const ids = Array.from(feed.matchAll(/<id>[^<]+\/articles\/(\d+)<\/id>/g), (match) => Number(match[1]));
  assert.deepEqual(ids, Array.from({ length: 30 }, (_, i) => 31 - i));
  assert.equal(articles[0].id, "1");
});

test("An empty feed has stable metadata even if drafts exist", () => {
  const feed = buildFeed([], site);
  assert.equal(feed, buildFeed([{ ...article, status: "draft", publishedAt: null }], site));
  assert.ok(feed.includes(`<id>${site}/feed.xml</id>`));
  assert.ok(feed.includes("<author><name>纸间</name></author>"));
  assert.ok(feed.includes("<updated>1970-01-01T00:00:00.000Z</updated>"));
  assert.ok(!feed.includes("<entry>"));
});
