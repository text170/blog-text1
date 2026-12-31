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

async function api(path, signal, method, data) {
  const response = await fetch(path, {
    method: method || 'GET', signal, credentials: 'same-origin',
    headers: data === undefined ? { Accept: 'application/json' } : {
      Accept: 'application/json', 'Content-Type': 'application/json', 'X-Blog-Request': '1',
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const message = typeof result?.error === 'string' ? result.error : `请求失败（${response.status}）`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return result;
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
  form.append(panelHeading('03 / THE STUDIO', '写作后台', '登录后可以编辑草稿、预览 Markdown 和发布文章。'), messages, username, field('后台密码', password), submit);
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

  function expired() {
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
      if (!signal.aborted) login(page, signal, notice('已退出登录。', 'good'));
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
    const previewPanel = element('section', 'editor-preview');
    const previewHeading = element('h3', '', 'Markdown 预览');
    const previewResult = element('div', 'prose');
    previewHeading.id = 'preview-heading';
    previewPanel.id = 'markdown-preview';
    previewPanel.setAttribute('aria-labelledby', previewHeading.id);
    previewPanel.hidden = true;
    previewPanel.append(previewHeading, previewResult);
    let busy = false;
    function content() { return { title: titleInput.value, summary: summaryInput.value, body: bodyInput.value }; }
    hasChanges = () => {
      const fields = content();
      return Object.keys(fields).some((key) => fields[key] !== (saved?.[key] ?? ''));
    };
    function updateButtons() {
      draft.textContent = saved?.status === 'published' ? '转为草稿' : '保存草稿';
      publish.textContent = saved?.status === 'published' ? '保存并更新' : '发布文章';
    }
    function setBusy(value) {
      busy = value;
      for (const button of [draft, publish, preview]) button.disabled = value;
    }
    async function save(status) {
      if (busy || saving || !form.reportValidity()) return;
      if (status === 'published' && !bodyInput.value.trim()) {
        formMessages.replaceChildren(notice('发布前，请填写正文。', 'error'));
        bodyInput.focus();
        return;
      }
      if (status === 'draft' && saved?.status === 'published' && !window.confirm('转为草稿后，读者将无法访问这篇文章。确定继续吗？')) return;
      const fields = content();
      saving = true;
      logout.disabled = true;
      setBusy(true);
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
        bodyInput.value = saved.body;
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
        setBusy(false);
        for (const input of [titleInput, summaryInput, bodyInput]) input.readOnly = false;
      }
    }
    const draft = action('保存草稿', () => void save('draft'));
    const publish = action('发布文章', () => void save('published'), true);
    const preview = action('预览 Markdown', async () => {
      if (busy) return;
      setBusy(true);
      const body = bodyInput.value;
      previewPanel.hidden = false;
      preview.setAttribute('aria-expanded', 'true');
      previewResult.replaceChildren(notice('正在生成预览…'));
      try {
        const { html } = await api('/api/admin/preview', signal, 'POST', { body });
        if (signal.aborted || !previewPanel.isConnected) return;
        if (body !== bodyInput.value) previewResult.replaceChildren(notice('正文已有修改，请重新预览。'));
        else if (!html?.trim()) previewResult.replaceChildren(notice('正文暂无可预览的内容。'));
        else renderSanitizedMarkdown(previewResult, html);
      } catch (error) {
        handleFailure(previewResult, error, '无法生成预览');
      } finally {
        setBusy(false);
      }
    });
    preview.setAttribute('aria-controls', previewPanel.id);
    preview.setAttribute('aria-expanded', 'false');
    bodyInput.addEventListener('input', () => {
      if (!previewPanel.hidden) previewResult.replaceChildren(notice('正文已有修改，请重新预览。'));
    });
    form.addEventListener('submit', (event) => { event.preventDefault(); });
    controls.append(draft, publish, preview);
    updateButtons();
    form.append(
      field('标题（必填）', titleInput), field('摘要', summaryInput, '用于首页文章卡片。'),
      field('正文（Markdown）', bodyInput, '支持标题、引用、列表和代码块。'),
      controls, formMessages, previewPanel,
    );
    editor.replaceChildren(head, form);
    if (freshFocus) titleInput.focus();
  }

  top.append(panelHeading('03 / THE STUDIO', '写作后台', '编辑 Markdown，预览排版，再发布到纸间。'), logout);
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
