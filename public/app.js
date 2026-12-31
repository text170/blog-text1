'use strict';

const main = document.querySelector('#main');
const adminNav = document.querySelector('.nav-admin');
const accountNav = document.querySelector('.nav-account');
const moodNav = document.querySelector('.nav-moods');
const storageNav = document.querySelector('.nav-storage');
const staticTemplate = document.querySelector("#static-blog");
const snapshot = staticTemplate ? JSON.parse(staticTemplate.content.textContent) : null;
const sessionChanges = !snapshot && 'BroadcastChannel' in window ? new BroadcastChannel('paper-pixels:session') : null;
const siteHome = snapshot ? new URL(".", document.currentScript.src).pathname : "/";
const siteTitle = '纸间 · Paper & Pixels';
const timeZone = 'Asia/Shanghai';
const dates = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeZone });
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

async function api(path, signal, method, data, extraHeaders) {
  const response = await fetch(path, {
    method: method || 'GET', signal, credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(data === undefined ? {} : { 'Content-Type': 'application/json', 'X-Blog-Request': '1' }),
      ...extraHeaders,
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

const homeMarkup = `
  <header class="journal-intro">
    <div>
      <h1>在纸页与像素之间<span>。</span></h1>
      <p>关于设计、技术与日常的随笔。</p>
    </div>
    <time class="journal-clock" aria-live="off">
      <span class="clock-date"></span>
      <span class="clock-row">北京时间 <span class="clock-time"></span></span>
    </time>
  </header>
  <section id="articles" class="archive" aria-labelledby="archive-title" tabindex="-1">
    <div class="section-head">
      <div class="archive-heading"><h2 id="archive-title">最新文章</h2><p class="section-count" id="entry-count" role="status"></p></div>
      <button type="button" class="subscribe" aria-haspopup="dialog"><svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true"><circle cx="4" cy="16" r="1.6" fill="currentColor" stroke="none"/><path d="M3 9a8 8 0 0 1 8 8M3 3a14 14 0 0 1 14 14"/></svg>订阅更新</button>
      <form class="archive-filters" role="search" aria-label="搜索文章" hidden>
        <button type="button" class="bookmark-filter" aria-pressed="false" title="只看这个浏览器收藏的文章" hidden>我的收藏</button>
        <label class="archive-search">
          <svg width="18" height="18" viewBox="0 0 22 22" aria-hidden="true"><circle cx="9.5" cy="9.5" r="6.8"/><path d="m14.5 14.5 5 5"/></svg>
          <input type="search" id="entry-search" aria-label="搜索标题、作者、摘要或心情" placeholder="搜索文章、作者或心情" maxlength="450">
        </label>
        <label class="year-picker">
          <select id="entry-year" aria-label="按年份筛选"><option value="">全部年份</option></select>
          <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true"><path d="m4.5 7 4.5 4.5L13.5 7"/></svg>
        </label>
        <button type="reset" class="text-action reset-filter" hidden>清空筛选</button>
      </form>
    </div>
    <div id="entry-results" aria-busy="true"></div>
  </section>`;

function subscribeDialog() {
  const dialog = element('dialog', 'feed-dialog');
  dialog.setAttribute('aria-labelledby', 'feed-title');
  const heading = element('h2', '', '订阅纸间');
  heading.id = 'feed-title';
  const address = element('input');
  address.readOnly = true;
  address.setAttribute('aria-label', 'Atom 订阅地址');
  address.value = new URL(siteHome + 'feed.xml', location.href).href;
  address.onclick = () => address.select();
  const actions = element('div', 'dialog-actions');
  const copy = action('复制地址', async () => {
    try {
      await navigator.clipboard.writeText(address.value);
      copy.textContent = '已复制';
    } catch {
      address.select();
      copy.textContent = '请手动复制';
    }
  }, true);
  copy.setAttribute('aria-live', 'polite');
  actions.append(anchor('查看 Atom 源 ↗', address.value, 'feed-source'), action('关闭', () => dialog.close()), copy);
  dialog.append(heading, element('p', '', '将下方地址添加到你的 RSS 阅读器，即可收到新文章。'), address, actions);
  main.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
}

function startClock(signal) {
  const clock = main.querySelector('.journal-clock');
  const day = clock.querySelector('.clock-date');
  const time = clock.querySelector('.clock-time');
  const calendar = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'full', timeZone });
  const hours = new Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium', hourCycle: 'h23', timeZone });
  let timer;
  function update() {
    clearTimeout(timer);
    if (document.hidden) return;
    const now = new Date();
    clock.dateTime = now.toISOString();
    const dateLabel = calendar.format(now);
    if (day.textContent !== dateLabel) day.textContent = dateLabel;
    time.textContent = hours.format(now);
    timer = setTimeout(update, 1000 - now.getMilliseconds());
  }
  document.addEventListener('visibilitychange', update, { signal });
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  update();
}

function articleLabels(parent, article) {
  if (article.mood) parent.append(element('span', 'article-mood', article.mood));
  if (article.visibility) {
    parent.append(element('span', 'article-privacy', article.visibility === 'friends' ? '朋友可见' : '仅自己'));
  }
}

function byline(article) {
  return element('span', 'article-author', '作者 ' + (article.author ?? 'admin'));
}

function entryRow(article, index) {
  const entry = element('li', 'entry');
  const link = anchor('', articlePath(article.id));
  link.setAttribute('aria-labelledby', `entry-title-${index}`);
  const meta = element('div', 'entry-meta');
  meta.append(publishedTime(article.publishedAt), byline(article));
  const copy = element('div', 'entry-copy');
  const heading = element('h3', '', article.title);
  heading.id = `entry-title-${index}`;
  const arrow = element('span', 'entry-arrow');
  arrow.innerHTML = '<svg viewBox="0 0 20 20" width="20" height="20" aria-hidden="true"><path d="M4 16 16 4M5 4h11v11"/></svg>';
  articleLabels(heading, article);
  copy.append(heading);
  if (article.summary) copy.append(element('p', '', article.summary));
  link.append(meta, copy, arrow);
  entry.append(link);
  return entry;
}

function searchText(text) {
  return text.normalize('NFKC').trim().toLowerCase();
}

function showEntries(articles, count, results, signal) {
  if (!articles.length) {
    count.textContent = '共 0 篇';
    results.replaceChildren(notice('还没有公开文章，欢迎过些时候再来看看。'));
    return;
  }
  const filters = main.querySelector('.archive-filters');
  const search = filters.querySelector('#entry-search');
  const year = filters.querySelector('#entry-year');
  const reset = filters.querySelector('[type=reset]');
  const favorites = filters.querySelector('.bookmark-filter');
  const bookmarks = window.readingList?.bindFilter(favorites, filter, signal);
  favorites.hidden = !bookmarks;
  const formatYear = new Intl.DateTimeFormat('en', { year: 'numeric', timeZone });
  const entries = articles.map((article, index) => {
    const date = Date.parse(article.publishedAt);
    return {
      article, index,
      year: Number.isNaN(date) ? '' : formatYear.format(date),
      text: searchText(`${article.title}\n${article.author ?? 'admin'}\n${article.summary ?? ''}\n${article.mood ?? ''}`),
    };
  });
  for (const value of new Set(entries.map(entry => entry.year))) {
    if (value) year.add(new Option(`${value} 年`, value));
  }

  function filter() {
    const query = searchText(search.value);
    const terms = query.split(/\s+/);
    const savedOnly = bookmarks?.active;
    const matches = entries.filter(entry => (!savedOnly || window.readingList.includes(entry.article.id))
      && (!year.value || entry.year === year.value)
      && terms.every(term => entry.text.includes(term)));
    reset.hidden = !search.value && !year.value && !savedOnly;
    count.textContent = `${reset.hidden ? '共' : '找到'} ${matches.length} 篇`;
    if (!matches.length) {
      results.replaceChildren(notice(savedOnly && !query && !year.value
        ? '暂时没有可阅读的收藏。打开文章，点击「收藏文章」就能把它放在这里。'
        : '没有匹配的文章，试试清空筛选。'));
      return;
    }
    const list = element('ul', 'entries');
    const more = action('加载更多', () => appendBatch(true));
    more.classList.add('more-entries');
    let shown = 0;
    function appendBatch(focus = false) {
      const batch = matches.slice(shown, shown + 12).map(({ article, index }) => entryRow(article, index));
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
    bookmarks?.reset();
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

let recentTitles;
function rememberTitles(articles) {
  const titles = articles.map(({ id, title }) => ({ id, title }));
  recentTitles = titles.length <= 4096 && !articles.some(row => row.visibility) ? { titles, expires: Date.now() + 30000 } : null;
  return titles;
}

async function home(signal) {
  main.innerHTML = homeMarkup; // Static document markup only.
  startClock(signal);
  main.querySelector('.subscribe').addEventListener('click', subscribeDialog);
  const results = main.querySelector('#entry-results');
  const count = main.querySelector('#entry-count');
  async function load() {
    results.setAttribute('aria-busy', 'true');
    results.replaceChildren(notice('正在载入文章…'));
    try {
      const { articles } = snapshot ?? await api('/api/articles', signal);
      if (signal.aborted) return;
      if (!snapshot) rememberTitles(articles);
      showEntries(articles, count, results, signal);
    } catch (error) {
      if (!signal.aborted) results.replaceChildren(notice(errorText(error, '无法载入文章'), 'error', load));
    } finally {
      if (!signal.aborted) results.setAttribute('aria-busy', 'false');
    }
  }
  await load();
}

function readingStats(text) {
  const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
  const words = text.replace(/\p{Script=Han}/gu, ' ').match(/[\p{L}\p{N}]+/gu)?.length ?? 0;
  return { count: han + words, minutes: Math.max(1, Math.ceil(han / 300 + words / 200)) };
}

function readingProgress(page, prose, signal) {
  const bar = element('progress', 'reading-progress');
  bar.setAttribute('aria-label', '阅读进度');
  page.prepend(bar);
  function update() {
    const { top, height } = prose.getBoundingClientRect();
    const distance = height - window.innerHeight;
    bar.hidden = distance <= 0;
    if (!bar.hidden) bar.value = Math.min(1, Math.max(0, -top / distance));
  }
  const observer = new ResizeObserver(update);
  observer.observe(page);
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  window.addEventListener('scroll', update, { signal, passive: true });
  window.addEventListener('resize', update, { signal });
  update();
}

function adjacentArticles(end, id, signal) {
  const show = ({ older, newer }) => {
    for (const [item, label, direction] of [[older, '← 上一篇', 'prev'], [newer, '下一篇 →', 'next']]) {
      if (!item) continue;
      const link = anchor('', articlePath(item.id), 'reading-' + direction);
      link.rel = direction;
      link.append(element('span', '', label), element('strong', '', item.title));
      end.append(link);
    }
  };
  if (snapshot) return show(snapshot.adjacent || {});

  function fromList(titles) {
    const index = titles.findIndex(item => item.id === id);
    if (index >= 0) show({ older: titles[index + 1], newer: titles[index - 1] });
  }
  if (recentTitles?.expires > Date.now()) return fromList(recentTitles.titles);
  // Direct links should render without waiting for the archive or scanning COS.
  const observer = new IntersectionObserver(async ([entry]) => {
    if (!entry.isIntersecting || signal.aborted) return;
    observer.disconnect();
    try {
      const { articles } = await api('/api/articles', signal);
      if (!signal.aborted) fromList(rememberTitles(articles));
    } catch { /* The index link remains usable if this optional request fails. */ }
  }, { rootMargin: '400px' });
  observer.observe(end);
  signal.addEventListener('abort', () => observer.disconnect(), { once: true });
}

function articleTools(id, signal) {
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
  const print = action('打印', async () => {
    // Images well below the fold may still be waiting for a scroll.
    const pending = [...tools.closest('article').querySelectorAll('.prose img')]
      .filter(image => !image.complete);
    if (pending.length) {
      print.disabled = true;
      print.textContent = '准备打印…';
      let timer;
      try {
        const images = pending.map(async image => {
          image.loading = 'eager';
          await image.decode();
        });
        await Promise.race([Promise.allSettled(images), new Promise(resolve => { timer = setTimeout(resolve, 3500); })]);
      } finally {
        clearTimeout(timer);
        print.disabled = false;
        print.textContent = '打印';
      }
    }
    if (!signal.aborted) window.print();
  });
  print.className = 'text-action print-article';
  print.title = '打印文章或在打印窗口中另存为 PDF';
  const actions = element('div', 'reader-actions');
  if (window.readingList) actions.append(window.readingList.toggleButton(id, signal));
  actions.append(copy, print);
  tools.append(anchor('← 返回文章列表', `${siteHome}#articles`, 'back-link'), actions, fallback);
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
    meta.append(byline(article), ' · ', publishedTime(article.publishedAt), ' · ', `约 ${readingStats(prose.textContent).minutes} 分钟读完`);
    articleLabels(meta, article);
    head.append(meta, element('h1', '', article.title));
    if (article.summary) head.append(element('p', '', article.summary));
    page.append(articleTools(article.id, signal), head);
    appendContents(page, prose);
    const end = element('nav', 'reading-end');
    end.setAttribute('aria-label', '继续阅读');
    end.append(anchor('全部文章', siteHome + '#articles', 'reading-all'));
    page.append(prose, end);
    main.replaceChildren(page);
    readingProgress(page, prose, signal);
    adjacentArticles(end, article.id, signal);
  } catch (error) {
    if (signal.aborted) return;
    if (error.status === 404) statePage('找不到这篇文章', '这篇文章尚未发布，或链接已失效。');
    else statePage('无法打开文章', errorText(error, '载入失败'), 'error', () => void renderRoute());
  }
}

function confirmLeaving() {
  return !editing.hasChanges() || window.confirm('有未保存的修改，确定离开吗？');
}

function isStorage(path) {
  return path === '/storage' || path === '/admin/cos';
}

function isStudio(path) {
  return path === '/write' || path === '/admin';
}

let signedInAs;
function showAccount(user, registrationEnabled = true) {
  signedInAs = user?.username;
  storageNav.hidden = user?.role !== 'admin';
  accountNav.querySelector('span').textContent = user ? '账号管理' : registrationEnabled ? '登录 / 注册' : '登录';
  accountNav.title = user ? user.username + ' · 账号管理' : '账号中心';
  adminNav.href = user?.role === 'admin' ? '/admin' : '/write';
  adminNav.querySelector('span').textContent = user?.role === 'admin' ? '写作后台' : '写文章';
}

async function readSession(signal) {
  const session = await api('/api/auth/session', signal);
  if (!signal.aborted) showAccount(session.user, session.registrationEnabled);
  return session;
}

async function privatePage(signal, path) {
  recentTitles = null;
  const journal = path === '/moods';
  const center = path === '/account';
  const label = center ? '账号中心' : journal ? '心情手记' : isStorage(path) ? '对象存储'
    : path === '/write' ? '写文章' : '写作后台';
  title(label);
  main.replaceChildren();
  // A sign-out in another tab must hide the old account's work without losing unsaved text.
  let locked;
  let checkVersion = 0;
  async function sessionChange() {
    if (!isStudio(path) || !editing.hasChanges()) return renderRoute();
    const version = ++checkVersion;
    if (!locked) {
      const panel = main.firstElementChild;
      locked = { panel, author: signedInAs };
      panel.querySelectorAll('dialog[open]').forEach(dialog => dialog.close());
      panel.hidden = true;
      const message = notice('登录状态已改变，未保存的正文已隐藏。请在新标签页登录原账号后继续。');
      const login = anchor('打开账号中心', '/account', 'text-action');
      login.target = '_blank';
      login.rel = 'noopener';
      message.append(' ', login, action('重新检查', sessionChange));
      main.prepend(message);
    }
    const session = await readSession(signal).catch(() => null);
    if (signal.aborted || version !== checkVersion || !session?.user || session.user.username !== locked?.author) return;
    locked.panel.hidden = false;
    main.firstElementChild.remove();
    locked = null;
  }
  sessionChanges?.addEventListener('message', sessionChange, { signal });
  try {
    const mount = center ? (await import('/center.js')).mountCenter
      : journal ? (await import('/moods.js')).mountMoods
      : isStorage(path) ? (await import('/objects.js')).mountStorage : (await import('/studio.js')).mountStudio;
    if (!signal.aborted) await mount(signal, {
      main, editing, element, anchor, action, api, jsonResponse, notice, errorText, publishedTime, articlePath, confirmLeaving, renderRoute,
      adminNav, readingStats, showAccount, readSession, sessionChanged: () => sessionChanges?.postMessage(null),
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

function updateNavigation() {
  const onArticle = snapshot?.article || routePath(location.pathname).startsWith('/articles/');
  const home = snapshot ? !snapshot.article : routePath(location.pathname) === '/';
  const current = location.hash === '#about' ? 'about' : onArticle || (home && location.hash === '#articles')
    ? 'articles' : home ? 'home' : null;
  for (const name of ['home', 'articles', 'about']) {
    const link = document.querySelector('.nav-' + name);
    if (name === current) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  }
}
window.addEventListener('hashchange', updateNavigation);

async function renderRoute(moveFocus = false) {
  currentPage?.abort();
  const controller = new AbortController();
  currentPage = controller;
  editing.hasChanges = () => false;
  activeLocation = new URL(location.href);
  const path = routePath(location.pathname);
  const { signal } = controller;
  title();
  updateNavigation();
  if (snapshot) {
    if (snapshot.article) await reading(snapshot.article.id, signal);
    else await home(signal);
    if (!signal.aborted) focusLocation(moveFocus);
    return;
  }
  const storage = isStorage(path);
  if (path === '/account') accountNav.setAttribute('aria-current', 'page');
  else accountNav.removeAttribute('aria-current');
  if (path === '/moods') moodNav.setAttribute('aria-current', 'page');
  else moodNav.removeAttribute('aria-current');
  if (isStudio(path)) adminNav.setAttribute('aria-current', 'page');
  else adminNav.removeAttribute('aria-current');
  if (storage) storageNav.setAttribute('aria-current', 'page');
  else storageNav.removeAttribute('aria-current');
  if (path === '/' || path.startsWith('/articles/')) {
    void readSession(signal).catch(() => { if (!signal.aborted) showAccount(null); });
    sessionChanges?.addEventListener('message', () => {
      recentTitles = null;
      void renderRoute();
    }, { signal });
  }
  if (path === '/') {
    const ready = home(signal);
    focusLocation(moveFocus);
    await ready;
    return;
  }
  if (isStudio(path) || storage || path === '/moods' || path === '/account') await privatePage(signal, path);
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
  if (path !== '/' && !isStudio(path) && path !== '/account' && path !== '/moods' && !isStorage(path) && !/^\/articles\/[^/]+$/.test(path)) return;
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
function clearOnHide() {
  const path = routePath(location.pathname);
  return !snapshot && (isStudio(path) || isStorage(path) || path === '/account' || path === '/moods' || !!main.querySelector('.article-privacy'));
}
let refreshOnRestore = false;
window.addEventListener('pagehide', () => {
  refreshOnRestore = clearOnHide();
  if (refreshOnRestore) {
    currentPage.abort();
    showAccount(null);
    main.replaceChildren();
  }
});
window.addEventListener('pageshow', event => {
  if (event.persisted && refreshOnRestore) void renderRoute();
});
void renderRoute();
