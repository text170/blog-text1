"use strict";

function xml(value) {
  return String(value)
    // XML 1.0 permits tabs, line breaks and supplementary Unicode characters.
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

function buildFeed(articles, baseUrl, { staticPages = false } = {}) {
  const site = new URL(baseUrl);
  if (!site.pathname.endsWith("/")) site.pathname += "/";
  const home = xml(site.origin + site.pathname);
  const self = `${home}feed.xml`;
  const recent = articles
    .filter(({ status = "published", visibility = "public" }) => status === "published" && visibility === "public")
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt))
    .slice(0, 30);
  // Both publishing paths use canonical UTC dates. Keep an empty feed cacheable.
  const updated = recent.map((article) => article.updatedAt).sort().at(-1) ?? new Date(0).toISOString();
  const entries = recent.map(({ id, title, summary, publishedAt, updatedAt, author = "admin" }) => {
    const url = `${home}articles/${xml(encodeURIComponent(id))}${staticPages ? "/" : ""}`;
    return `  <entry>
    <id>${url}</id>
    <title>${xml(title)}</title>
    <author><name>${xml(author)}</name></author>
    <link rel="alternate" href="${url}"/>
    <published>${xml(publishedAt)}</published>
    <updated>${xml(updatedAt)}</updated>
    <summary>${xml(summary)}</summary>
  </entry>
`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xml:lang="zh-CN">
  <id>${self}</id>
  <title>纸间 · Paper &amp; Pixels</title>
  <author><name>纸间</name></author>
  <link rel="self" href="${self}" type="application/atom+xml"/>
  <link rel="alternate" href="${home}"/>
  <updated>${xml(updated)}</updated>
${entries.join("")}</feed>
`;
}

module.exports = { buildFeed };
