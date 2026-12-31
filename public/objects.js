import { mountAttachmentSettings } from './attachment-settings.js';
import { bindSecurity } from './security.js';

const endpoint = '/api/objects';
const folder = key => key.endsWith('/');
const filename = key => key.replace(/\/$/, '').split('/').at(-1);
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const size = n => n < 1024 ? n + ' B' : n < 1048576 ? +(n / 1024).toFixed(1) + ' KiB' : +(n / 1048576).toFixed(2) + ' MiB';
const byName = new Intl.Collator('zh-CN', { numeric: true });

// Categories are display hints only. The preview uses its own stricter allowlist.
function category(key) {
  if (folder(key)) return 'folder';
  if (/\.(png|jpe?g|gif|webp|avif|heic|bmp|tiff?|svg)$/i.test(key)) return 'image';
  if (/\.(pdf|docx?|pptx?|xlsx?|md|txt|csv|json|log|od[stp]|rtf)$/i.test(key)) return 'doc';
  if (/\.(zip|tar|gz|tgz|bz2|xz|7z|rar)$/i.test(key)) return 'archive';
  if (/\.(mp[34]|m4[av]|aac|ogg|flac|wav|webm|mov|mkv|avi)$/i.test(key)) return 'media';
  return 'other';
}

const paths = {
  upload: 'M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4M12 15V3m-5 5 5-5 5 5',
  download: 'M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3M12 3v12m-5-5 5 5 5-5',
  folder: 'M2 7V5a1 1 0 0 1 1-1h6l2.5 3H21a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7ZM2 10h20',
  create: 'M2 7V5a1 1 0 0 1 1-1h6l2.5 3H21a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V7ZM9 13.5h6M12 10.5v6',
  search: 'M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 0 1 15 0ZM16 16l5 5',
  refresh: 'M20 9a8.5 8.5 0 0 0-15-2M20 4v5h-5M4 15a8.5 8.5 0 0 0 15 2M4 20v-5h5',
  remove: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
  exit: 'M10 4H4v16h6M9 12h12m-4-4 4 4-4 4',
  archive: 'M2 4h20v5H2zM4 9v11h16V9M9 13h6',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5M8.5 12h7m-7 4h5',
  image: 'M3 4h18v16H3zM3 17l5-5 4 4 5-6 4 5M11 8a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z',
};

function icon(name, width = 18) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name]);
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', width);
  svg.setAttribute('height', width);
  svg.setAttribute('class', 'obj-icon obj-' + name);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(path);
  return svg;
}

export async function mountStorage(signal, ui) {
  const { main, readSession, element, anchor, notice } = ui;
  const page = element('section', 'admin-page');
  page.append(notice('正在检查登录状态…'));
  main.replaceChildren(page);
  const { user } = await readSession(signal);
  if (signal.aborted) return;
  if (user?.role !== 'admin') {
    page.replaceChildren(element('h1', '', '仅管理员可管理存储'),
      notice(user ? '当前账号无权访问存储管理。' : '请使用管理员账号登录后再访问。'),
      user ? anchor('返回账号中心', '/account', 'button') : anchor('管理员登录', '/admin', 'button button--primary'));
    return;
  }
  const css = element('link');
  css.rel = 'stylesheet';
  css.href = '/objects.css';
  document.head.append(css);
  signal.addEventListener('abort', () => css.remove(), { once: true });
  return mountObjects(page, signal, ui, user);
}

