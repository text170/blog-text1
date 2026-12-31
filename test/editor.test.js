const test = require("node:test");
const assert = require("node:assert/strict");
const { renderMarkdown } = require("../src/server");
const { parseVisual, serializer, pictureAttributes } = require("../src/editor/markdown");
const { validInlineImage, inlineImageLimit } = require("../src/image-source");

const tiny = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

test("visual Markdown keeps formatting, safe pictures, and document structure", () => {
  const body = `## 标题\n\n**粗体**、*斜体*、~~删除线~~、\`代码\`\n\n> 引用\n\n- 要点\n\n![小图](${tiny})\n\n[原文](https://example.com)`;
  const doc = parseVisual(body);
  assert.ok(doc);
  const result = serializer.serialize(doc);
  assert.ok(parseVisual(result).eq(doc));
  assert.match(renderMarkdown(result), /<h2>标题<\/h2>/);
  assert.match(renderMarkdown(result), /<del>删除线<\/del>/);
  assert.match(renderMarkdown(result), /alt="小图"/);
});

test("advanced Markdown stays in source mode instead of being dropped", () => {
  for (const body of ["| x |\n| --- |\n| y |", "- [x] done", "<details><summary>原文</summary></details>"]) {
    assert.equal(parseVisual(body), null);
  }
  assert.ok(parseVisual("```html\n<div>literal</div>\n```"));
});

test("inline image rules apply to Markdown and reader HTML without creating an attachment", () => {
  assert.ok(validInlineImage(tiny));
  assert.deepEqual(pictureAttributes(`![图片](${tiny})`), { src: tiny, title: null, alt: "图片" });
  assert.equal(pictureAttributes("just text"), null);
  assert.equal(pictureAttributes("![x](https://example.com/photo.webp)").src, "https://example.com/photo.webp");
  assert.match(renderMarkdown(`![图片](${tiny})`), /src="data:image\/gif;base64,/);
  assert.match(renderMarkdown(`![图片](${tiny})`), /referrerpolicy="no-referrer"/);
  const oversized = `data:image/gif;base64,${Buffer.concat([Buffer.from("GIF89a"), Buffer.alloc(inlineImageLimit)]).toString("base64")}`;
  for (const src of [oversized, "data:image/svg+xml;base64,PHN2Zy8+", tiny.replace("image/gif", "image/png"), "javascript:alert(1)", "//example.com/img.png"]) {
    assert.equal(pictureAttributes(src), null);
    assert.doesNotMatch(renderMarkdown(`<img src="${src}" onerror="alert(1)">`), /src=|onerror=/);
  }
  assert.doesNotMatch(renderMarkdown(`[不能作为链接](${tiny})`), /href=/);
});
