const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const articles = require("../src/demo-articles");
const { exportPages } = require("../scripts/build-pages");

test("GitHub Pages export includes public deep links only and uses relative paths", async (t) => {
  const out = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-pages-"));
  t.after(() => fs.rm(out, { recursive: true, force: true }));
  await exportPages(out);
  const home = await fs.readFile(path.join(out, "index.html"), "utf8");
  assert.ok(home.includes('href="./styles.css"'));
  assert.ok(home.includes('<template id="static-blog">'));
  assert.ok(!home.includes('class="nav-admin"'));
  const expected = articles.filter((article) => article.status === "published");
  assert.deepEqual((await fs.readdir(path.join(out, "articles"))).sort(), expected.map(({ id }) => id).sort());
  for (const { id, title } of expected) {
    assert.ok(home.includes(`href="articles/${id}/"`));
    const page = await fs.readFile(path.join(out, "articles", id, "index.html"), "utf8");
    assert.ok(page.includes('src="../../app.js"'));
    assert.ok(page.includes(title));
  }
  for (const draft of articles.filter((article) => article.status === "draft")) {
    assert.ok(!home.includes(draft.title));
  }
  assert.deepEqual((await fs.readdir(out)).sort(), [".nojekyll", "app.js", "articles", "fonts", "index.html", "styles.css"]);
});

test("GitHub Pages ships the complete webfont and attribution beside the stylesheet", async (t) => {
  const out = await fs.mkdtemp(path.join(process.cwd(), ".blog-test-pages-"));
  t.after(() => fs.rm(out, { recursive: true, force: true }));
  await exportPages(out);
  const css = await fs.readFile(path.join(out, "styles.css"), "utf8");
  assert.ok(css.includes('url("./fonts/HuWenMingChaoTi.woff2")'));
  const font = await fs.readFile(path.join(out, "fonts", "HuWenMingChaoTi.woff2"));
  assert.equal(font.toString("ascii", 0, 4), "wOF2");
  assert.deepEqual(font, await fs.readFile(path.join("public", "fonts", "HuWenMingChaoTi.woff2")));
  const notice = await fs.readFile(path.join(out, "fonts", "NOTICE.txt"), "utf8");
  assert.ok(notice.includes("Public Domain"));
});
