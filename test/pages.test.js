const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const articles = require("../src/demo-articles");
const { exportPages } = require("../scripts/build-pages");
const { stagePages } = require("../scripts/stage-pages");
const { createStorage } = require("../src/storage");
const { createAttachmentStore } = require("../src/attachments");

test("GitHub Pages export includes public deep links only and uses relative paths", async (t) => {
  const out = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-pages-"));
  t.after(() => fs.rm(out, { recursive: true, force: true }));
  await exportPages(out, { contentDir: path.join(out, "missing-content") });
  const home = await fs.readFile(path.join(out, "index.html"), "utf8");
  const feed = await fs.readFile(path.join(out, "feed.xml"), "utf8");
  assert.ok(home.includes('href="./feed.xml"'));
  assert.ok(home.includes('href="./styles.css"'));
  assert.ok(home.includes('src="./reading-list.js"'));
  assert.ok(home.includes('<template id="static-blog">'));
  assert.ok(!home.includes('class="nav-admin"'));
  assert.ok(!home.includes('class="nav-account"'));
  assert.ok(!home.includes('class="nav-storage"'));
  assert.ok(!home.includes('class="nav-moods"'));
  const expected = articles.filter((article) => article.status === "published")
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
  assert.deepEqual((await fs.readdir(path.join(out, "articles"))).sort(), expected.map(({ id }) => id).sort());
  const fallback = home.split('<template id="static-blog">')[0];
  const items = [...fallback.matchAll(/<li class="entry">(.*?)<\/li>/gs)].map((match) => match[1]);
  assert.equal(items.length, expected.length);
  for (const [index, { id, title, publishedAt }] of expected.entries()) {
    assert.ok(items[index].includes(`href="articles/${id}/"`));
    assert.ok(items[index].includes(title));
    assert.ok(items[index].includes(`datetime="${publishedAt}"`));
    assert.ok(items[index].includes("作者 admin"));
    const page = await fs.readFile(path.join(out, "articles", id, "index.html"), "utf8");
    assert.equal(staticData(page).article.author, "admin");
    assert.ok(page.split('<template id="static-blog">')[0].includes("作者 admin"));
    const link = article => article && { id: article.id, title: article.title };
    const { adjacent } = staticData(page);
    assert.deepEqual(adjacent.older, link(expected[index + 1]));
    assert.deepEqual(adjacent.newer, link(expected[index - 1]));
    assert.ok(page.includes('src="../../app.js"'));
    assert.ok(page.includes('src="../../reading-list.js"'));
    assert.ok(page.includes(`datetime="${publishedAt}"`));
    assert.doesNotMatch(page, /class="nav-(admin|storage|moods)"/);
    assert.ok(page.includes('href="../../feed.xml"'));
    assert.ok(feed.includes(`href="https://text170.github.io/blog-text1/articles/${id}/"`));
    assert.ok(page.includes(title));
  }
  for (const draft of articles.filter((article) => article.status === "draft")) {
    assert.ok(!home.includes(draft.title));
    assert.ok(!feed.includes(draft.id));
  }
  assert.deepEqual((await fs.readdir(out)).sort(), [".nojekyll", "app.js", "art", "articles", "feed.xml", "fonts", "index.html", "reading-list.js", "styles.css"]);
  assert.ok(home.includes('href="./art/mark.svg"'));
  assert.deepEqual(await fs.readdir(path.join(out, "art")), ["mark.svg"]);
});

test("GitHub Pages ships the complete webfont and attribution beside the stylesheet", async (t) => {
  const out = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-pages-"));
  t.after(() => fs.rm(out, { recursive: true, force: true }));
  await exportPages(out, { contentDir: path.join(out, "missing-content") });
  const css = await fs.readFile(path.join(out, "styles.css"), "utf8");
  assert.ok(css.includes('"HuiwenFirst", "HuWenMingChaoTi"'));
  const first = await fs.readFile(path.join(out, "fonts", "HuiwenFirst.woff2"));
  assert.equal(first.toString("ascii", 0, 4), "wOF2");
  assert.ok(first.length < 400000);
  assert.ok(css.includes('url("./fonts/HuWenMingChaoTi.woff2")'));
  const font = await fs.readFile(path.join(out, "fonts", "HuWenMingChaoTi.woff2"));
  assert.equal(font.toString("ascii", 0, 4), "wOF2");
  assert.deepEqual(font, await fs.readFile(path.join("public", "fonts", "HuWenMingChaoTi.woff2")));
  const notice = await fs.readFile(path.join(out, "fonts", "NOTICE.txt"), "utf8");
  assert.ok(notice.includes("Public Domain"));
});

