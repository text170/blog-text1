const fs = require("node:fs/promises");
const path = require("node:path");
const demoArticles = require("../src/demo-articles");
const { renderMarkdown, publicArticle } = require("../src/server");
const { normalizeUsername } = require("../src/accounts");
const { moods } = require("../src/moods");
const { attachmentKey } = require("../src/attachments");
const { buildFeed } = require("../src/feed");

const root = path.join(__dirname, "..");
const assets = path.join(root, "public");
const snapshotDirectory = path.join(root, "pages-content");
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const isArticleId = (value) => typeof value === "string" && value.length === 36 && uuid.test(value);
const escapeHtml = (text) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const isCanonicalDate = (value) => typeof value === "string" && value.length === 24
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

async function lstatIfExists(filename) {
  try {
    return await fs.lstat(filename);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return null;
  }
}

async function snapshotDirExists(directory) {
  const stat = await lstatIfExists(directory);
  if (stat && !stat.isDirectory()) throw new Error(`Not a regular Pages snapshot directory: ${directory}`);
  return Boolean(stat);
}

function validateArticle(source, expectedId) {
  if (!source || typeof source !== "object" || Array.isArray(source)) {
    throw new Error(`Invalid Pages article: ${expectedId}`);
  }
  const { id, title, summary, body, status, publishedAt, updatedAt, author = "admin" } = source;
  if (!isArticleId(id) || id !== expectedId
    || typeof author !== "string" || normalizeUsername(author) !== author
    || (source.visibility !== undefined && source.visibility !== "public")
    || (source.mood !== undefined && source.mood !== "" && !moods.includes(source.mood))
    || typeof title !== "string" || !title.trim() || title.length > 120
    || typeof summary !== "string" || summary.length > 300
    || typeof body !== "string" || body.length > 50_000
    || !["published", "draft"].includes(status)
    || !isCanonicalDate(updatedAt)
    || (status === "published" && (!body.trim() || !isCanonicalDate(publishedAt)))
    || (status === "draft" && publishedAt !== null && !isCanonicalDate(publishedAt))) {
    throw new Error(`Invalid Pages article: ${expectedId}`);
  }
  return { id, author, title, summary, body, status, publishedAt, updatedAt, ...(source.mood ? { mood: source.mood } : {}) };
}

function renderArticle(article) {
  const keys = new Set();
  const html = renderMarkdown(article.body, {
    mediaUrl(key) {
      if (typeof key !== "string" || key.match(attachmentKey)?.[0] !== key) return null;
      keys.add(key);
      return `../../media/${key}`;
    },
  });
  return { html, keys };
}

async function collectArticles(contentDir) {
  const articles = new Map(demoArticles.map((article) => [article.id, validateArticle(article, article.id)]));
  const directory = path.join(contentDir, "articles");
  if (await snapshotDirExists(contentDir) && await snapshotDirExists(directory)) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (!entry.name.endsWith(".json")) continue;
      const id = entry.name.slice(0, -5);
      if (!isArticleId(id)) continue;
      if (!entry.isFile()) throw new Error(`Not a regular Pages article file: ${entry.name}`);
      let source;
      try {
        source = JSON.parse(await fs.readFile(path.join(directory, entry.name), "utf8"));
      } catch (error) {
        if (!(error instanceof SyntaxError)) throw error;
        throw new Error(`Invalid Pages article JSON: ${id}`);
      }
      articles.set(id, validateArticle(source, id));
    }
  }
  return [...articles.values()].filter(({ status }) => status === "published")
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

const dates = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeZone: "Asia/Shanghai" });

function byline({ author, publishedAt }, className) {
  const date = dates.format(new Date(publishedAt));
  return `<div class="${className}"><time datetime="${publishedAt}">${date}</time> <span class="article-author">作者 ${escapeHtml(author)}</span></div>`;
}

function staticArchive(articles) {
  const items = articles.map(article => `
    <li class="entry"><a href="articles/${article.id}/">
      ${byline(article, "entry-meta")}
      <div class="entry-copy"><h3>${escapeHtml(article.title)}</h3>${article.summary ? `<p>${escapeHtml(article.summary)}</p>` : ""}</div>
    </a></li>`);
  return `<section class="archive" id="articles">
    <div class="section-head"><div class="archive-heading"><h1>最新文章</h1></div></div>
    <ul class="entries">${items.join("")}</ul>
  </section>`;
}