async function mountObjects(page, signal, ui, user) {
  const { action, anchor, api, element, errorText, jsonResponse, notice, sessionChanged } = ui;
  const panel = element('section', 'objects');
  // Static markup only. All object names and messages below use textContent.
  panel.innerHTML = `
    <div class="obj-heading">
      <div><p class="eyebrow">OBJECT STORAGE</p><h1>对象存储</h1></div>
      <div class="obj-actions">
        <span class="obj-identity"><strong></strong><span class="badge">管理员</span></span>
        <button type="button" class="text-action" id="obj-security" aria-haspopup="dialog">账号安全</button>
        <button class="button" id="obj-exit">退出登录</button>
      </div>
    </div>
    <div class="obj-summary">
      <div class="obj-space">
        <div class="obj-mode" role="group" aria-label="管理员文件空间" aria-describedby="obj-hint">
          <button type="button" data-mode="local" aria-pressed="true">服务器本地</button>
          <button type="button" data-mode="cos" aria-pressed="false" disabled>腾讯云 COS</button>
        </div>
        <p id="obj-hint"></p>
        <p id="obj-setup" hidden>启用 COS 请在 .env 中配置 OBJECT_COS_BUCKET、OBJECT_COS_REGION 和访问密钥，然后重启博客。</p>
      </div>
      <div class="obj-volume">
        <div><span id="obj-total"></span><span id="obj-usage">正在读取容量…</span></div>
        <progress value="0" max="1" aria-label="已使用空间"></progress>
      </div>
    </div>
    <div class="obj-bar">
      <div class="obj-actions">
        <button id="obj-upload" class="button button--primary">上传文件</button>
        <input id="obj-files" type="file" multiple hidden>
        <button id="obj-create" class="button">新建文件夹</button>
        <button id="obj-refresh" class="text-action" aria-label="刷新" title="刷新"><span>刷新</span></button>
      </div>
      <label class="obj-search-field">
        <input id="obj-search" type="search" placeholder="搜索全部文件和文件夹" aria-label="搜索全部文件和文件夹" maxlength="200">
      </label>
    </div>
    <div id="obj-message" aria-live="polite"></div>
    <section class="obj-box" aria-label="对象列表">
      <div class="obj-path"><nav aria-label="当前路径"></nav>
        <div class="obj-filters">
          <select id="obj-kind" aria-label="按类型筛选">
            <option value="">全部类型</option><option value="folder">文件夹</option>
            <option value="image">图片</option><option value="doc">文档</option>
            <option value="media">音视频</option><option value="archive">压缩包</option><option value="other">其他文件</option>
          </select>
          <select id="obj-sort" aria-label="排序"><option value="date">最近更新</option><option value="name">按名称</option><option value="size">从大到小</option></select>
        </div>
      </div>
      <div class="obj-columns" aria-hidden="true" hidden><span>名称</span><span>大小</span><span>更新时间</span><span>操作</span></div>
      <ul class="obj-list"></ul>
      <div class="obj-bottom"><span id="obj-count" role="status"></span><span id="obj-upload-hint">支持拖放上传，单个文件最多 10 MiB</span></div>
    </section>`;
  page.replaceChildren(panel);
  const find = selector => panel.querySelector(selector);
  mountAttachmentSettings(panel, signal, ui);
  for (const name of ['upload', 'create', 'refresh', 'exit']) find('#obj-' + name).prepend(icon(name));
  find('.obj-search-field').prepend(icon('search'));
  find('.obj-identity strong').textContent = user.username;
  const modes = find('.obj-mode');
  const list = find('.obj-list');
  const search = find('#obj-search');
  const sort = find('#obj-sort');
  const kind = find('#obj-kind');
  const picker = find('#obj-files');
  const message = find('#obj-message');
  const files = find('.obj-box');
  const security = find('#obj-security');
  let objects = [], limits, prefix = '', busy = false;
  let mode = 'local', canUpload = false, canDelete = false;
  const route = (suffix = '') => endpoint + suffix + '?mode=' + mode;
  const downloadPath = key => route('/download') + '&key=' + encodeURIComponent(key);
  const active = () => !signal.aborted && panel.isConnected;
  const tell = (text, kind, retry) => message.replaceChildren(notice(text, kind, retry));
  const signin = () => ui.renderRoute();

  async function run(task) {
    if (busy || !active()) return;
    busy = true;
    message.replaceChildren();
    panel.setAttribute('aria-busy', 'true');
    modes.inert = files.inert = find('.obj-bar').inert = security.disabled = find('#obj-exit').disabled = true;
    try {
      await task();
    } catch (error) {
      if (!active()) return;
      if (error.status === 401 || error.status === 403) return signin();
      if (!limits) find('#obj-usage').textContent = '容量暂不可用';
      tell(errorText(error, '操作失败'), 'error', () => run(refresh));
    } finally {
      busy = false;
      panel.setAttribute('aria-busy', 'false');
      modes.inert = files.inert = find('.obj-bar').inert = security.disabled = find('#obj-exit').disabled = false;
    }
  }

  async function refresh() {
    const data = await api(route(), signal);
    if (!active()) return;
    if (data.mode !== mode) throw new Error('存储位置与请求不一致，请刷新页面。');
    canUpload = data.capabilities.upload;
    canDelete = mode === 'local' && data.capabilities.delete;
    modes.querySelector('[data-mode="cos"]').disabled = !data.cosConfigured;
    find('#obj-setup').hidden = data.cosConfigured;
    find('#obj-upload').disabled = find('#obj-create').disabled = picker.disabled = !canUpload;
    find('#obj-upload-hint').textContent = canUpload ? '支持拖放上传，单个文件最多 10 MiB' : '此空间当前仅可查看和下载。';
    objects = data.objects.map(row => ({ ...row, kind: category(row.key) }));
    limits = data.limits;
    const used = objects.reduce((sum, item) => sum + item.size, 0);
    const folders = objects.filter(row => folder(row.key)).length;
    find('#obj-total').textContent = `${objects.length - folders} 个文件 · ${folders} 个文件夹`;
    find('#obj-usage').textContent = `${size(used)} / ${size(limits.total)}`;
    find('.obj-volume progress').value = used / limits.total;
    find('.obj-bar').hidden = files.hidden = false;
    if (prefix && !objects.some(row => row.key === prefix)) prefix = '';
    render();
  }

  function showSpace(next) {
    if (busy || !active() || find('dialog[open]')) return;
    mode = next;
    for (const button of modes.children) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    // Do not let stale results, a search, or a pending upload cross storage boundaries.
    objects = [];
    limits = undefined;
    prefix = search.value = kind.value = picker.value = '';
    canUpload = canDelete = false;
    find('.obj-bar').hidden = files.hidden = true;
    list.replaceChildren();
    find('#obj-total').textContent = '';
    find('#obj-usage').textContent = '正在读取容量…';
    find('.obj-volume progress').value = 0;
    find('#obj-hint').textContent = mode === 'cos'
      ? '此处只管理 COS 文件。删除云端文件请前往腾讯云 COS 控制台。'
      : '切换文件空间不会移动文件，也不会更改文章附件的位置。';
    return run(refresh);
  }

  for (const button of modes.children) {
    button.onclick = () => {
      if (!button.disabled && button.dataset.mode !== mode) showSpace(button.dataset.mode);
    };
  }

  function openFolder(path) {
    prefix = path;
    search.value = kind.value = '';
    message.replaceChildren();
    render();
    find('nav button:last-child')?.focus();
  }

  function render() {
    const nav = find('nav');
    find('.obj-more')?.remove();
    nav.replaceChildren(icon('folder', 20), action('全部文件', () => openFolder('')));
    let path = '';
    for (const part of prefix.split('/').filter(Boolean)) {
      path += part + '/';
      const target = path;
      nav.append(' / ', action(part, () => openFolder(target)));
    }
    const query = search.value.trim().toLowerCase();
    if (query) nav.append(' / ', action('退出搜索', () => openFolder(prefix)));
    const matches = objects.filter(({key, kind: type}) => {
      if (kind.value && kind.value !== type) return false;
      if (query) return filename(key).toLowerCase().includes(query);
      return key.startsWith(prefix) && key !== prefix && !key.slice(prefix.length).replace(/\/$/, '').includes('/');
    });
    const count = find('#obj-count');
    const bytes = matches.reduce((total, row) => total + row.size, 0);
    count.textContent = (query ? '搜索结果 · ' : '') + matches.length + ' 项';
    if (matches.some(row => row.kind !== 'folder')) count.textContent += ' · 所列文件共 ' + size(bytes);
    find('.obj-columns').hidden = !matches.length;
    matches.sort((a, b) => Number(folder(b.key)) - Number(folder(a.key))
      || (sort.value === 'date' && b.updatedAt.localeCompare(a.updatedAt))
      || (sort.value === 'size' && b.size - a.size)
      || byName.compare(a.key, b.key));
    list.replaceChildren();
    if (!matches.length) {
      const empty = element('li', 'obj-empty');
      if (query || kind.value) {
        empty.append(icon('search', 48), element('strong', '', '没有匹配的项目'),
          action('清空筛选', () => openFolder(prefix)));
      } else {
        empty.append(icon('folder', 48), element('strong', '', '这里还没有文件'));
        if (canUpload) empty.append(element('span', '', '把文件拖到这里，或点击「上传文件」。'));
      }
      list.append(empty);
      return;
    }
    let shown = 0;
    const more = action('显示更多', showNext);
    more.classList.add('obj-more');
    function showNext() {
      more.remove();
      for (const row of matches.slice(shown, shown + 40)) {
        const {key} = row;
        const label = filename(key);
        const item = element('li', 'obj-row');
        const type = ['folder', 'image', 'archive'].includes(row.kind) ? row.kind : 'file';
        const name = action(query ? key : label, () => folder(key) ? openFolder(key) : details(row));
        name.className = 'obj-name';
        name.prepend(icon(type, 23));
        if (folder(key)) name.setAttribute('aria-description', '文件夹');
        const actions = element('div', 'obj-actions');
        if (!folder(key)) {
          const link = anchor('', downloadPath(key));
          link.append(icon('download'), element('span', '', '下载'));
          link.setAttribute('aria-label', '下载 ' + label);
          link.title = '下载';
          link.download = label;
          actions.append(link);
        }
        if (canDelete) {
          const remove = action('', () => confirmRemove(row));
          remove.append(icon('remove'), element('span', '', '删除'));
          remove.title = '删除';
          remove.className = 'text-action';
          remove.setAttribute('aria-label', '删除 ' + label);
          actions.append(remove);
        }
        const time = element('time', '', date.format(new Date(row.updatedAt)));
        time.dateTime = row.updatedAt;
        item.append(name, element('span', 'obj-size', folder(key) ? '—' : size(row.size)), time, actions);
        list.append(item);
      }
      shown += 40;
      if (shown < matches.length) list.after(more);
    }
    showNext();
  }

  function dialog(heading) {
    const modal = element('dialog', 'obj-dialog');
    const title = element('h2', '', heading);
    title.id = 'obj-dialog-title';
    modal.setAttribute('aria-labelledby', title.id);
    const content = element('form');
    content.method = 'dialog';
    const actions = element('div', 'obj-actions');
    actions.append(action('取消', () => modal.close()));
    content.append(title, actions);
    modal.append(content);
    modal.addEventListener('close', () => modal.remove(), { once: true });
    panel.append(modal);
    return { modal, actions, content };
  }

  security.onclick = () => {
    const { modal, actions, content } = dialog('账号安全');
    bindSecurity(signal, ui, user, { content, actions, modal, tell, signin });
    modal.showModal();
  };

  function newFolder() {
    if (!canUpload || busy) return;
    const { modal, actions, content } = dialog('新建文件夹');
    const input = element('input');
    input.required = true;
    input.maxLength = 150;
    input.autofocus = true;
    input.setAttribute('aria-label', '文件夹名称');
    input.placeholder = '例如 旅行照片';
    input.addEventListener('input', () => input.setCustomValidity(''));
    actions.before(element('p', '', '位置　全部文件 / ' + prefix), input);
    const submit = element('button', 'button button--primary', '创建');
    submit.type = 'submit';
    actions.append(submit);
    content.addEventListener('submit', event => {
      event.preventDefault();
      const name = input.value.trim().normalize('NFC');
      if (!name || name.includes('/')) {
        input.setCustomValidity('请输入单个文件夹名称。');
        input.reportValidity();
        return;
      }
      modal.close();
      run(async () => {
        await api(route('/folders'), signal, 'POST', { key: prefix + name + '/' });
        search.value = kind.value = '';
        await refresh();
        tell('已创建文件夹「' + name + '」。', 'good');
      });
    });
    modal.showModal();
  }

  function confirmRemove({ key, etag }) {
    if (!canDelete || busy) return;
    if (folder(key) && objects.some(row => row.key !== key && row.key.startsWith(key))) {
      tell('请先清空文件夹「' + filename(key) + '」。', 'error');
      return;
    }
    const { modal, actions } = dialog(folder(key) ? '删除空文件夹？' : '删除文件？');
    actions.before(element('p', '', '将从服务器本地删除「' + key + '」，删除后无法恢复。'));
    actions.append(action('确认删除', () => {
      modal.close();
      run(async () => {
        await api(route(), signal, 'DELETE', { key, etag });
        await refresh();
        tell('已删除「' + key + '」。', 'good');
      });
    }, true));
    modal.showModal();
  }

  function details({ key, size: bytes, updatedAt }) {
    const { modal, actions } = dialog('文件详情');
    const path = element('input');
    path.setAttribute('aria-label', '对象键');
    path.value = key;
    path.readOnly = true;
    path.addEventListener('click', () => path.select());
    const link = anchor('下载文件', downloadPath(key), 'button button--primary');
    link.download = filename(key);
    actions.before(element('p', '', size(bytes) + ' · ' + date.format(new Date(updatedAt))), element('span', '', '对象键'), path);
    actions.replaceChildren(action('关闭', () => modal.close()), link);
    modal.showModal();

    // Preview only small text or raster images. Never interpret file content as HTML.
    const image = key.match(/\.(png|jpe?g|gif|webp)$/i);
    const text = /\.(txt|md|log|csv|json)$/i.test(key);
    if (!(image && bytes <= 4 * 1024 ** 2) && !(text && bytes <= 128 * 1024)) return;
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal.addEventListener('abort', abort, { once: true, signal: controller.signal });
    modal.addEventListener('close', abort, { once: true });
    const preview = element('div', 'obj-preview', '正在读取预览…');
    actions.before(preview);
    fetch(downloadPath(key), { signal: controller.signal }).then(async response => {
      if ((response.status === 401 || response.status === 403) && active()) {
        modal.close();
        return signin();
      }
      if (!response.ok) throw new Error();
      if (text) {
        preview.replaceChildren(element('pre', '', await response.text()));
      } else {
        const img = element('img');
        img.alt = filename(key);
        const reader = new FileReader();
        const mime = image[1].toLowerCase().replace(/^jpg$/, 'jpeg');
        const blob = new Blob([await response.arrayBuffer()], { type: 'image/' + mime });
        await new Promise((resolve, reject) => {
          reader.onload = resolve;
          reader.onerror = reject;
          reader.readAsDataURL(blob);
        });
        img.src = reader.result;
        await img.decode();
        preview.replaceChildren(img);
      }
    }).catch(() => { preview.textContent = '无法预览，可下载后查看。'; });
  }

  function upload(selected) {
    const queue = Array.from(selected);
    if (!queue.length || !limits || !canUpload) return;
    const destination = prefix;
    run(async () => {
      const failures = [];
      let sent = 0;
      for (const file of queue) {
        if (!active()) return;
        tell(`上传中　${sent + failures.length + 1} / ${queue.length}　${file.name}`);
        try {
          if (file.size > limits.file || !file.size) throw new Error('请选择 10 MiB 以内的非空文件。');
          const key = destination + file.name.normalize('NFC');
          const response = await fetch(route() + '&key=' + encodeURIComponent(key), {
            method: 'PUT', signal, body: file,
            headers: { 'Content-Type': 'application/octet-stream', 'X-Blog-Request': '1' },
          });
          await jsonResponse(response);
          sent++;
        } catch (error) {
          if (error.status === 401 || error.status === 403 || signal.aborted) throw error;
          failures.push(file.name + '　' + error.message);
        }
      }
      search.value = kind.value = '';
      await refresh();
      tell(`已上传 ${sent} / ${queue.length} 个文件。`, failures.length ? 'error' : 'good');
      for (const line of failures) message.append(element('p', 'obj-error', line));
    });
  }

  find('#obj-create').onclick = newFolder;
  find('#obj-refresh').onclick = () => run(refresh);
  find('#obj-upload').onclick = () => picker.click();
  picker.onchange = () => { upload(picker.files); picker.value = ''; };
  search.oninput = sort.onchange = kind.onchange = render;
  find('#obj-exit').onclick = () => run(async () => {
    await api('/api/auth/logout', signal, 'POST', {});
    if (active()) {
      sessionChanged();
      signin();
    }
  });
  // Dropping on the storage switch or the article settings must never start an upload.
  const canDrop = event => !busy && canUpload && !find('dialog[open]') && files.contains(event.target);
  panel.addEventListener('dragover', event => {
    event.preventDefault();
    files.classList.toggle('obj-drop', canDrop(event));
  });
  panel.addEventListener('dragleave', event => {
    if (!panel.contains(event.relatedTarget)) files.classList.remove('obj-drop');
  });
  panel.addEventListener('drop', event => {
    event.preventDefault();
    files.classList.remove('obj-drop');
    if (canDrop(event)) upload(event.dataTransfer.files);
  });
  await showSpace('local');
}
