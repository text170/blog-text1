'use strict';

const main = document.querySelector('#main');
const adminNav = document.querySelector('.nav-admin');
const storageNav = document.querySelector('.nav-storage');
const staticTemplate = document.querySelector("#static-blog");
const snapshot = staticTemplate ? JSON.parse(staticTemplate.content.textContent) : null;
const sessionChanges = !snapshot && 'BroadcastChannel' in window ? new BroadcastChannel('paper-pixels:session') : null;
const siteHome = snapshot ? new URL(".", document.currentScript.src).pathname : "/";
const siteTitle = '纸间 · Paper & Pixels';
const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone: 'Asia/Shanghai' });
let currentPage;
const editing = { hasChanges: () => false };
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
  '  <div class="section-head">',
  '    <div class="archive-heading"><p class="eyebrow">01 / THE ARCHIVE</p><h2 id="archive-title">最新文章</h2><p class="section-count" id="entry-count" role="status"></p></div>',
  '    <form class="archive-filters" role="search" aria-label="搜索文章" hidden>',
  '      <label class="archive-search">',
  '        <svg width="18" height="18" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="m12.5 12.5 5.5 5.5"/></svg>',
  '        <input type="search" id="entry-search" aria-label="搜索标题或摘要" placeholder="搜索标题或摘要" maxlength="420">',
  '      </label>',
  '      <select id="entry-year" aria-label="按年份筛选"><option value="">全部年份</option></select>',
  '      <button type="reset" class="text-action" disabled>重置</button>',
  '    </form>',
  '  </div>',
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

function searchText(text) {
  return text.normalize('NFKC').trim().toLowerCase();
}

function showEntries(articles, count, results) {
  if (!articles.length) {
    count.textContent = '共 0 篇';
    results.replaceChildren(notice('还没有公开文章，欢迎过些时候再来看看。'));
    return;
  }
  const filters = main.querySelector('.archive-filters');
  const search = filters.querySelector('#entry-search');
  const year = filters.querySelector('#entry-year');
  const reset = filters.querySelector('button');
  const formatYear = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Asia/Shanghai' });
  const entries = articles.map((article, index) => {
    const date = Date.parse(article.publishedAt);
    return {
      article, index,
      year: Number.isNaN(date) ? '' : formatYear.format(date),
      text: searchText(`${article.title}\n${article.summary ?? ''}`),
    };
  });
  for (const value of new Set(entries.map(entry => entry.year))) {
    if (value) year.add(new Option(`${value} 年`, value));
  }

  function filter() {
    const query = searchText(search.value);
    const terms = query.split(/\s+/);
    const matches = entries.filter(entry => (!year.value || entry.year === year.value)
      && terms.every(term => entry.text.includes(term)));
    reset.disabled = !search.value && !year.value;
    count.textContent = `${query || year.value ? '找到' : '共'} ${matches.length} 篇`;
    if (!matches.length) {
      results.replaceChildren(notice('没有匹配的文章，试试其他关键词或年份。'));
      return;
    }
    const list = element('ul', 'entries');
    const more = action('加载更多', () => appendBatch(true));
    more.classList.add('more-entries');
    let shown = 0;
    function appendBatch(focus = false) {
      const batch = matches.slice(shown, shown + 12).map(({ article, index }) => entryCard(article, index));
      shown += batch.length;
      list.append(...batch);
      more.hidden = shown === matches.length;
      if (focus) batch[0].querySelector('a').focus({ preventScroll: true });
    }
    appendBatch();
    results.replaceChildren(list, more);
  }

  search.addEventListener('input', event => { if (!event.isComposing) filter(); });
  search.addEventListener('compositionend', filter);
  year.addEventListener('change', filter);
  filters.addEventListener('reset', event => {
    event.preventDefault();
    search.value = year.value = '';
    filter();
    search.focus();
  });
  filters.addEventListener('submit', event => {
    event.preventDefault();
    results.querySelector('.entry a')?.focus();
  });
  filters.hidden = false;
  filter();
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
      showEntries(articles, count, results);
    } catch (error) {
      if (!signal.aborted) results.replaceChildren(notice(errorText(error, '无法载入文章'), 'error', load));
    } finally {
      if (!signal.aborted) results.setAttribute('aria-busy', 'false');
    }
  }
  await load();
}

function readingTime(text) {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = text.replace(/\p{Script=Han}/gu, ' ').match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return `约 ${Math.max(1, Math.ceil(han / 300 + words / 200))} 分钟读完`;
}

function articleTools(id) {
  const tools = element('div', 'article-tools');
  const fallback = element('input');
  fallback.hidden = true;
  fallback.readOnly = true;
  fallback.setAttribute('aria-label', '请手动复制文章链接');
  fallback.value = new URL(articlePath(id), location.href).href;
  let timer;
  const copy = action('复制链接', async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(fallback.value);
      fallback.hidden = true;
      copy.textContent = '已复制';
      timer = setTimeout(() => { copy.textContent = '复制链接'; }, 2000);
    } catch {
      copy.textContent = '请手动复制';
      fallback.hidden = false;
      fallback.focus();
      fallback.select();
    }
  });
  copy.className = 'text-action copy-link';
  copy.setAttribute('aria-live', 'polite');
  tools.append(anchor('← 返回文章列表', `${siteHome}#articles`, 'back-link'), copy, fallback);
  return tools;
}

