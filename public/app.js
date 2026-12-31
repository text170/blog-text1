'use strict';

const main = document.querySelector('#main');
const adminNav = document.querySelector('.nav-admin');
const staticTemplate = document.querySelector("#static-blog");
const snapshot = staticTemplate ? JSON.parse(staticTemplate.content.textContent) : null;
const siteHome = snapshot ? new URL(".", document.currentScript.src).pathname : "/";
const siteTitle = '纸间 · Paper & Pixels';
const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'Asia/Shanghai' });
let currentPage;
let hasChanges = () => false;
let activeLocation = new URL(location.href);

const fontPicker = document.querySelector("#reading-font");
const fontKey = "paper-pixels:reading-font";
function applyReadingFont(value) {
  const mode = ["press", "song", "kai"].includes(value) ? value : "press";
  document.documentElement.dataset.readingFont = mode;
  fontPicker.value = mode;
}
try { applyReadingFont(localStorage.getItem(fontKey)); } catch { applyReadingFont("press"); }
fontPicker.closest("label").hidden = false;
fontPicker.addEventListener("change", () => {
  applyReadingFont(fontPicker.value);
  try { localStorage.setItem(fontKey, fontPicker.value); } catch { /* works for this page only */ }
});

function element(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function anchor(text, href, className) {
  const node = element('a', className, text);
  node.href = href;
  return node;
}

function action(text, run, primary = false) {
  const node = element('button', primary ? 'button button--primary' : 'button', text);
  node.type = 'button';
  node.addEventListener('click', run);
  return node;
}

function notice(text, type, retry) {
  const node = element('p', type ? `notice notice--${type}` : 'notice');
  node.setAttribute('role', type === 'error' ? 'alert' : 'status');
  node.append(text);
  if (retry) node.append(action('重试', retry));
  return node;
}

function publishedTime(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.valueOf())) return element('span', '', '日期未提供');
  const node = element('time', '', dates.format(date));
  node.dateTime = date.toISOString();
  return node;
}

function articlePath(id) { return `${siteHome}articles/${encodeURIComponent(String(id))}${snapshot ? "/" : ""}`; }

// This is the only HTML sink for API data: both endpoints return server-sanitized rendered Markdown.
function renderSanitizedMarkdown(prose, html) {
  prose.innerHTML = typeof html === 'string' ? html : '';
}

async function jsonResponse(response) {
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const message = typeof result?.error === 'string' ? result.error : `请求失败（${response.status}）`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return result;
}