const missingKey = "99999999-9999-4999-8999-999999999999.png";
const articlesByStatus = (status) => articles.find((article) => article.status === status);

function staticData(page) {
  const encoded = /<template id="static-blog">(.*)<[/]template>/.exec(page)[1];
  return JSON.parse(encoded.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
}

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-pages-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const env = { BLOG_STORAGE: "local", BLOG_DATA_DIR: path.join(temp, "runtime"), BLOG_DEMO_CONTENT: "false" };
  return { env, contentDir: path.join(temp, "snapshots"), out: path.join(temp, "output"), store: await createStorage(env) };
}

test("stage selects one published article and Pages deploys only its rendered attachment references", async (t) => {
  const { env, contentDir, out, store } = await fixture(t);
  const attachments = createAttachmentStore(env);
  const imgBytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aHBQAAAAASUVORK5CYII=", "base64");
  const pdfBytes = Buffer.from("%PDF-1.4\n%%EOF\n");
  const image = await attachments.save({ name: "runtime-private-name.png", extension: "png", type: "image/png", size: imgBytes.length }, imgBytes);
  const pdf = await attachments.save({ name: "notes.pdf", extension: "pdf", type: "application/pdf", size: pdfBytes.length }, pdfBytes);
  const orphan = await attachments.save({ name: "orphan.png", extension: "png", type: "image/png", size: imgBytes.length }, imgBytes);
  const inline = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const article = {
    ...articlesByStatus("published"),
    title: "Versioned <title>",
    body: [
      `![an image](/media/${image.key})`,
      `![embedded image](${inline})`,
      `![outside image](https://example.com/picture.webp)`,
      `[Download notes](/media/${pdf.key})`,
      `[Same file](/media/${pdf.key})`,
      "`![not an image](/media/" + orphan.key + ")`",
      `<!-- <img src="/media/${missingKey}"> -->`,
    ].join("\n\n"),
    internalNote: "runtime-private-article-note",
  };
  const other = { ...articles.filter((item) => item.status === "published")[1], title: "OTHER RUNTIME ARTICLE" };
  await store.save(article);
  await store.save(other);
  await store.save({ ...articlesByStatus("draft"), title: "RUNTIME DRAFT" });
  assert.deepEqual(await stagePages(article.id, { env, contentDir }), { id: article.id, attachments: [image.key, pdf.key] });
  assert.deepEqual(await fs.readdir(path.join(contentDir, "articles")), [`${article.id}.json`]);
  const staged = JSON.parse(await fs.readFile(path.join(contentDir, "articles", `${article.id}.json`), "utf8"));
  assert.deepEqual(Object.keys(staged).sort(), ["author", "body", "id", "publishedAt", "status", "summary", "title", "updatedAt"]);
  assert.equal(staged.author, "admin");
  assert.equal(staged.body, article.body);
  assert.deepEqual((await fs.readdir(path.join(contentDir, "media"))).sort(), [image.key, pdf.key].sort());
  await stagePages(article.id, { env, contentDir }); // Existing identical attachments can be shared/reused.
  await fs.writeFile(path.join(contentDir, "media", orphan.key), imgBytes);
  await fs.writeFile(path.join(contentDir, "media", "private.txt"), "not approved");
  await fs.writeFile(path.join(contentDir, "articles", "private.json"), "not an approved snapshot");

  await exportPages(out, { contentDir });
  assert.deepEqual((await fs.readdir(path.join(out, "media"))).sort(), [image.key, pdf.key].sort());
  assert.deepEqual(await fs.readFile(path.join(out, "media", image.key)), imgBytes);
  assert.deepEqual(await fs.readFile(path.join(out, "media", pdf.key)), pdfBytes);
  const home = await fs.readFile(path.join(out, "index.html"), "utf8");
  assert.equal(staticData(home).articles.find(({ id }) => id === article.id).title, article.title);
  assert.ok(!home.includes(articlesByStatus("published").title));
  assert.ok(!home.includes(other.title));
  assert.ok(!home.includes("RUNTIME DRAFT"));
  const page = await fs.readFile(path.join(out, "articles", article.id, "index.html"), "utf8");
  const fallback = page.split('<template id="static-blog">')[0];
  const data = staticData(page).article;
  assert.ok(fallback.includes(`src="../../media/${image.key}"`));
  assert.ok(fallback.includes(`src="${inline}"`));
  assert.equal(page.split(inline).length, 2, "inline images are sent only once");
  assert.ok(fallback.includes(`src="https://example.com/picture.webp"`));
  assert.ok(fallback.includes(`href="../../media/${pdf.key}"`));
  assert.ok(!fallback.includes(`src="/media/`));
  assert.ok(!fallback.includes(`href="/media/`));
  assert.deepEqual(Object.keys(data).sort(), ["author", "id", "publishedAt", "summary", "title", "updatedAt"]);
  assert.ok(!page.includes("runtime-private-"));
});

