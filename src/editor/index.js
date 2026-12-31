const { EditorState } = require("prosemirror-state");
const { EditorView } = require("prosemirror-view");
const { history, undo, redo } = require("prosemirror-history");
const { keymap } = require("prosemirror-keymap");
const { baseKeymap, chainCommands, exitCode, setBlockType, toggleMark, wrapIn, lift } = require("prosemirror-commands");
const { wrapInList, splitListItem, sinkListItem, liftListItem } = require("prosemirror-schema-list");
const { inputRules, InputRule, wrappingInputRule, textblockTypeInputRule, undoInputRule } = require("prosemirror-inputrules");
const { inlineImageLimit } = require("../image-source");
const { writingSchema: schema, parseVisual, serializer, validLink, pictureAttributes, editorImageSource } = require("./markdown");

const limit = 50_000;
const { nodes, marks } = schema;
const make = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
};
function button(label, callback) {
  const el = make("button", label, "button");
  el.type = "button";
  el.addEventListener("mousedown", (event) => event.preventDefault());
  el.addEventListener("click", callback);
  return el;
}

function markRule(pattern, mark) {
  return new InputRule(pattern, (state, match, start, end) => {
    const from = start + match[1].length;
    return state.tr.insertText(match[2], from, end)
      .addMark(from, from + match[2].length, mark.create()).removeStoredMark(mark);
  });
}

