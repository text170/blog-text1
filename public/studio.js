import { mountAccount } from './account.js';

export function mountStudio(signal, ui) {
  const { main, editing, element, anchor, action, api, jsonResponse, notice, errorText, publishedTime, articlePath, confirmLeaving, renderRoute, sessionChanged, readingStats } = ui;

  function icon(path) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'studio-icon');
    svg.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(ns, 'path');
    line.setAttribute('d', path);
    svg.append(line);
    return svg;
  }
  const chevron = 'M6 9l6 6 6-6';

  function panelHeading(eyebrow, heading, description) {
    const panel = element('div', 'panel-heading');
    panel.append(element('p', 'eyebrow', eyebrow), element('h1', '', heading));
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

  function sourceWriter(source, onChange) {
    const input = element('textarea', 'markdown-input');
    input.id = 'article-source';
    input.addEventListener('input', onChange);
    input.rows = 12;
    input.maxLength = 50000;
    input.value = source;
    return {
      panel: field('Markdown 正文', input, '可视化编辑未加载。可以先编辑源码，刷新页面后重试。'),
      value: () => input.value, setValue: (next) => { input.value = next; },
      focus: () => input.focus(), setReadOnly: (value) => { input.readOnly = value; },
      insertAttachment(_asset, markdown) {
        if (input.readOnly || input.value.length - (input.selectionEnd - input.selectionStart) + markdown.length > input.maxLength) return false;
        input.setRangeText(markdown, input.selectionStart, input.selectionEnd, 'end');
        onChange();
        input.focus();
        return true;
      },
    };
  }

  async function admin(signal) {
    const css = element('link');
    css.rel = 'stylesheet';
    css.href = '/studio.css';
    document.head.append(css);
    signal.addEventListener('abort', () => css.remove(), { once: true });
    const page = element('section', 'admin-page studio');
    page.append(notice('正在检查登录状态…'));
    main.replaceChildren(page);
    try {
      const { user } = await ui.readSession(signal);
      if (signal.aborted) return;
      if (user?.role === 'admin') await dashboard(page, user, note => login(page, signal, note));
      else if (user) {
        // Older bookmarks still point to the administrator's sign-in page.
        history.replaceState(history.state, '', '/write');
        await renderRoute();
      } else login(page, signal);
    } catch (error) {
      if (!signal.aborted) page.replaceChildren(notice(errorText(error, '无法打开写作后台'), 'error', () => void renderRoute()));
    }
  }

  function login(page, signal, note) {
    editing.hasChanges = () => false;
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
    const passwordField = element('div', 'field studio-password');
    const label = element('label', '', '后台密码');
    label.htmlFor = password.id;
    const reveal = action('', () => {
      password.type = password.type === 'password' ? 'text' : 'password';
      reveal.setAttribute('aria-pressed', String(password.type === 'text'));
      reveal.title = password.type === 'text' ? '隐藏密码' : '显示密码';
    });
    reveal.title = '显示密码';
    reveal.setAttribute('aria-label', '显示密码');
    reveal.setAttribute('aria-pressed', 'false');
    reveal.append(icon('M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0'));
    passwordField.append(label, password, reveal);
    const submit = element('button', 'button button--primary', '登录');
    submit.type = 'submit';
    const heading = panelHeading('WRITING STUDIO', '写作后台', '登录后可以直接排版、保存草稿和发布文章。');
    form.append(heading, messages, username, passwordField, submit,
      anchor('使用普通账号写文章', '/write', 'studio-member-login'));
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
        const user = { username: 'admin', role: 'admin' };
        ui.showAccount(user);
        sessionChanged();
        password.value = '';
        await dashboard(page, user, note => login(page, signal, note));
      } catch (error) {
        if (signal.aborted) return;
        messages.replaceChildren(notice(errorText(error, '登录失败'), 'error'));
        password.value = '';
        password.type = 'password';
        reveal.setAttribute('aria-pressed', 'false');
        reveal.title = '显示密码';
        password.focus();
      } finally {
        submit.disabled = false;
      }
    });
  }

  function badge(status) {
    return status === 'published' ? element('span', 'badge badge--published', '已发布') : element('span', 'badge', '草稿');
  }

  function downloadFile(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = anchor('', url);
    link.download = name;
    link.hidden = true;
    main.append(link);
    try { link.click(); } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
  }

  function downloadMarkdown({ title, summary, body, mood, visibility }, author) {
    title = title.trim() || '未命名文章';
    const filename = title.replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, '-');
    const escape = text => text.replace(/[\\`*_~[\]<>]/g, '\\$&');
    const metadata = ['---', 'author: ' + JSON.stringify(author), ...(mood ? ['mood: ' + mood] : []), 'visibility: ' + visibility, '---'];
    const parts = [metadata.join('\n'), '# ' + escape(title)];
    if (summary.trim()) parts.push('> ' + escape(summary.trim()).replaceAll('\n', '\n> '));
    parts.push(body);
    const blob = new Blob([parts.join('\n\n')], { type: 'text/markdown;charset=utf-8' });
    downloadFile(blob, '纸间-' + Array.from(filename).slice(0, 60).join('') + '.md');
  }

  // In source mode, estimate locally without counting image payloads or link destinations.
  function sourceText(markdown) {
    return markdown.replace(/data:image\/[\w.+-]+;base64,[\w+/=]+/gi, ' ')
      .replace(/!\[[^\[\]\n]*\]\([^()\n]*\)|\]\([^()\n]*\)|<[^<>\n]+>/g, ' ');
  }

  const attachmentPath = '/api/writer/attachments';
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

  function attachmentLibrary(writer, signal, handleFailure, authorHeaders) {
    const panel = element('details', 'attachment-library');
    const content = element('div', 'attachment-content');
    const storage = element('strong');
    storage.setAttribute('aria-live', 'polite');
    const hint = element('p', 'attachment-hint');
    hint.append(storage, '可选择多个 JPG、JPEG、PNG、WebP、GIF、PDF、ZIP 文件，每个上传文件最多 10 MiB；ZIP 打包最多 20 个附件、总计 50 MiB。');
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
      if (active() && !writer.insertAttachment(asset, attachmentMarkdown(asset))) {
        announce('当前位置无法插入附件，或正文已达长度上限。', 'error');
      }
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
        loaded = false;
        storage.textContent = '';
        announce('正在载入附件库…');
        const result = await api(attachmentPath, signal, 'GET', undefined, authorHeaders);
        if (!active()) return;
        attachments = result.attachments;
        const available = new Set(attachments.map(({ key }) => key));
        for (const key of selection) if (!available.has(key)) selection.delete(key);
        messages.replaceChildren();
        render();
        if (result.storage === 'cos') storage.textContent = '新附件保存到腾讯云 COS。';
        if (result.storage === 'local') storage.textContent = '新附件保存在服务器本地。';
        if (result.partial) announce('暂时无法读取云端附件，目前只显示服务器本地文件。', 'error');
        loaded = true;
      }, '无法载入附件库', refreshList);
    }
    function remove(asset) {
      if (busy || !window.confirm(`确定删除“${asset.name}”？仍被已保存文章引用的附件不会被删除。`)) return;
      return run(async () => {
        await api(`${attachmentPath}/${encodeURIComponent(asset.key)}`, signal, 'DELETE', {}, authorHeaders);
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
              headers: { ...authorHeaders, Accept: 'application/json', 'Content-Type': 'application/octet-stream',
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
        headers: { ...authorHeaders, Accept: 'application/zip', 'Content-Type': 'application/json', 'X-Blog-Request': '1' },
        body: JSON.stringify({ keys: [...selection] }),
      });
      if (!response.ok) await jsonResponse(response);
      const blob = await response.blob();
      if (!active()) return;
      downloadFile(blob, 'attachments.zip');
      announce('ZIP 下载已开始。', 'good');
    }, '无法下载 ZIP'));
    toolbar.append(files, refresh, archive);
    content.append(hint, toolbar, optimizeLabel, stats, messages, results);
    const summary = element('summary', '', '附件库');
    summary.prepend(icon('M20 11l-8 8a6 6 0 0 1-8.5-8.5L11 3a4 4 0 0 1 5.7 5.7l-7.6 7.6a2 2 0 0 1-2.8-2.8L14 6'));
    summary.append(element('span', '', '上传与复用'), icon(chevron));
    panel.append(summary, content);
    panel.addEventListener('toggle', () => {
      if (panel.open && !loaded) void refreshList();
    });
    updateControls();
    return panel;
  }


  async function dashboard(page, user, showLogin) {
    page.classList.add('studio');
    // The cookie may switch accounts in another tab while a draft is open.
    const authorHeaders = { 'X-Blog-Author': encodeURIComponent(user.username) };
    const request = (path, method, data) => api('/api/writer' + path, signal, method, data, authorHeaders);
    const [{ default: writing }, { moods }] = await Promise.all([
      import('/writing-editor.bundle.js').catch(() => ({})), request('/moods'),
    ]);
    const audience = { public: '公开', friends: '我的朋友可见', private: '仅自己可见' };
    if (signal.aborted) return;
    const top = element('div', 'admin-top');
    const messages = element('div');
    const layout = element('div', 'admin-layout');
    const sidebar = element('section', 'admin-sidebar');
    const sidebarHead = element('div', 'admin-sidebar-head');
    const entries = element('div');
    entries.id = 'studio-articles';
    const count = element('span', 'studio-count');
    const compact = matchMedia('(max-width: 800px)');
    const toggle = action('我的文章', () => setListOpen(entries.hidden));
    toggle.setAttribute('aria-controls', entries.id);
    toggle.append(count, icon(chevron));
    function setListOpen(open) {
      toggle.setAttribute('aria-expanded', String(open));
      entries.hidden = !open;
    }
    setListOpen(!compact.matches);
    compact.addEventListener('change', () => setListOpen(!compact.matches), { signal });
    const editor = element('section', 'editor');
    let selectedId = null;
    let selectedVersion = 0;
    let articles = [];
    let saving = false;
    let listVersion = 0;
    let editorController;

    function expired() {
      editorController?.abort();
      editing.hasChanges = () => false;
      showLogin(notice('登录已过期，请重新登录。', 'error'));
    }

    function handleFailure(target, error, fallback, retry) {
      if (signal.aborted || !target.isConnected) return;
      if (error.status === 401) {
        if (editing.hasChanges()) target.replaceChildren(notice('登录已过期。请先下载 Markdown 保留修改，再重新登录。', 'error'));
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
        const session = await api('/api/auth/logout', signal, 'POST', {});
        if (!signal.aborted) {
          sessionChanged();
          ui.showAccount(null, session.registrationEnabled);
          editorController?.abort();
          editing.hasChanges = () => false;
          showLogin(notice('已退出登录。', 'good'));
        }
      } catch (error) {
        handleFailure(messages, error, '退出失败');
      } finally {
        logout.disabled = false;
      }
    });

    function renderList() {
      count.textContent = articles.length;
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
        const meta = element('span', 'studio-meta');
        meta.append(badge(article.status), publishedTime(article.updatedAt));
        if (article.status === 'published' && article.visibility && article.visibility !== 'public') {
          meta.append(element('span', '', audience[article.visibility]));
        }
        button.append(element('span', '', article.title), meta);
        button.addEventListener('click', () => {
          if (saving || (selectedId !== String(article.id) && !confirmLeaving())) return;
          if (compact.matches) setListOpen(false);
          if (selectedId !== String(article.id)) void openArticle(String(article.id));
          else editor.querySelector('h2')?.focus();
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
        const result = await request('/articles');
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
      editing.hasChanges = () => false;
      renderList();
      editor.replaceChildren(notice('正在载入文章…'));
      try {
        const { article } = await request(`/articles/${encodeURIComponent(id)}`);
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
      const head = element('div', 'studio-head');
      const heading = element('h2', '', saved ? '编辑文章' : '新建文章');
      heading.tabIndex = -1;
      const state = element('p', 'studio-state');
      function showSavedState() {
        state.replaceChildren(saved ? badge(saved.status) : '尚未保存');
        if (saved?.status === 'published') state.append(' · ', anchor(saved.visibility && saved.visibility !== 'public' ? '查看文章 ↗' : '查看公开文章 ↗', articlePath(saved.id)));
      }
      showSavedState();
      head.append(heading, state);
      const form = element('form');
      const formMessages = element('div');
      const titleInput = element('input');
      titleInput.id = 'article-title';
      titleInput.required = true;
      titleInput.maxLength = 120;
      titleInput.placeholder = '输入文章标题';
      titleInput.value = saved?.title ?? '';
      const summaryInput = element('textarea');
      summaryInput.id = 'article-summary';
      summaryInput.rows = 2;
      summaryInput.maxLength = 300;
      summaryInput.placeholder = '添加摘要，显示在首页文章列表中（选填）';
      summaryInput.value = saved?.summary ?? '';
      const labels = element('div', 'studio-labels');
      const mood = element('select');
      mood.add(new Option('不添加', ''));
      for (const value of moods) mood.add(new Option(value, value));
      mood.value = saved?.mood ?? '';
      const visibility = element('select');
      for (const [key, label] of Object.entries(audience)) visibility.add(new Option(label, key));
      visibility.value = saved?.visibility ?? 'public';
      labels.append(field('文章心情', mood), field('发布后可见范围', visibility));
      const body = saved?.body ?? '';
      function onChange() {
        formMessages.querySelector('.notice--good')?.remove();
      }
      titleInput.addEventListener('input', onChange);
      summaryInput.addEventListener('input', onChange);
      const footer = element('div', 'studio-footer');
      const stats = element('span', 'studio-stats');
      let statsTimer;
      function updateStats() {
        const text = writer.getText?.() ?? sourceText(writer.value());
        const { count, minutes } = readingStats(text);
        stats.textContent = count ? `${count} 字 · 约 ${minutes} 分钟读完` : '0 字';
      }
      function bodyChanged() {
        onChange();
        clearTimeout(statsTimer);
        statsTimer = setTimeout(updateStats, 150);
      }
      controller.signal.addEventListener('abort', () => clearTimeout(statsTimer), { once: true });
      const writer = writing?.createWritingEditor(body, { signal: controller.signal, onChange: bodyChanged }) ?? sourceWriter(body, bodyChanged);
      const controls = element('div', 'editor-actions');
      function content() {
        return { title: titleInput.value, summary: summaryInput.value, body: writer.value(), mood: mood.value, visibility: visibility.value };
      }
      const download = action('下载 Markdown', () => downloadMarkdown(content(), user.username));
      download.prepend(icon('M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5'));
      download.title = '下载当前内容，包含未保存的修改。附件只保留链接。';
      footer.append(stats, download);
      updateStats();
      editing.hasChanges = () => {
        const fields = content();
        return Object.keys(fields).some(key => fields[key] !== (saved?.[key] ?? (key === 'visibility' ? 'public' : '')));
      };
      function updateButtons() {
        const published = saved?.status === 'published';
        draft.textContent = published ? '转为草稿' : '保存草稿';
        publish.textContent = published ? '保存并更新' : '发布文章';
        if (visibility.value !== 'public') publish.textContent = published ? '保存修改' : visibility.value === 'friends' ? '发布 · 朋友可见' : '发布 · 仅自己可见';
        const shortcut = published ? publish : draft;
        const other = published ? draft : publish;
        shortcut.setAttribute('aria-keyshortcuts', 'Control+S Meta+S');
        shortcut.title = published ? 'Ctrl / ⌘ + S 确认后更新' : 'Ctrl / ⌘ + S 保存草稿';
        other.removeAttribute('aria-keyshortcuts');
        other.removeAttribute('title');
      }
      async function save(status) {
        if (saving || !form.reportValidity()) return;
        const fields = content();
        if (status === 'published' && !fields.body.trim()) {
          formMessages.replaceChildren(notice('发布前，请填写正文。', 'error'));
          writer.focus();
          return;
        }
        if (status === 'draft' && saved?.status === 'published' && !window.confirm('转为草稿后，读者将无法访问这篇文章。确定继续吗？')) return;
        if (status === 'published' && saved?.visibility && saved.visibility !== 'public' && fields.visibility === 'public'
            && !window.confirm('这篇文章将对所有读者公开，包括正文引用的附件。确定发布吗？')) return;
        saving = true;
        mood.disabled = visibility.disabled = true;
        logout.disabled = true;
        draft.disabled = publish.disabled = true;
        titleInput.readOnly = summaryInput.readOnly = true;
        writer.setReadOnly(true);
        formMessages.replaceChildren(notice('正在保存…'));
        try {
          const path = saved ? `/articles/${encodeURIComponent(saved.id)}` : '/articles';
          const { article } = await request(path, saved ? 'PUT' : 'POST', { ...fields, status });
          if (signal.aborted || !form.isConnected) return;
          saved = { ...fields, status, ...article };
          selectedId = String(saved.id);
          titleInput.value = saved.title;
          summaryInput.value = saved.summary;
          writer.setValue(saved.body);
          heading.textContent = '编辑文章';
          updateButtons();
          showSavedState();
          formMessages.replaceChildren(notice(status === 'published' ? '文章已发布。' : '草稿已保存。', 'good'));
          void loadList();
        } catch (error) {
          handleFailure(formMessages, error, '保存失败');
        } finally {
          saving = false;
          mood.disabled = visibility.disabled = false;
          logout.disabled = false;
          draft.disabled = publish.disabled = false;
          titleInput.readOnly = summaryInput.readOnly = false;
          if (!controller.signal.aborted) writer.setReadOnly(false);
        }
      }
      mood.addEventListener('change', onChange);
      visibility.addEventListener('change', () => { onChange(); updateButtons(); });
      const draft = action('保存草稿', () => void save('draft'));
      const publish = action('发布文章', () => void save('published'), true);
      document.addEventListener('keydown', event => {
        if (page.hidden || event.defaultPrevented || event.isComposing || event.altKey || event.shiftKey
          || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 's') return;
        event.preventDefault();
        if (event.repeat || saving || form.querySelector('dialog[open]')) return;
        if (saved?.status !== 'published') void save('draft');
        else if (window.confirm('这篇文章已发布。确定按所选可见范围保存修改吗？')) void save('published');
      }, { signal: controller.signal });
      form.addEventListener('submit', (event) => { event.preventDefault(); });
      controls.append(draft, publish);
      head.append(controls);
      updateButtons();
      form.append(
        head, formMessages, field('标题（必填）', titleInput), field('摘要', summaryInput),
        labels, writer.panel, footer, attachmentLibrary(writer, controller.signal, handleFailure, authorHeaders),
      );
      editor.replaceChildren(form);
      if (freshFocus) titleInput.focus();
    }

    const actions = element('div', 'editor-actions');
    const storage = anchor('对象存储', '/storage', 'button');
    storage.prepend(icon('M3 6a1 1 0 0 1 1-1h6l2 2h8a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1ZM3 10h18'));
    logout.prepend(icon('M11 4H4v16h7M9 12h12m-4-4 4 4-4 4'));
    if (user.role === 'admin') actions.append(storage);
    actions.append(logout);
    top.append(panelHeading('WRITING STUDIO', user.role === 'admin' ? '写作后台' : '写文章', '作者 · ' + user.username), actions);
    const listHeading = element('h2');
    listHeading.append(toggle);
    const create = action('新建', () => {
      if (!saving && confirmLeaving()) {
        if (compact.matches) setListOpen(false);
        displayEditor(null, true);
        renderList();
      }
    });
    create.prepend(icon('M12 5v14M5 12h14'));
    sidebarHead.append(listHeading, create);
    sidebar.append(sidebarHead, entries);
    layout.append(sidebar, editor);
    page.replaceChildren(top, messages, layout);
    displayEditor(null);
    await loadList(true);
  }

  if (/^\/admin\/?$/.test(location.pathname)) return admin(signal);
  return mountAccount(signal, ui, {
    label: '写文章', eyebrow: 'WRITING STUDIO', stylesheet: '/studio.css',
    description: '登录后可以保存草稿和发布文章。文章会署上你的用户名。',
    open: (page, _signal, _ui, user, showLogin) => dashboard(page, user, showLogin),
  });
}