async function api(path, signal, method, data) {
  const response = await fetch(path, {
    method: method || 'GET', signal, credentials: 'same-origin',
    headers: data === undefined ? { Accept: 'application/json' } : {
      Accept: 'application/json', 'Content-Type': 'application/json', 'X-Blog-Request': '1',
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  return jsonResponse(response);
}

function errorText(error, fallback) {
  return error instanceof TypeError ? `${fallback}，请检查网络后重试。` : `${fallback}：${error.message}`;
}

function title(text) { document.title = text ? `${text} · ${siteTitle}` : siteTitle; }

function statePage(heading, message, type, retry) {
  const page = element('section', 'state-page');
  page.append(anchor('← 返回首页', siteHome, 'back-link'), element('h1', '', heading), notice(message, type, retry));
  main.replaceChildren(page);
}

const homeMarkup = [
  '<section class="hero" aria-labelledby="home-title">',
  '  <div class="hero-copy">',
  '    <p class="eyebrow"><span class="accent-mark" aria-hidden="true">✳</span> &nbsp; THE PERSONAL JOURNAL</p>',
  '    <h1 id="home-title">在纸页与<br>像素之间<span>。</span></h1>',
  '    <p class="hero-intro">关于设计、技术与日常的随笔。<br>在快速滚动的世界里，留一点时间慢慢读。</p>',
  '    <a class="hero-link" href="#articles">翻开手记 <span aria-hidden="true">↓</span></a>',
  '  </div>',
  '  <svg class="hero-art" viewBox="0 0 500 352" aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">',
  '    <defs><pattern id="paper-grid" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M1 1h1m2 3h1" stroke="#584046" stroke-opacity=".16" stroke-linecap="round"/></pattern></defs>',
  '    <rect width="500" height="352" fill="url(#paper-grid)"/>',
  '    <path d="M19 34 17 17l44 1 421-2-1 318-353-1-111 2 1-22M24 52v245m453-245v245" fill="none" stroke="#554335" stroke-opacity=".43" stroke-dasharray="18 3 2 4"/>',
  '    <text x="33" y="44" font-size="11" font-weight="700" letter-spacing="1.5" fill="#40322b">FIELD NOTES</text>',
  '    <text x="467" y="318" text-anchor="end" font-size="10" letter-spacing="1.3" fill="#40322b">PAPER × PIXELS · No. 01</text>',
  '    <circle cx="251" cy="170" r="105" fill="none" stroke="#705b55" stroke-opacity=".6" stroke-dasharray="2 7"/>',
  '    <g transform="translate(177 66) rotate(17 78 106)">',
  '      <path d="M5 4h156l-1 210L7 216Z" fill="#40322b"/>',
  '      <path d="M0 1 154 0l2 209L1 211Z" fill="#9d8897" stroke="#40322b" stroke-width="1.5"/>',
  '      <path d="M15 3V208" stroke="#40322b" stroke-opacity=".7" stroke-dasharray="3 4"/>',
  '    </g>',
  '    <g transform="translate(153 56) rotate(-11 80 109)">',
  '      <path d="M5 5h157l5 209-13 9H5Z" fill="#40322b"/>',
  '      <path d="m0 2 56-2 104 1-1 194-11 8-5 11-60 2-23-2-11 3-20-3-28 4Z" fill="#f9edce" stroke="#40322b" stroke-width="1.5"/>',
  '      <path d="m159 195-16 6v13m-124-212 1 212m13-81 100-1m-100 20 98 1m-98 18 72-1" fill="none" stroke="#40322b" stroke-opacity=".44"/>',
  '      <circle cx="90" cy="77" r="43" fill="#bc6749" fill-opacity=".68"/>',
  '      <path d="M90 40v74M53 77h74M64 51l52 52M64 103l52-52" stroke="#482d32" stroke-width="1.6"/>',
  '      <text x="34" y="202" font-size="10" letter-spacing="2" fill="#40322b">VOL. 01</text>',
  '    </g>',
  '    <g transform="translate(355 82) rotate(9)"><path d="M0 1h74v35H1Z M4 5h66v27H5Z" fill="none" stroke="#963c30" stroke-dasharray="15 2 1 2"/><text x="37" y="23" text-anchor="middle" font-size="12" letter-spacing="2" fill="#963c30">存 档</text></g>',
  '    <path d="M111 235h21m-11-10 1 21m265-12h12m-6-6v13M48 274l13-2m4 2 18-3m337-217 25-4" stroke="#40322b" stroke-opacity=".55" stroke-width="1.4"/>',
  '  </svg>',
  '</section>',
  '<section id="articles" class="archive" aria-labelledby="archive-title" tabindex="-1">',
  '  <div class="section-head"><div><p class="eyebrow">01 / THE ARCHIVE</p><h2 id="archive-title">最新文章</h2></div><p class="section-count" id="entry-count"></p></div>',
  '  <div id="entry-results" aria-busy="true"></div>',
  '</section>',
].join('');

function entryCard(article, index) {
  const entry = element('li', 'entry');
  const link = anchor('', articlePath(article.id));
  link.setAttribute('aria-labelledby', `entry-title-${index}`);
  const art = element('div', `entry-art entry-art--${index % 3}`);
  art.setAttribute('aria-hidden', 'true');
  art.append(element('span', 'entry-number', String(index + 1).padStart(2, '0')));
  const copy = element('div', 'entry-copy');
  const meta = element('div', 'entry-meta');
  meta.append(publishedTime(article.publishedAt));
  const heading = element('h3', '', article.title);
  heading.id = `entry-title-${index}`;
  const arrow = element('span', 'entry-arrow', '↗');
  arrow.setAttribute('aria-hidden', 'true');
  copy.append(meta, heading);
  if (article.summary) copy.append(element('p', '', article.summary));
  copy.append(arrow);
  link.append(art, copy);
  entry.append(link);
  return entry;
}

async function home(signal) {
  main.innerHTML = homeMarkup; // Static document markup only.
  const results = main.querySelector('#entry-results');
  const count = main.querySelector('#entry-count');
  async function load() {
    results.setAttribute('aria-busy', 'true');
    results.replaceChildren(notice('正在载入文章…'));
    try {
      const { articles } = snapshot ?? await api('/api/articles', signal);
      if (signal.aborted) return;
      count.textContent = `共 ${articles.length} 篇`;
      if (articles.length) {
        const list = element('ul', 'entries');
        list.append(...articles.map(entryCard));
        results.replaceChildren(list);
      } else {
        results.replaceChildren(notice('还没有公开文章，欢迎过些时候再来看看。'));
      }
    } catch (error) {
      if (!signal.aborted) results.replaceChildren(notice(errorText(error, '无法载入文章'), 'error', load));
    } finally {
      if (!signal.aborted) results.setAttribute('aria-busy', 'false');
    }
  }
  await load();
}

async function reading(id, signal) {
  statePage('文章', '正在载入文章…');
  try {
    const { article } = snapshot ?? await api(`/api${articlePath(id)}`, signal);
    if (signal.aborted) return;
    title(article.title);
    const page = element('article', 'reading-page');
    const head = element('header', 'article-head');
    const meta = element('div', 'article-meta');
    meta.append(publishedTime(article.publishedAt));
    head.append(element('p', 'eyebrow', '02 / THE ARTICLE'), element('h1', '', article.title), meta);
    if (article.summary) head.append(element('p', '', article.summary));
    const prose = element('div', 'prose');
    renderSanitizedMarkdown(prose, article.html);
    page.append(anchor('← 返回文章列表', `${siteHome}#articles`, 'back-link'), head, prose);
    main.replaceChildren(page);
  } catch (error) {
    if (signal.aborted) return;
    if (error.status === 404) statePage('找不到这篇文章', '这篇文章尚未发布，或链接已失效。');
    else statePage('无法打开文章', errorText(error, '载入失败'), 'error', () => void renderRoute());
  }
}

function panelHeading(eyebrow, heading, description, level = 1) {
  const panel = element('div', 'panel-heading');
  panel.append(element('p', 'eyebrow', eyebrow), element(`h${level}`, '', heading));
  if (description) panel.append(element('p', '', description));
  return panel;
}

function field(label, input, hint) {
  const wrapper = element('label', 'field');
  wrapper.append(element('span', '', label), input);
  if (hint) {
    const help = element('small', '', hint);
    help.id = `${input.id}-help`;
    input.setAttribute('aria-describedby', help.id);
    wrapper.append(help);
  }
  return wrapper;
}

function markdownGuide() {
  const guide = element('details', 'markdown-guide');
  const examples = element('dl', 'markdown-examples');
  for (const [label, source] of [
    ['小标题', '## 小标题'], ['粗体', '**重点**'], ['斜体', '*强调*'],
    ['引用', '> 引用文字'], ['列表', '- 第一项'], ['编号列表', '1. 第一项'],
    ['链接', '[链接文字](https://example.com)'],
    ['图片', '![图片说明](https://example.com/photo.png)'],
    ['行内代码', '`npm start`'],
    ['代码块', '```js\nconsole.log("hello");\n```'],
  ]) {
    const row = element('div');
    const sample = element('dd');
    sample.append(element('code', '', source));
    row.append(element('dt', '', label), sample);
    examples.append(row);
  }
  guide.append(element('summary', '', 'Markdown 语法提示'), examples,
    element('p', 'markdown-guide-note', '段落之间留一个空行。图片也可以从下方的附件库插入。'));
  return guide;
}

function liveMarkdownPreview(input, signal, handleFailure) {
  const panel = element('section', 'editor-preview');
  const header = element('header', 'editor-preview-head');
  const heading = element('h3', '', '实时预览');
  const state = element('span', 'editor-preview-state', '随正文更新');
  const feedback = element('div', 'editor-preview-feedback');
  const result = element('div', 'prose');
  heading.id = 'preview-heading';
  panel.id = 'markdown-preview';
  panel.setAttribute('aria-labelledby', heading.id);
  header.append(heading, state);
  panel.append(header, feedback, result);

  let timer;
  let pending;
  let composing = false;
  function cancel() {
    clearTimeout(timer);
    pending?.abort();
    pending = undefined;
  }
  function schedule(immediate = false) {
    cancel();
    if (signal.aborted || composing || !panel.isConnected) return;
    const body = input.value;
    feedback.replaceChildren();
    if (!body.trim()) {
      result.replaceChildren(notice('输入 Markdown 后，排版会自动显示在这里。'));
      result.setAttribute('aria-busy', 'false');
      state.textContent = '随正文更新';
      return;
    }
    result.setAttribute('aria-busy', 'true');
    state.textContent = '正在更新…';
    timer = setTimeout(async () => {
      const request = new AbortController();
      pending = request;
      const current = () => !signal.aborted && pending === request && panel.isConnected;
      try {
        const { html } = await api('/api/admin/preview', request.signal, 'POST', { body });
        if (!current()) return;
        if (html?.trim()) renderSanitizedMarkdown(result, html);
        else result.replaceChildren(notice('正文暂无可预览的内容。'));
        state.textContent = '随正文更新';
      } catch (error) {
        if (!current()) return;
        state.textContent = '预览未更新';
        handleFailure(feedback, error, '无法更新预览', () => schedule(true));
      } finally {
        if (pending === request) {
          pending = undefined;
          result.setAttribute('aria-busy', 'false');
        }
      }
    }, immediate ? 0 : 280);
  }
  input.addEventListener('compositionstart', () => {
    composing = true;
    cancel();
    result.setAttribute('aria-busy', 'false');
    state.textContent = '等待输入完成';
  }, { signal });
  input.addEventListener('compositionend', () => {
    composing = false;
    schedule();
  }, { signal });
  input.addEventListener('input', (event) => {
    if (!event.isComposing) schedule();
  }, { signal });
  signal.addEventListener('abort', cancel, { once: true });
  return { panel, schedule };
}

async function admin(signal) {
  title('写作后台');
  const page = element('section', 'admin-page');
  page.append(notice('正在检查登录状态…'));
  main.replaceChildren(page);
  try {
    const { authenticated } = await api('/api/admin/session', signal);
    if (signal.aborted) return;
    if (authenticated) await dashboard(page, signal);
    else login(page, signal);
  } catch (error) {
    if (!signal.aborted) page.replaceChildren(notice(errorText(error, '无法打开写作后台'), 'error', () => void renderRoute()));
  }
}

function login(page, signal, note) {
  hasChanges = () => false;
  const form = element('form', 'login-panel');
  form.method = 'post';
  const messages = element('div');
  if (note) messages.append(note);
  const username = element('input');
  username.type = 'hidden';
  username.name = 'username';
  username.autocomplete = 'username';
  username.value = 'admin';
  const password = element('input');
  password.id = 'admin-password';
  password.name = 'password';
  password.type = 'password';
  password.autocomplete = 'current-password';
  password.maxLength = 1024;
  password.required = true;
  const submit = element('button', 'button button--primary', '登录');
  submit.type = 'submit';
  form.append(panelHeading('03 / THE STUDIO', '写作后台', '登录后可以编辑草稿、实时预览 Markdown 和发布文章。'), messages, username, field('后台密码', password), submit);
  page.replaceChildren(form);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    messages.replaceChildren(notice('正在登录…'));
    try {
      const { authenticated } = await api('/api/admin/login', signal, 'POST', { password: password.value });
      if (signal.aborted) return;
      if (!authenticated) throw new Error('未能建立登录会话');
      password.value = '';
      await dashboard(page, signal);
    } catch (error) {
      if (signal.aborted) return;
      messages.replaceChildren(notice(errorText(error, '登录失败'), 'error'));
      password.focus();
      password.select();
    } finally {
      submit.disabled = false;
    }
  });
}

function badge(status) {
  return status === 'published' ? element('span', 'badge badge--published', '已发布') : element('span', 'badge', '草稿');
}

function confirmLeaving() {
  return !hasChanges() || window.confirm('当前文章有未保存的修改。确定要离开编辑吗？');
}

const attachmentPath = '/api/admin/attachments';
const attachmentMiB = 1024 * 1024;
const attachmentExtension = /\.(?:jpe?g|png|webp|gif|pdf|zip)$/i;
const attachmentSize = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });

function formatAttachmentSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  return bytes < attachmentMiB ? `${attachmentSize.format(bytes / 1024)} KiB` : `${attachmentSize.format(bytes / attachmentMiB)} MiB`;
}

async function compressAttachment(file) {
  if (!/\.(?:jpe?g|png)$/i.test(file.name) || typeof createImageBitmap !== 'function') return file;
  let bitmap;
  try {
    const isPng = /\.png$/i.test(file.name);
    const prefix = new DataView(await file.slice(0, isPng ? 256 * 1024 : 3).arrayBuffer());
    if (isPng) {
      if (prefix.byteLength < 8 || prefix.getUint32(0) !== 0x89504e47 || prefix.getUint32(4) !== 0x0d0a1a0a) return file;
      // Animated PNG declares acTL before IDAT. If the prefix is inconclusive, keep the original.
      let stillImage = false;
      for (let offset = 8; offset + 8 <= prefix.byteLength;) {
        const chunk = prefix.getUint32(offset + 4);
        if (chunk === 0x6163544c) return file; // acTL
        if (chunk === 0x49444154) { stillImage = true; break; } // IDAT
        offset += prefix.getUint32(offset) + 12;
      }
      if (!stillImage) return file;
    } else if (prefix.byteLength < 3 || prefix.getUint16(0) !== 0xffd8 || prefix.getUint8(2) !== 0xff) return file;
    bitmap = await createImageBitmap(file);
    const ratio = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
    canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const context = canvas.getContext('2d');
    if (!context) return file;
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.82));
    return blob?.type === 'image/webp' && blob.size < file.size
      ? new File([blob], file.name.replace(/\.[^.]+$/, '.webp'), { type: blob.type }) : file;
  } catch {
    return file;
  } finally {
    bitmap?.close();
  }
}