function staticPage(template, data, base) {
  const title = data.article ? `${data.article.title} · 纸间` : "纸间 · Paper & Pixels";
  // The HTML is already present in the document, including any embedded images.
  const payload = escapeHtml(JSON.stringify(data.article ? { article: publicArticle(data.article), adjacent: data.adjacent } : data));
  const fallback = data.article
    ? `<article class="reading-page">
        <a class="back-link" href="../../#articles">← 返回文章列表</a>
        <header class="article-head">${byline(data.article, "article-meta")}<h1>${escapeHtml(data.article.title)}</h1></header>
        <div class="prose">${data.article.html}</div>
      </article>`
    : staticArchive(data.articles);
  return template
    .replace(/^[^\S\r\n]*<a class="nav-(?:admin|account|storage|moods)"[^\r\n]+\r?\n/gm, "")
    .replaceAll(/(href|src)="\/(?!\/)/g, (_, attr) => `${attr}="${base}`)
    .replace(/<title>.*?<\/title>/, () => `<title>${escapeHtml(title)}</title>`)
    .replace(/<noscript>.*?<[/]noscript>/, () => fallback)
    .replace("</body>", () => `  <template id="static-blog">${payload}</template>\n</body>`);
}

async function exportPages(directory, { contentDir = snapshotDirectory, baseUrl = "https://text170.github.io/blog-text1/" } = {}) {
  const template = await fs.readFile(path.join(assets, "index.html"), "utf8");
  // Only versioned content is eligible: never read runtime data, .env, or COS.
  const articles = await collectArticles(contentDir);
  const media = new Set();
  const link = article => article && { id: article.id, title: article.title };
  const pages = articles.map((article, index) => {
    const { html, keys } = renderArticle(article);
    for (const key of keys) media.add(key);
    const adjacent = { older: link(articles[index + 1]), newer: link(articles[index - 1]) };
    return { article: { ...publicArticle(article), html }, adjacent };
  });
  const mediaSource = path.join(contentDir, "media");
  if (media.size) {
    if (!(await snapshotDirExists(mediaSource))) throw new Error("Missing Pages snapshot media directory");
    for (const key of media) {
      if (!(await lstatIfExists(path.join(mediaSource, key)))?.isFile()) {
        throw new Error(`Missing or non-regular Pages attachment: ${key}`);
      }
    }
  }
  await fs.mkdir(directory, { recursive: true });
  await fs.mkdir(path.join(directory, "fonts"), { recursive: true });
  await fs.mkdir(path.join(directory, "art"), { recursive: true });
  for (const name of [
    "styles.css", "app.js", "reading-list.js", "fonts/HuiwenFirst.woff2", "fonts/HuWenMingChaoTi.woff2", "fonts/NOTICE.txt",
    "art/mark.svg",
  ]) {
    await fs.copyFile(path.join(assets, name), path.join(directory, name));
  }
  await fs.writeFile(path.join(directory, ".nojekyll"), "");
  await fs.writeFile(path.join(directory, "feed.xml"), buildFeed(articles, baseUrl, { staticPages: true }));
  await fs.writeFile(path.join(directory, "index.html"), staticPage(template, { articles: articles.map(publicArticle) }, "./"));
  if (media.size) {
    const mediaOutput = path.join(directory, "media");
    await fs.mkdir(mediaOutput, { recursive: true });
    for (const key of media) await fs.copyFile(path.join(mediaSource, key), path.join(mediaOutput, key));
  }
  for (const data of pages) {
    const folder = path.join(directory, "articles", data.article.id);
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "index.html"), staticPage(template, data, "../../"));
  }
}

async function main() {
  const directory = path.join(await fs.realpath(root), "dist-pages");
  const marker = path.join(directory, ".paper-pages-output");
  const existing = await fs.lstat(directory).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (existing) {
    if (!existing.isDirectory() || !(await fs.lstat(marker).catch(() => null))?.isFile()) {
      throw new Error("Refusing to overwrite a directory not created by build:pages");
    }
    await fs.rm(directory, { recursive: true });
  }
  await fs.mkdir(directory);
  await fs.writeFile(marker, "Generated by build:pages\n");
  await exportPages(directory, { baseUrl: process.env.PAGES_BASE_URL });
  console.log(`GitHub Pages output: ${directory}`);
}

if (require.main === module) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { exportPages, isArticleId, lstatIfExists, renderArticle, snapshotDirectory, snapshotDirExists, validateArticle };