test("Pages publishes the member byline and only the author's own attachments", async (t) => {
  const { env, contentDir, out, store } = await fixture(t);
  const authorId = "1ce4aae4-f639-4049-9509-4442166006a7";
  const author = "读者甲";
  const pdf = Buffer.from("%PDF-1.4\n%%EOF\n");
  const info = { name: "notes.pdf", extension: "pdf", type: "application/pdf", size: pdf.length };
  const adminFile = await createAttachmentStore(env).save(info, pdf);
  const ownFile = await createAttachmentStore(env, authorId).save(info, pdf);
  const article = { ...articlesByStatus("published"), author, authorId };
  await store.save({ ...article, body: `[PDF](/media/${adminFile.key})` });
  await assert.rejects(stagePages(article.id, { env, contentDir }), /Missing or invalid local attachment/);
  await store.save({ ...article, body: `[PDF](/media/${ownFile.key})` });
  await stagePages(article.id, { env, contentDir });
  const staged = await fs.readFile(path.join(contentDir, "articles", article.id + ".json"), "utf8");
  assert.equal(JSON.parse(staged).author, author);
  await exportPages(out, { contentDir });
  const home = await fs.readFile(path.join(out, "index.html"), "utf8");
  const page = await fs.readFile(path.join(out, "articles", article.id, "index.html"), "utf8");
  const feed = await fs.readFile(path.join(out, "feed.xml"), "utf8");
  assert.deepEqual(await fs.readdir(path.join(out, "media")), [ownFile.key]);
  assert.equal(staticData(home).articles.find(({ id }) => id === article.id).author, author);
  assert.equal(staticData(page).article.author, author);
  for (const html of [home, page]) {
    assert.ok(html.split('<template id="static-blog">')[0].includes("作者 " + author));
  }
  assert.ok(feed.includes(`<author><name>${author}</name></author>`));
  for (const text of [staged, home, page, feed]) {
    assert.ok(!text.includes(authorId) && !text.includes("authorId"));
  }
});

test("stage rejects drafts, missing attachments, and remote storage before writing a snapshot", async (t) => {
  const { env, contentDir, store } = await fixture(t);
  const draft = articlesByStatus("draft");
  const article = { ...articlesByStatus("published"), body: `![Missing](/media/${missingKey})` };
  await store.save(draft);
  await store.save(article);
  await assert.rejects(stagePages(draft.id, { env, contentDir }), /Not a published local article/);
  await assert.rejects(stagePages(article.id, { env, contentDir }), /Missing or invalid local attachment/);
  await assert.rejects(stagePages(article.id, { env: { BLOG_STORAGE: "cos" }, contentDir }), /requires BLOG_STORAGE=local/);
  for (const visibility of ["friends", "private"]) {
    await store.save({ ...article, visibility, body: "not for public export" });
    await assert.rejects(stagePages(article.id, { env, contentDir }), /Not a published local article/);
  }
  await assert.rejects(fs.stat(contentDir), { code: "ENOENT" });
});

test("Pages honors draft overrides and rejects malformed snapshots or missing versioned media", async (t) => {
  const { contentDir, out } = await fixture(t);
  const directory = path.join(contentDir, "articles");
  await fs.mkdir(directory, { recursive: true });
  const demo = articlesByStatus("published");
  const file = path.join(directory, `${demo.id}.json`);
  await fs.writeFile(file, JSON.stringify({ ...demo, status: "draft" }));
  await exportPages(out, { contentDir });
  assert.ok(!staticData(await fs.readFile(path.join(out, "index.html"), "utf8")).articles.some(({ id }) => id === demo.id));
  await fs.writeFile(file, JSON.stringify({ ...demo, id: articlesByStatus("draft").id }));
  await assert.rejects(exportPages(out, { contentDir }), /Invalid Pages article/);
  for (const author of [null, "admin ", "ＡＤＭＩＮ", "<script>"]) {
    await fs.writeFile(file, JSON.stringify({ ...demo, author }));
    await assert.rejects(exportPages(out, { contentDir }), /Invalid Pages article/);
  }
  await fs.writeFile(file, JSON.stringify({ ...demo, body: `[Missing](/media/${missingKey})` }));
  await fs.mkdir(path.join(contentDir, "media"));
  await assert.rejects(exportPages(out, { contentDir }), /Missing or non-regular Pages attachment/);
});