function plugins() {
  return [
    inputRules({ rules: [
      textblockTypeInputRule(/^(#{1,6}) $/, nodes.heading, (m) => ({ level: m[1].length })),
      wrappingInputRule(/^> $/, nodes.blockquote),
      wrappingInputRule(/^[-+*] $/, nodes.bullet_list),
      wrappingInputRule(/^(\d{1,9})\. $/, nodes.ordered_list, (m) => ({ order: Number(m[1]) })),
      textblockTypeInputRule(/^```([\w+-]*) $/, nodes.code_block, (m) => ({ params: m[1] })),
      markRule(/(^|[^*\\])\*\*([^*\n]+)\*\*$/, marks.strong),
      markRule(/(^|[^*\\])\*([^*\n]+)\*$/, marks.em),
      markRule(/(^|[^~\\])~~([^~\n]+)~~$/, marks.strike),
      markRule(/(^|[^`\\])`([^`\n]+)`$/, marks.code),
    ] }),
    history(),
    keymap({ "Mod-z": undo, "Mod-Shift-z": redo, "Mod-y": redo, "Mod-b": toggleMark(marks.strong),
      "Mod-i": toggleMark(marks.em), "Mod-Enter": exitCode, Backspace: undoInputRule,
      Enter: chainCommands(splitListItem(nodes.list_item), baseKeymap.Enter),
      Tab: sinkListItem(nodes.list_item), "Shift-Tab": liftListItem(nodes.list_item) }),
    keymap(baseKeymap),
  ];
}

function createWritingEditor(source, { onChange = () => {}, signal } = {}) {
  const panel = make("section", null, "writing-panel");
  const heading = make("h3", "正文");
  const tools = make("div", null, "writing-tools");
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", "正文格式与插入工具");
  const toolbarLabel = make("span", "格式与插入", "writing-tools-label");
  const mode = button("Markdown 源码", () => switchMode());
  mode.setAttribute("aria-pressed", "false");
  const header = make("div", null, "writing-heading");
  header.append(heading, mode);
  const feedback = make("p", null, "writing-feedback");
  feedback.setAttribute("role", "status");
  const surface = make("div", null, "writing-surface");
  const sourceInput = make("textarea", null, "markdown-input writing-source");
  sourceInput.rows = 12;
  sourceInput.maxLength = limit;
  sourceInput.setAttribute("aria-label", "Markdown 正文源码");
  panel.append(header, tools, feedback, surface, sourceInput);

  let initialSource = source;
  let initialDoc = parseVisual(source);
  let visual = Boolean(initialDoc);
  let readOnly = false;
  let dialog;
  const extensions = plugins();
  const view = new EditorView(surface, {
    state: EditorState.create({ schema, doc: initialDoc ?? undefined, plugins: extensions }),
    attributes: { class: "prose visual-writing-input", role: "textbox", "aria-label": "可视化正文", "aria-multiline": "true", spellcheck: "false" },
    editable: () => visual && !readOnly,
    nodeViews: {
      image({ attrs }) {
        const dom = make("img");
        dom.alt = attrs.alt ?? "";
        dom.draggable = false;
        dom.referrerPolicy = "no-referrer";
        if (attrs.title) dom.title = attrs.title;
        const src = editorImageSource(attrs.src);
        if (src) dom.src = src;
        return { dom };
      },
    },
    handleClick: (_view, _pos, event) => {
      if (event.target.closest?.("a")) event.preventDefault();
      return false;
    },
    dispatchTransaction(transaction) {
      const next = view.state.apply(transaction);
      if (transaction.docChanged && serializer.serialize(next.doc).length > limit) {
        feedback.textContent = "正文不能超过 50,000 字符；较大的图片请使用附件库。";
        return;
      }
      view.updateState(next);
      if (transaction.docChanged) changed();
    },
  });

  function value() {
    if (!visual) return sourceInput.value;
    return initialDoc?.eq(view.state.doc) ? initialSource : serializer.serialize(view.state.doc);
  }
  function changed() { feedback.textContent = ""; onChange(); }
  function setValue(next) {
    if (next === value()) return;
    initialSource = sourceInput.value = next;
    initialDoc = parseVisual(next);
    if (initialDoc) view.updateState(EditorState.create({ doc: initialDoc, plugins: extensions }));
    else visual = false;
    refresh();
  }
  function switchMode() {
    if (readOnly) return;
    feedback.textContent = "";
    if (visual) { sourceInput.value = value(); visual = false; }
    else {
      const next = sourceInput.value;
      const parsed = parseVisual(next);
      if (!parsed) { feedback.textContent = "当前正文包含表格、任务列表或 HTML 等高级语法，为保留原文，请在源码模式编辑。"; return; }
      if (!initialDoc || next !== initialSource) {
        initialDoc = parsed; initialSource = next;
        view.updateState(EditorState.create({ doc: parsed, plugins: extensions }));
      } else if (!initialDoc.eq(view.state.doc)) {
        view.updateState(EditorState.create({ doc: parsed, plugins: extensions }));
      }
      visual = true;
    }
    refresh();
    if (visual) view.focus(); else sourceInput.focus();
  }
  sourceInput.value = source;
  sourceInput.addEventListener("input", changed);

  function run(command) {
    if (!visual || readOnly) return;
    if (!command(view.state, view.dispatch, view)) feedback.textContent = "当前光标位置不适用这个格式。";
    view.focus();
  }
  const block = make("select");
  block.setAttribute("aria-label", "段落和标题级别");
  for (const [value, label] of [["", "段落 / 标题"], ["0", "正文段落"], ...Array.from({length: 6}, (_, i) => [String(i + 1), `标题 ${i + 1}`])]) {
    const option = make("option", label); option.value = value; block.append(option);
  }
  block.addEventListener("change", () => {
    if (block.value !== "") run(block.value === "0" ? setBlockType(nodes.paragraph) : setBlockType(nodes.heading, { level: Number(block.value) }));
    block.value = "";
  });
  const blockTools = [block, ...[
    ["粗体", toggleMark(marks.strong)], ["斜体", toggleMark(marks.em)], ["删除线", toggleMark(marks.strike)],
    ["引用", wrapIn(nodes.blockquote)], ["项目列表", wrapInList(nodes.bullet_list)], ["编号列表", wrapInList(nodes.ordered_list)],
    ["行内代码", toggleMark(marks.code)], ["代码块", setBlockType(nodes.code_block)], ["取消缩进", lift],
    ["分隔线", (state, dispatch) => { dispatch(state.tr.replaceSelectionWith(nodes.horizontal_rule.create())); return true; }],
    ["撤销", undo], ["重做", redo],
  ].map(([label, command]) => button(label, () => run(command)))];
  const linkButton = button("链接", () => openInsert(false));
  const pictureButton = button("图片", () => openInsert(true));
  tools.append(toolbarLabel, ...blockTools, linkButton, pictureButton);

  function refresh() {
    sourceInput.hidden = visual;
    surface.hidden = !visual;
    sourceInput.readOnly = readOnly;
    mode.disabled = readOnly;
    mode.textContent = visual ? "Markdown 源码" : "返回可视化";
    mode.setAttribute("aria-pressed", String(!visual));
    for (const control of [...blockTools, linkButton]) control.disabled = readOnly || !visual;
    pictureButton.disabled = readOnly;
    view.setProps({ editable: () => visual && !readOnly });
  }

  function insertSource(text) {
    if (readOnly) return false;
    const { selectionStart: from, selectionEnd: to } = sourceInput;
    if (from > 0 && /[!\\]/.test(sourceInput.value[from - 1])) text = ` ${text}`;
    if (sourceInput.value.length - (to - from) + text.length > limit) { feedback.textContent = "插入内容会超出正文长度上限。"; return false; }
    sourceInput.setRangeText(text, from, to, "end");
    changed();
    sourceInput.focus();
    return true;
  }
  function insertNode(node) {
    let transaction;
    try { transaction = view.state.tr.replaceSelectionWith(node, false); } catch { return false; }
    if (!transaction.docChanged) return false;
    if (serializer.serialize(transaction.doc).length > limit) { feedback.textContent = "插入内容会超出正文长度上限。"; return false; }
    view.dispatch(transaction);
    view.focus();
    return true;
  }
  function imageMarkdown(attrs) {
    return serializer.serialize(schema.node("doc", null, [nodes.paragraph.create(null, nodes.image.create(attrs))]));
  }
  function insertAttachment(asset, markdown) {
    if (readOnly) return false;
    if (!visual) return insertSource(markdown);
    const src = `/media/${encodeURIComponent(asset.key)}`;
    const name = asset.name.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, " ");
    return insertNode(asset.type.startsWith("image/") ? nodes.image.create({ src, alt: name })
      : schema.text(name, [marks.link.create({ href: src })]));
  }

  function openInsert(image) {
    if (readOnly || dialog) return;
    dialog = make("dialog", null, "writing-dialog");
    const editorDialog = dialog;
    editorDialog.setAttribute("aria-label", image ? "插入图片" : "插入链接");
    const title = make("h3", image ? "插入图片" : "插入链接");
    const label = make("label", image ? "图片网址或源码" : "链接网址");
    const destination = make(image ? "textarea" : "input");
    destination.placeholder = image ? "https://… / ![说明](…) / data:image/…" : "https://…";
    destination.maxLength = image ? 34_000 : 2048;
    if (image) destination.rows = 3;
    label.append(destination);
    const captionLabel = make("label", image ? "图片说明（可选）" : "显示文字（可选）");
    const caption = make("input");
    caption.maxLength = 250;
    captionLabel.append(caption);
    const err = make("p", null, "writing-feedback");
    err.setAttribute("role", "status");
    const buttons = make("div", null, "writing-dialog-actions");
    const cancel = button("取消", () => editorDialog.close());
    const insert = button("插入", () => submit());
    function submit() {
      if (readOnly) return;
      if (image) {
        const attrs = pictureAttributes(destination.value);
        if (!attrs) { err.textContent = "请输入有效的 HTTPS 图片网址、Markdown 图片源码或 24 KiB 内的 PNG、JPEG、GIF、WebP 小图。"; return; }
        attrs.alt = caption.value.trim() || attrs.alt;
        if (!(visual ? insertNode(nodes.image.create(attrs)) : insertSource(imageMarkdown(attrs)))) {
          err.textContent = "无法在当前位置插入，或正文超出长度上限。"; return;
        }
      } else {
        const href = destination.value.trim();
        if (!validLink(href)) { err.textContent = "请输入有效的 HTTPS、邮件或站内链接。"; return; }
        const { from, to, empty } = view.state.selection;
        const mark = marks.link.create({ href });
        const labelText = caption.value.trim();
        if (empty || labelText) { if (!insertNode(schema.text(labelText || href, [mark]))) return; }
        else view.dispatch(view.state.tr.addMark(from, to, mark).removeStoredMark(marks.link));
      }
      editorDialog.close("inserted");
    }
    if (image) {
      const fileLabel = make("label", "或选一张小图直接嵌入（不上传，最大 24 KiB）");
      const fileInput = make("input");
      fileInput.type = "file";
      fileInput.accept = "image/png,image/jpeg,image/gif,image/webp";
      fileInput.addEventListener("change", () => {
        const file = fileInput.files[0];
        if (!file) return;
        if (file.size > inlineImageLimit) { err.textContent = "这张图片超过 24 KiB，请改用附件库或图片网址。"; return; }
        const reader = new FileReader();
        reader.onload = () => {
          if (!editorDialog.open) return;
          if (!pictureAttributes(reader.result)) { err.textContent = "这不是支持的小图格式。"; return; }
          destination.value = reader.result;
          if (!caption.value) caption.value = file.name.slice(0, 250);
          err.textContent = "已读取小图，点击插入即可。";
        };
        reader.onerror = () => { err.textContent = "无法读取图片。"; };
        reader.readAsDataURL(file);
      });
      fileLabel.append(fileInput);
      const hint = make("p", "支持 HTTPS 图片直链、Markdown 图片语句、HTML <img> 标签与 Base64 图片数据。", "writing-dialog-hint");
      editorDialog.append(title, hint, label, captionLabel, fileLabel);
    } else editorDialog.append(title, label, captionLabel);
    buttons.append(cancel, insert);
    editorDialog.append(err, buttons);
    editorDialog.addEventListener("close", () => {
      editorDialog.remove(); dialog = undefined;
      if (editorDialog.returnValue === "inserted" && !signal?.aborted) { if (visual) view.focus(); else sourceInput.focus(); }
    });
    panel.append(editorDialog);
    editorDialog.showModal();
    destination.focus();
  }
  if (!visual) feedback.textContent = "检测到高级 Markdown，已保留原文并打开源码模式。";
  refresh();
  signal?.addEventListener("abort", () => { dialog?.remove(); view.destroy(); }, { once: true });
  return { panel, value, setValue, insertAttachment,
    focus: () => visual ? view.focus() : sourceInput.focus(),
    setReadOnly: (next) => { readOnly = next; refresh(); },
  };
}

module.exports = { createWritingEditor };