function attachmentMarkdown(asset) {
  const label = asset.name.replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').replace(/[\\\[\]()!\x60*_~<>&|]/g, '\\$&');
  return `${asset.type.startsWith('image/') ? '!' : ''}[${label}](/media/${encodeURIComponent(asset.key)})`;
}

function attachmentLibrary(bodyInput, signal, handleFailure) {
  const panel = element('details', 'attachment-library');
  const content = element('div', 'attachment-content');
  const toolbar = element('div', 'attachment-toolbar');
  const messages = element('div', 'attachment-messages');
  const results = element('div', 'attachment-results');
  const stats = element('p', 'attachment-hint');
  stats.setAttribute('aria-live', 'polite');
  const files = element('input', 'attachment-files');
  files.type = 'file';
  files.multiple = true;
  files.accept = '.jpg,.jpeg,.png,.webp,.gif,.pdf,.zip';
  files.setAttribute('aria-label', '选择要上传的附件');
  const optimize = element('input');
  optimize.type = 'checkbox';
  optimize.checked = true;
  const optimizeLabel = element('label', 'attachment-option');
  optimizeLabel.append(optimize, '压缩 JPEG / PNG 为 WebP（最长边 1920 像素；保留原动画和更小的原图）');
  const selection = new Set();
  let attachments = [];
  let busy = false;
  let loaded = false;
  function active() { return !signal.aborted && panel.isConnected; }
  function announce(text, type) { messages.replaceChildren(notice(text, type)); }
  function updateControls() {
    const selected = attachments.filter(({ key }) => selection.has(key));
    const bytes = selected.reduce((sum, asset) => sum + asset.size, 0);
    const tooMany = selected.length > 20 || bytes > 50 * attachmentMiB;
    stats.textContent = `共 ${attachments.length} 个附件 · 已选 ${selected.length} 个（${formatAttachmentSize(bytes)}）${tooMany ? ' · 超出 ZIP 打包上限' : ''}`;
    archive.disabled = busy || !selected.length || tooMany;
    refresh.disabled = busy;
    optimize.disabled = busy;
    files.disabled = busy;
    results.setAttribute('aria-busy', String(busy));
    for (const control of results.querySelectorAll('[data-attachment-action]')) control.disabled = busy;
  }
  function insert(asset) {
    if (!active() || bodyInput.readOnly) return;
    const start = bodyInput.selectionStart;
    const end = bodyInput.selectionEnd;
    const text = attachmentMarkdown(asset);
    const spacer = start > 0 && /[!\\]/.test(bodyInput.value[start - 1]) ? ' ' : '';
    if (bodyInput.value.length - (end - start) + spacer.length + text.length > bodyInput.maxLength) {
      announce('插入附件会超出正文长度上限。', 'error');
      return;
    }
    bodyInput.setRangeText(spacer + text, start, end, 'end');
    bodyInput.dispatchEvent(new Event('input', { bubbles: true }));
    bodyInput.focus();
  }
  function render() {
    if (!attachments.length) {
      results.replaceChildren(element('p', 'attachment-hint', '附件库暂时为空。'));
      return;
    }
    const list = element('ul', 'attachment-list');
    for (const asset of attachments) {
      const row = element('li', 'attachment-row');
      const label = element('label', 'attachment-file');
      const check = element('input');
      check.type = 'checkbox';
      check.checked = selection.has(asset.key);
      check.addEventListener('change', () => {
        if (check.checked) selection.add(asset.key);
        else selection.delete(asset.key);
        updateControls();
      });
      const info = element('span', 'attachment-info');
      info.append(element('strong', '', asset.name), element('small', '', `${formatAttachmentSize(asset.size)} · `));
      info.lastElementChild.append(publishedTime(asset.createdAt));
      label.append(check, info);
      const actions = element('div', 'attachment-actions');
      const path = `${attachmentPath}/${encodeURIComponent(asset.key)}`;
      const insertion = action('插入正文', () => insert(asset));
      insertion.setAttribute('aria-label', `插入 ${asset.name} 到正文`);
      const removal = action('删除', () => void remove(asset));
      removal.setAttribute('aria-label', `删除 ${asset.name}`);
      for (const button of [insertion, removal]) button.dataset.attachmentAction = '';
      actions.append(insertion);
      if (asset.type.startsWith('image/')) {
        const view = anchor('预览↗', path, 'button');
        view.target = '_blank';
        view.rel = 'noopener';
        view.setAttribute('aria-label', `在新标签页预览 ${asset.name}`);
        actions.append(view);
      }
      const download = anchor('下载', `${path}?download=1`, 'button');
      download.setAttribute('aria-label', `下载 ${asset.name}`);
      actions.append(download, removal);
      row.append(label, actions);
      list.append(row);
    }
    results.replaceChildren(list);
  }

  async function run(operation, fallback, retry) {
    if (!active() || busy) return;
    busy = true;
    updateControls();
    messages.replaceChildren();
    try {
      await operation();
    } catch (error) {
      if (active()) handleFailure(messages, error, fallback, retry);
    } finally {
      busy = false;
      if (active()) updateControls();
    }
  }
  function refreshList() {
    return run(async () => {
      announce('正在载入附件库…');
      const result = await api(attachmentPath, signal);
      if (!active()) return;
      attachments = result.attachments;
      const available = new Set(attachments.map(({ key }) => key));
      for (const key of selection) if (!available.has(key)) selection.delete(key);
      loaded = true;
      messages.replaceChildren();
      render();
    }, '无法载入附件库', refreshList);
  }
  function remove(asset) {
    if (busy || !window.confirm(`确定删除“${asset.name}”？仍被已保存文章引用的附件不会被删除。`)) return;
    return run(async () => {
      await api(`${attachmentPath}/${encodeURIComponent(asset.key)}`, signal, 'DELETE', {});
      if (!active()) return;
      selection.delete(asset.key);
      attachments = attachments.filter(({ key }) => key !== asset.key);
      render();
      announce('附件已删除。', 'good');
    }, '删除附件失败');
  }
  files.addEventListener('change', () => {
    const queue = Array.from(files.files);
    const shouldOptimize = optimize.checked;
    files.value = '';
    if (!queue.length) return;
    void run(async () => {
      const failures = [];
      let uploaded = 0;
      for (const [index, source] of queue.entries()) {
        if (!active()) return;
        announce(`正在处理 ${index + 1} / ${queue.length}：${source.name}`);
        try {
          if (!attachmentExtension.test(source.name)) throw new Error('不支持此文件类型');
          const file = shouldOptimize ? await compressAttachment(source) : source;
          if (!active()) return;
          if (!file.size) throw new Error('不能上传空文件');
          if (file.size > 10 * attachmentMiB) throw new Error('文件超过 10 MiB');
          const response = await fetch(attachmentPath, {
            method: 'POST', signal, credentials: 'same-origin', body: file,
            headers: { Accept: 'application/json', 'Content-Type': 'application/octet-stream',
              'X-Blog-Request': '1', 'X-Blog-Filename': encodeURIComponent(file.name) },
          });
          const { attachment } = await jsonResponse(response);
          if (!active()) return;
          attachments = [attachment, ...attachments.filter(({ key }) => key !== attachment.key)];
          uploaded++;
          render();
          updateControls();
        } catch (error) {
          if (!active()) return;
          if (error.status === 401) throw error;
          failures.push(`${source.name}：${error instanceof TypeError ? '网络请求失败' : error.message}`);
        }
      }
      if (failures.length) {
        const summary = notice(`已上传 ${uploaded} / ${queue.length} 个文件。`, 'error');
        const details = element('ul', 'attachment-errors');
        for (const failure of failures) details.append(element('li', '', failure));
        const report = element('div');
        report.append(summary, details);
        messages.replaceChildren(report);
      } else announce(`已上传 ${uploaded} 个文件。可从附件库插入正文。`, 'good');
    }, '上传失败');
  });
  const refresh = action('刷新附件库', refreshList);
  const archive = action('下载所选 ZIP', () => void run(async () => {
    announce('正在打包所选附件…');
    const response = await fetch(`${attachmentPath}/archive`, {
      method: 'POST', signal, credentials: 'same-origin',
      headers: { Accept: 'application/zip', 'Content-Type': 'application/json', 'X-Blog-Request': '1' },
      body: JSON.stringify({ keys: [...selection] }),
    });
    if (!response.ok) await jsonResponse(response);
    const blob = await response.blob();
    if (!active()) return;
    const url = URL.createObjectURL(blob);
    try {
      const link = anchor('', url);
      link.download = 'attachments.zip';
      link.hidden = true;
      panel.append(link);
      try { link.click(); } finally { link.remove(); }
      announce('ZIP 下载已开始。', 'good');
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
  }, '无法下载 ZIP'));
  toolbar.append(files, refresh, archive);
  content.append(
    element('p', 'attachment-hint', '可选择多个 JPG、JPEG、PNG、WebP、GIF、PDF、ZIP 文件，每个上传文件最多 10 MiB；ZIP 打包最多 20 个附件、总计 50 MiB。'),
    toolbar, optimizeLabel, stats, messages, results,
  );
  panel.append(element('summary', '', '附件库 · 上传与复用'), content);
  panel.addEventListener('toggle', () => {
    if (panel.open && !loaded) void refreshList();
  });
  updateControls();
  return panel;
}


async function dashboard(page, signal) {
  const top = element('div', 'admin-top');
  const messages = element('div');
  const layout = element('div', 'admin-layout');
  const sidebar = element('section', 'admin-sidebar');
  const sidebarHead = element('div', 'admin-sidebar-head');
  const entries = element('div');
  const editor = element('section', 'editor');
  let selectedId = null;
  let selectedVersion = 0;
  let articles = [];
  let saving = false;
  let listVersion = 0;
  let editorController;

  function expired() {
    editorController?.abort();
    login(page, signal, notice('登录已过期，请重新登录。', 'error'));
  }

  function handleFailure(target, error, fallback, retry) {
    if (signal.aborted || !target.isConnected) return;
    if (error.status === 401) {
      if (hasChanges()) target.replaceChildren(notice('登录已过期。请先复制未保存内容，再重新进入后台登录。', 'error'));
      else expired();
      return;
    }
    target.replaceChildren(notice(errorText(error, fallback), 'error', retry));
  }

  const logout = action('退出登录', async () => {
    if (saving || !confirmLeaving()) return;
    logout.disabled = true;
    messages.replaceChildren(notice('正在退出…'));
    try {
      await api('/api/admin/logout', signal, 'POST', {});
      if (!signal.aborted) {
        editorController?.abort();
        login(page, signal, notice('已退出登录。', 'good'));
      }
    } catch (error) {
      handleFailure(messages, error, '退出失败');
    } finally {
      logout.disabled = false;
    }
  });

  function renderList() {
    if (!articles.length) {
      entries.replaceChildren(element('p', 'section-count', '还没有文章。'));
      return;
    }
    const list = element('ul', 'admin-list');
    for (const article of articles) {
      const item = element('li');
      const button = element('button', 'admin-item');
      button.type = 'button';
      if (String(article.id) === selectedId) button.setAttribute('aria-current', 'true');
      button.append(element('span', '', article.title), badge(article.status));
      button.addEventListener('click', () => {
        if (!saving && selectedId !== String(article.id) && confirmLeaving()) void openArticle(String(article.id));
      });
      item.append(button);
      list.append(item);
    }
    entries.replaceChildren(list);
  }

  async function loadList(showLoading = false) {
    const version = ++listVersion;
    if (showLoading) entries.replaceChildren(notice('正在载入…'));
    try {
      const result = await api('/api/admin/articles', signal);
      if (signal.aborted || version !== listVersion || !entries.isConnected) return;
      articles = result.articles;
      renderList();
    } catch (error) {
      if (version === listVersion) handleFailure(entries, error, '无法载入文章', () => void loadList(true));
    }
  }

  async function openArticle(id) {
    editorController?.abort();
    const version = ++selectedVersion;
    selectedId = id;
    hasChanges = () => false;
    renderList();
    editor.replaceChildren(notice('正在载入文章…'));
    try {
      const { article } = await api(`/api/admin/articles/${encodeURIComponent(id)}`, signal);
      if (signal.aborted || version !== selectedVersion || !editor.isConnected) return;
      displayEditor(article);
      editor.querySelector('h2').focus();
    } catch (error) {
      if (version === selectedVersion) handleFailure(editor, error, '无法打开文章', () => void openArticle(id));
    }
  }

  function displayEditor(record, freshFocus = false) {
    editorController?.abort();
    const controller = new AbortController();
    editorController = controller;
    signal.addEventListener('abort', () => controller.abort(), { once: true, signal: controller.signal });
    selectedVersion++;
    let saved = record;
    selectedId = saved ? String(saved.id) : null;
    const head = panelHeading('THE WRITING DESK', saved ? '编辑文章' : '新建文章', null, 2);
    head.querySelector('h2').tabIndex = -1;
    const state = element('p');
    function showSavedState() {
      state.replaceChildren(saved ? badge(saved.status) : '尚未保存');
      if (saved?.status === 'published') state.append(' · ', anchor('查看公开文章 ↗', articlePath(saved.id)));
    }
    showSavedState();
    head.append(state);
    const form = element('form');
    const formMessages = element('div');
    const titleInput = element('input');
    titleInput.id = 'article-title';
    titleInput.required = true;
    titleInput.maxLength = 120;
    titleInput.value = saved?.title ?? '';
    const summaryInput = element('textarea');
    summaryInput.id = 'article-summary';
    summaryInput.rows = 2;
    summaryInput.maxLength = 300;
    summaryInput.value = saved?.summary ?? '';
    const bodyInput = element('textarea', 'markdown-input');
    bodyInput.id = 'article-body';
    bodyInput.rows = 12;
    bodyInput.maxLength = 50000;
    bodyInput.value = saved?.body ?? '';
    const controls = element('div', 'editor-actions');
    const preview = liveMarkdownPreview(bodyInput, controller.signal, handleFailure);
    const writing = element('div', 'editor-writing');
    writing.append(field('正文（Markdown）', bodyInput, '保留 Markdown 原文，输入后自动更新预览。'), preview.panel);
    function content() { return { title: titleInput.value, summary: summaryInput.value, body: bodyInput.value }; }
    hasChanges = () => {
      const fields = content();
      return Object.keys(fields).some((key) => fields[key] !== (saved?.[key] ?? ''));
    };
    function updateButtons() {
      draft.textContent = saved?.status === 'published' ? '转为草稿' : '保存草稿';
      publish.textContent = saved?.status === 'published' ? '保存并更新' : '发布文章';
    }
    async function save(status) {
      if (saving || !form.reportValidity()) return;
      if (status === 'published' && !bodyInput.value.trim()) {
        formMessages.replaceChildren(notice('发布前，请填写正文。', 'error'));
        bodyInput.focus();
        return;
      }
      if (status === 'draft' && saved?.status === 'published' && !window.confirm('转为草稿后，读者将无法访问这篇文章。确定继续吗？')) return;
      const fields = content();
      saving = true;
      logout.disabled = true;
      draft.disabled = publish.disabled = true;
      for (const input of [titleInput, summaryInput, bodyInput]) input.readOnly = true;
      formMessages.replaceChildren(notice('正在保存…'));
      try {
        const path = saved ? `/api/admin/articles/${encodeURIComponent(saved.id)}` : "/api/admin/articles";
        const { article } = await api(path, signal, saved ? 'PUT' : 'POST', { ...fields, status });
        if (signal.aborted || !form.isConnected) return;
        saved = { ...fields, status, ...article };
        selectedId = String(saved.id);
        titleInput.value = saved.title;
        summaryInput.value = saved.summary;
        if (bodyInput.value !== saved.body) {
          bodyInput.value = saved.body;
          preview.schedule(true);
        }
        head.querySelector('h2').textContent = '编辑文章';
        updateButtons();
        showSavedState();
        formMessages.replaceChildren(notice(status === 'published' ? '文章已发布。' : '草稿已保存。', 'good'));
        void loadList();
      } catch (error) {
        handleFailure(formMessages, error, '保存失败');
      } finally {
        saving = false;
        logout.disabled = false;
        draft.disabled = publish.disabled = false;
        for (const input of [titleInput, summaryInput, bodyInput]) input.readOnly = false;
      }
    }
    const draft = action('保存草稿', () => void save('draft'));
    const publish = action('发布文章', () => void save('published'), true);
    form.addEventListener('submit', (event) => { event.preventDefault(); });
    controls.append(draft, publish);
    updateButtons();
    form.append(
      field('标题（必填）', titleInput), field('摘要', summaryInput, '用于首页文章卡片。'),
      markdownGuide(), writing,
      attachmentLibrary(bodyInput, controller.signal, handleFailure),
      controls, formMessages,
    );
    editor.replaceChildren(head, form);
    preview.schedule(true);
    if (freshFocus) titleInput.focus();
  }

  top.append(panelHeading('03 / THE STUDIO', '写作后台', '边写 Markdown，边看排版，再发布到纸间。'), logout);
  sidebarHead.append(element('h2', '', '文章'), action('新建', () => {
    if (!saving && confirmLeaving()) {
      displayEditor(null, true);
      renderList();
    }
  }));
  sidebar.append(sidebarHead, entries);
  layout.append(sidebar, editor);
  page.replaceChildren(top, messages, layout);
  displayEditor(null);
  await loadList(true);
}

function routePath(pathname) {
  return pathname.replace(/\/+$/, '') || '/';
}

function focusLocation(moveFocus) {
  const hash = location.hash.slice(1);
  const target = hash && document.getElementById(hash);
  if (target) {
    target.scrollIntoView();
    if (moveFocus) target.focus({ preventScroll: true });
  } else if (moveFocus) {
    window.scrollTo(0, 0);
    main.focus({ preventScroll: true });
  }
}

async function renderRoute(moveFocus = false) {
  currentPage?.abort();
  const controller = new AbortController();
  currentPage = controller;
  hasChanges = () => false;
  activeLocation = new URL(location.href);
  const path = routePath(location.pathname);
  const { signal } = controller;
  title();
  if (snapshot) {
    if (snapshot.article) await reading(snapshot.article.id, signal);
    else await home(signal);
    if (!signal.aborted) focusLocation(moveFocus);
    return;
  }
  if (path === '/admin') adminNav.setAttribute('aria-current', 'page');
  else adminNav.removeAttribute('aria-current');
  if (path === '/') {
    const ready = home(signal);
    focusLocation(moveFocus);
    await ready;
    return;
  }
  if (path === '/admin') await admin(signal);
  else {
    const match = /^\/articles\/([^/]+)$/.exec(path);
    let id;
    if (match) {
      try { id = decodeURIComponent(match[1]); } catch { /* malformed path */ }
    }
    if (id) await reading(id, signal);
    else statePage('页面不存在', '请返回首页浏览公开文章。');
  }
  if (!signal.aborted) focusLocation(moveFocus);
}

document.addEventListener('click', (event) => {
  if (snapshot || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest('a[href]');
  if (!link || link.target || link.hasAttribute('download')) return;
  const url = new URL(link.href);
  if (url.origin !== location.origin || url.search) return;
  const path = routePath(url.pathname);
  if (path !== '/' && path !== '/admin' && !/^\/articles\/[^/]+$/.test(path)) return;
  if (path === routePath(location.pathname)) return;
  event.preventDefault();
  if (!confirmLeaving()) return;
  history.pushState({}, '', url);
  void renderRoute(true);
});
window.addEventListener('beforeunload', (event) => {
  if (!hasChanges()) return;
  event.preventDefault();
  event.returnValue = '';
});
window.addEventListener('popstate', () => {
  if (routePath(location.pathname) === routePath(activeLocation.pathname)) return;
  if (confirmLeaving()) void renderRoute(true);
  else history.pushState({}, '', activeLocation);
});
void renderRoute();
