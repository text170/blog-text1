const MarkdownIt = require("markdown-it");
const { Schema } = require("prosemirror-model");
const { schema, MarkdownParser, MarkdownSerializer, defaultMarkdownParser, defaultMarkdownSerializer } = require("prosemirror-markdown");
const { validInlineImage, validImageSource } = require("../image-source");

function validLink(href) {
  return typeof href === "string" && (/^mailto:[^\s]+$/i.test(href) || (!/^data:/i.test(href) && validImageSource(href)));
}

const imageSpec = { ...schema.nodes.image.spec,
  parseDOM: [{ tag: "img[src]", getAttrs: (dom) => {
    const src = dom.getAttribute("src");
    return validImageSource(src) ? { src, alt: dom.getAttribute("alt"), title: dom.getAttribute("title") } : false;
  } }],
  toDOM: ({ attrs }) => ["img", { src: validImageSource(attrs.src) ? attrs.src : null,
    alt: attrs.alt ?? "", title: attrs.title, draggable: "false", referrerpolicy: "no-referrer" }],
};
const linkSpec = { ...schema.marks.link.spec,
  parseDOM: [{ tag: "a[href]", getAttrs: (dom) => {
    const href = dom.getAttribute("href");
    return validLink(href) ? { href, title: dom.getAttribute("title") } : false;
  } }],
  toDOM: ({ attrs }) => ["a", { href: validLink(attrs.href) ? attrs.href : null, title: attrs.title }, 0],
};
const writingSchema = new Schema({
  nodes: schema.spec.nodes.update("image", imageSpec),
  marks: schema.spec.marks.update("link", linkSpec).addToEnd("strike", {
    parseDOM: [{ tag: "s" }, { tag: "del" }, { tag: "strike" }], toDOM: () => ["del", 0],
  }),
});
const tokenizer = new MarkdownIt("commonmark", { html: true }).enable(["strikethrough", "table"]);
tokenizer.validateLink = (url) => validLink(url) || validInlineImage(url);
const imageAttrs = (token) => {
  const src = token.attrGet("src");
  return { src, alt: token.children?.map((part) => part.content).join("") || "", title: token.attrGet("title") };
};
const parser = new MarkdownParser(writingSchema, tokenizer, {
  ...defaultMarkdownParser.tokens,
  s: { mark: "strike" },
  image: { node: "image", getAttrs: imageAttrs },
});
const serializer = new MarkdownSerializer(defaultMarkdownSerializer.nodes, {
  ...defaultMarkdownSerializer.marks, strike: { open: "~~", close: "~~", mixable: true },
}, { escapeExtraCharacters: /[<>&]/g });

function parseVisual(source) {
  // Preserve unsupported source rather than silently dropping advanced blocks or unsafe URLs.
  function supported(tokens) {
    return tokens.every((token, index) => {
      if (["html_block", "html_inline", "table_open"].includes(token.type)) return false;
      if (token.type === "inline" && tokens[index - 2]?.type === "list_item_open"
        && /^\[[ xX]\]\s/.test(token.content)) return false;
      if (token.type === "image" && !validImageSource(token.attrGet("src"))) return false;
      if (token.type === "link_open" && !validLink(token.attrGet("href"))) return false;
      return !token.children || supported(token.children);
    });
  }
  if (!supported(tokenizer.parse(source, {}))) return null;
  try { return parser.parse(source); } catch { return null; }
}

// Only the live editor may fetch draft media. Clipboard and persisted Markdown
// keep the canonical public path so the writer endpoint cannot leak into a post.
function editorImageSource(source) {
  if (!validImageSource(source)) return null;
  return source.replace(/^\/media\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[.](?:jpg|png|webp|gif))$/, "/api/writer/attachments/$1");
}

function pictureAttributes(value) {
  const source = value.trim();
  if (/^(?:https:\/\/|data:image\/|\.{0,2}\/)/i.test(source) && validImageSource(source)) {
    return { src: source, alt: "", title: null };
  }
  const [token] = tokenizer.parseInline(source, {});
  if (token.children?.length === 1 && token.children[0].type === "image") {
    const attrs = imageAttrs(token.children[0]);
    return validImageSource(attrs.src) ? attrs : null;
  }
  if (/^<img\s[^>]+>$/i.test(source)) {
    const template = document.createElement("template");
    template.innerHTML = source;
    const image = template.content.firstElementChild;
    const src = image?.getAttribute("src");
    if (template.content.childNodes.length === 1 && image?.localName === "img" && validImageSource(src)) {
      return { src, alt: image.getAttribute("alt") ?? "", title: image.getAttribute("title") };
    }
  }
  return null;
}

module.exports = { writingSchema, parseVisual, serializer, validLink, pictureAttributes, editorImageSource };
