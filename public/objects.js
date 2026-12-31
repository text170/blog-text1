import { mountAccount, validPassword } from './account.js';

const endpoint = '/api/objects';
const folder = key => key.endsWith('/');
const filename = key => key.replace(/\/$/, '').split('/').at(-1);
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const size = n => n < 1024 ? n + ' B' : n < 1048576 ? +(n / 1024).toFixed(1) + ' KiB' : +(n / 1048576).toFixed(2) + ' MiB';
const downloadPath = key => endpoint + '/download?key=' + encodeURIComponent(key);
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

export function mountStorage(signal, ui) {
  return mountAccount(signal, ui, {
    label: '对象存储', eyebrow: 'OBJECT STORAGE', description: '每个账号都有独立的文件空间。',
    stylesheet: '/objects.css', icon: () => icon('archive', 36), open: mountObjects,
  });
}

async function mountObjects(page, signal, ui, user, login) {
  const { action, anchor, api, element, errorText, jsonResponse, notice, sessionChanged } = ui;
  const panel = element('section', 'objects');
  // Static markup only. All object names and messages below use textContent.
  panel.innerHTML = `
    <div class="obj-heading">
      <div><p class="eyebrow">OBJECT STORAGE</p><h1>对象存储 <span>本地模拟</span></h1></div>
      <div class="obj-actions">
        <span class="obj-identity"><strong></strong><span class="badge"></span></span>
        <button type="button" class="text-action" id="obj-security" aria-haspopup="dialog">账号安全</button>
        <button class="button" id="obj-exit">退出登录</button>
      </div>
    </div>
    <div class="obj-summary">
      <div><strong>我的存储空间</strong><p>文件保存在本站服务器，与文章和附件分开存放。</p></div>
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
      <div class="obj-bottom"><span id="obj-count" role="status"></span><span>支持拖放上传，单个文件最多 10 MiB</span></div>
    </section>`;
  page.replaceChildren(panel);
  const find = selector => panel.querySelector(selector);
  for (const name of ['upload', 'create', 'refresh', 'exit']) find('#obj-' + name).prepend(icon(name));
  find('.obj-search-field').prepend(icon('search'));
  find('.obj-identity strong').textContent = user.username;
  find('.obj-identity .badge').textContent = user.role === 'admin' ? '管理员' : '普通用户';
  const list = find('.obj-list');
  const search = find('#obj-search');
  const sort = find('#obj-sort');
  const kind = find('#obj-kind');
  const picker = find('#obj-files');
  const message = find('#obj-message');
  const files = find('.obj-box');
  const security = find('#obj-security');
  let objects = [], limits, prefix = '', busy = false;
  const active = () => !signal.aborted && panel.isConnected;
  const tell = (text, kind, retry) => message.replaceChildren(notice(text, kind, retry));
  const signin = () => login(notice('请重新登录后继续管理文件。', 'error'));

  async function run(task) {
    if (busy || !active()) return;
    busy = true;
    message.replaceChildren();
    panel.setAttribute('aria-busy', 'true');
    files.inert = find('.obj-bar').inert = security.disabled = find('#obj-exit').disabled = true;
    try {
      await task();
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return signin();
      tell(errorText(error, '操作失败'), 'error', () => run(refresh));
    } finally {
      busy = false;
      panel.setAttribute('aria-busy', 'false');
      files.inert = find('.obj-bar').inert = security.disabled = find('#obj-exit').disabled = false;
    }
  }

  async function refresh() {
    const data = await api(endpoint, signal);
    if (!active()) return;
    objects = data.objects.map(row => ({ ...row, kind: category(row.key) }));
    limits = data.limits;
    const used = objects.reduce((sum, item) => sum + item.size, 0);
    const folders = objects.filter(row => folder(row.key)).length;
    find('#obj-total').textContent = `${objects.length - folders} 个文件 · ${folders} 个文件夹`;
    find('#obj-usage').textContent = `${size(used)} / ${size(limits.total)}`;
    find('progress').value = used / limits.total;
    if (prefix && !objects.some(row => row.key === prefix)) prefix = '';
    render();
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
        empty.append(icon('folder', 48), element('strong', '', '这里还没有文件'),
          element('span', '', '把文件拖到这里，或点击「上传文件」。'));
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
        const remove = action('', () => confirmRemove(row));
        remove.append(icon('remove'), element('span', '', '删除'));
        remove.title = '删除';
        remove.className = 'text-action';
        remove.setAttribute('aria-label', '删除 ' + label);
        actions.append(remove);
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
    const account = element('div', 'obj-account');
    const feedback = element('div', 'obj-feedback');
    const revoke = action('退出其他登录', () => {
      if (window.confirm('退出此账号在其他浏览器的登录？当前浏览器将保持登录。')) submit(false);
    });
    revoke.className = 'text-action';
    account.append(element('strong', '', user.username), revoke);
    actions.before(account, feedback);
    actions.firstChild.textContent = '关闭';
    let pending = false;

    if (user.role === 'admin') {
      feedback.before(element('p', '', '管理员密码由站长在服务器上配置。'));
    } else {
      const fields = element('div');
      fields.innerHTML = `
        <input type="hidden" name="username" autocomplete="username">
        <label class="field">当前密码<input type="password" name="currentPassword" autocomplete="current-password" required></label>
        <label class="field"><span id="obj-pass-label">新密码</span>
          <input type="password" name="newPassword" autocomplete="new-password" required aria-labelledby="obj-pass-label" aria-describedby="obj-pass-help">
          <small id="obj-pass-help">使用 12–128 个字符，不能全为空白。</small>
        </label>
        <label class="field">确认新密码<input type="password" name="confirmation" autocomplete="new-password" required></label>
        <p>修改密码后，其他浏览器将自动退出登录。</p>`;
      feedback.before(fields);
      const { username, currentPassword, newPassword, confirmation } = content.elements;
      username.value = user.username;
      const save = element('button', 'button button--primary', '修改密码');
      save.type = 'submit';
      actions.append(save);
      const invalid = (input, text) => {
        feedback.replaceChildren(notice(text, 'error'));
        input.focus();
        input.select();
      };
      content.oninput = () => feedback.replaceChildren();
      content.onsubmit = event => {
        event.preventDefault();
        if (!validPassword(newPassword.value)) return invalid(newPassword, '新密码需为 12–128 个字符，且不能全为空白。');
        if (newPassword.value === currentPassword.value) return invalid(newPassword, '新密码不能与当前密码相同。');
        if (newPassword.value !== confirmation.value) return invalid(confirmation, '两次输入的新密码不一致。');
        submit(true);
      };
    }

    async function submit(change) {
      if (pending || !active()) return;
      pending = true;
      const { currentPassword, newPassword } = content.elements;
      for (const control of content.elements) control.disabled = true;
      feedback.replaceChildren(notice('正在处理…'));
      try {
        const { revoked } = change
          ? await api('/api/auth/password', signal, 'POST', { currentPassword: currentPassword.value, newPassword: newPassword.value })
          : await api('/api/auth/logout-others', signal, 'POST', {});
        if (!active()) return;
        if (change) sessionChanged();
        modal.close();
        const result = revoked ? '已退出其他 ' + revoked + ' 个登录。' : '没有其他登录。';
        tell((change ? '密码已修改。' : '') + result, 'good');
      } catch (error) {
        if (!active()) return;
        if (error.status === 401) {
          modal.close();
          return signin();
        }
        feedback.replaceChildren(notice(errorText(error, change ? '修改密码失败' : '退出其他登录失败'), 'error'));
      } finally {
        content.reset();
        for (const control of content.elements) control.disabled = false;
        pending = false;
        if (modal.open) (change ? currentPassword : revoke).focus();
      }
    }

    modal.oncancel = event => { if (pending) event.preventDefault(); };
    modal.onclose = () => content.reset();
    modal.showModal();
  };

  function newFolder() {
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
        await api(endpoint + '/folders', signal, 'POST', { key: prefix + name + '/' });
        search.value = kind.value = '';
        await refresh();
        tell('已创建文件夹「' + name + '」。', 'good');
      });
    });
    modal.showModal();
  }

  function confirmRemove({ key, etag }) {
    if (folder(key) && objects.some(row => row.key !== key && row.key.startsWith(key))) {
      tell('请先清空文件夹「' + filename(key) + '」。', 'error');
      return;
    }
    const { modal, actions } = dialog(folder(key) ? '删除空文件夹？' : '删除文件？');
    actions.before(element('p', '', '将从本地模拟桶删除「' + key + '」，删除后无法恢复。'));
    actions.append(action('确认删除', () => {
      modal.close();
      run(async () => {
        await api(endpoint, signal, 'DELETE', { key, etag });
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
      if (response.status === 401 && active()) {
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
    if (!queue.length || !limits) return;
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
          const response = await fetch(endpoint + '?key=' + encodeURIComponent(key), {
            method: 'PUT', signal, body: file,
            headers: { 'Content-Type': 'application/octet-stream', 'X-Blog-Request': '1' },
          });
          await jsonResponse(response);
          sent++;
        } catch (error) {
          if (error.status === 401 || signal.aborted) throw error;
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
      login(notice('已退出登录。', 'good'));
    }
  });
  panel.addEventListener('dragover', event => {
    event.preventDefault();
    if (!busy && !find('dialog[open]')) files.classList.add('obj-drop');
  });
  panel.addEventListener('dragleave', event => {
    if (!panel.contains(event.relatedTarget)) files.classList.remove('obj-drop');
  });
  panel.addEventListener('drop', event => {
    event.preventDefault();
    files.classList.remove('obj-drop');
    if (!busy && !find('dialog[open]')) upload(event.dataTransfer.files);
  });
  await run(refresh);
}