function appendContents(page, prose) {
  const headings = [...prose.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(heading => heading.textContent.trim());
  if (!headings.length) return;
  const contents = element('details', 'article-toc');
  contents.open = headings.length <= 8;
  const nav = element('nav');
  nav.setAttribute('aria-label', '文章目录');
  const levels = [];
  for (const [index, heading] of headings.entries()) {
    heading.id = `section-${index + 1}`;
    heading.tabIndex = -1;
    const level = Number(heading.tagName[1]);
    while (levels.length && levels.at(-1).level >= level) levels.pop();
    const parent = levels.at(-1)?.item ?? nav;
    if (parent.lastElementChild?.tagName !== 'OL') parent.append(element('ol'));
    const item = element('li');
    item.append(anchor(heading.textContent.trim(), `#${heading.id}`));
    parent.lastElementChild.append(item);
    levels.push({ level, item });
  }
  contents.append(element('summary', '', '文章目录'), nav);
  page.append(contents);
}

async function reading(id, signal) {
  // Static pages already contain the complete, sanitized article for no-JS readers.
  const rendered = snapshot?.article && main.querySelector('.reading-page > .prose');
  if (!rendered) statePage('文章', '正在载入文章…');
  try {
    const { article } = snapshot ?? await api(`/api${articlePath(id)}`, signal);
    if (signal.aborted) return;
    title(article.title);
    const page = element('article', 'reading-page');
    const head = element('header', 'article-head');
    const meta = element('div', 'article-meta');
    const prose = rendered || element('div', 'prose');
    if (!rendered) renderSanitizedMarkdown(prose, article.html);
    meta.append(publishedTime(article.publishedAt), ' · ', readingTime(prose.textContent));
    head.append(element('p', 'eyebrow', '02 / THE ARTICLE'), element('h1', '', article.title), meta);
    if (article.summary) head.append(element('p', '', article.summary));
    page.append(articleTools(article.id), head);
    appendContents(page, prose);
    page.append(prose);
    main.replaceChildren(page);
  } catch (error) {
    if (signal.aborted) return;
    if (error.status === 404) statePage('找不到这篇文章', '这篇文章尚未发布，或链接已失效。');
    else statePage('无法打开文章', errorText(error, '载入失败'), 'error', () => void renderRoute());
  }
}

function confirmLeaving() {
  return !editing.hasChanges() || window.confirm('当前文章有未保存的修改。确定要离开编辑吗？');
}

function isStorage(path) {
  return path === '/storage' || path === '/admin/cos';
}

async function privatePage(signal, storage) {
  const label = storage ? '对象存储' : '写作后台';
  title(label);
  main.replaceChildren();
  // Cookies are shared across tabs. Never leave the previous account's files on screen.
  sessionChanges?.addEventListener('message', () => {
    if (!editing.hasChanges()) void renderRoute();
  }, { signal });
  try {
    const mount = storage ? (await import('/objects.js')).mountStorage : (await import('/studio.js')).mountStudio;
    if (!signal.aborted) await mount(signal, {
      main, editing, element, anchor, action, api, jsonResponse, notice, errorText, publishedTime, articlePath, confirmLeaving, renderRoute,
      adminNav, sessionChanged: () => sessionChanges?.postMessage(null),
    });
  } catch (error) {
    if (!signal.aborted) statePage('无法加载' + label, errorText(error, '载入失败'), 'error', () => void renderRoute());
  }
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
  editing.hasChanges = () => false;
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
  const storage = isStorage(path);
  adminNav.hidden = storage;
  if (path === '/admin') adminNav.setAttribute('aria-current', 'page');
  else adminNav.removeAttribute('aria-current');
  if (storage) storageNav.setAttribute('aria-current', 'page');
  else storageNav.removeAttribute('aria-current');
  if (path === '/') {
    const ready = home(signal);
    focusLocation(moveFocus);
    await ready;
    return;
  }
  if (path === '/admin' || storage) await privatePage(signal, storage);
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
  if (path !== '/' && path !== '/admin' && !isStorage(path) && !/^\/articles\/[^/]+$/.test(path)) return;
  if (path === routePath(location.pathname)) return;
  event.preventDefault();
  if (!confirmLeaving()) return;
  history.pushState({}, '', url);
  void renderRoute(true);
});
window.addEventListener('beforeunload', (event) => {
  if (!editing.hasChanges()) return;
  event.preventDefault();
  event.returnValue = '';
});
window.addEventListener('popstate', () => {
  if (routePath(location.pathname) === routePath(activeLocation.pathname)) return;
  if (confirmLeaving()) void renderRoute(true);
  else history.pushState({}, '', activeLocation);
});
// A history restore can bypass initial loading and reuse an obsolete session.
window.addEventListener('pagehide', () => {
  if (!snapshot && isStorage(routePath(location.pathname))) {
    currentPage.abort();
    main.replaceChildren();
  }
});
window.addEventListener('pageshow', event => {
  if (event.persisted && !snapshot && isStorage(routePath(location.pathname))) void renderRoute();
});
void renderRoute();
