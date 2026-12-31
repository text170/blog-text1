const endpoint = '/api/admin/objects';
const folder = key => key.endsWith('/');
const filename = key => key.replace(/\/$/, '').split('/').at(-1);
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const size = n => n < 1024 ? n + ' B' : n < 1048576 ? +(n / 1024).toFixed(1) + ' KiB' : +(n / 1048576).toFixed(2) + ' MiB';
const downloadPath = key => endpoint + '/download?key=' + encodeURIComponent(key);
const byName = new Intl.Collator('zh-CN', { numeric: true });

export async function mountObjects(page, signal, ui, login) {
  const { action, anchor, api, element, errorText, jsonResponse, notice } = ui;
  const css = document.querySelector('link[href="/objects.css"]') || element('link');
  css.rel = 'stylesheet';
  css.href = '/objects.css';
  if (!css.isConnected) {
    document.head.append(css);
    signal.addEventListener('abort', () => css.remove(), { once: true });
  }
  const panel = element('section', 'objects');
  // Static markup only. All object names and messages below use textContent.
  panel.innerHTML = `
    <div class="obj-heading">
      <div><p class="eyebrow">04 / OBJECT STORAGE</p><h1>对象存储 <span>本地模拟</span></h1></div>
      <div class="obj-actions"><a class="back-link" href="/admin">← 写作后台</a><button class="button" id="obj-exit">退出登录</button></div>
    </div>
    <div class="obj-summary">
      <div><strong>本地存储桶</strong><p>文件仅保存在本机，与博客文章和附件库分开存放。</p></div>
      <div class="obj-volume"><span id="obj-usage">正在读取容量…</span><progress value="0" max="1" aria-label="已使用空间"></progress></div>
    </div>
    <div class="obj-bar">
      <div class="obj-actions">
        <button id="obj-upload" class="button button--primary">↑ 上传文件</button>
        <input id="obj-files" type="file" multiple hidden>
        <button id="obj-create" class="button">新建文件夹</button>
        <button id="obj-refresh" class="text-action">刷新</button>
      </div>
      <input id="obj-search" type="search" placeholder="搜索全部文件和文件夹" aria-label="搜索全部文件和文件夹" maxlength="200">
    </div>
    <div id="obj-message" aria-live="polite"></div>
    <section class="obj-box" aria-label="对象列表">
      <div class="obj-path"><nav aria-label="当前路径"></nav>
        <select id="obj-sort" aria-label="排序"><option value="date">最近更新</option><option value="name">按名称</option><option value="size">从大到小</option></select>
      </div>
      <ul class="obj-list"></ul>
      <div class="obj-bottom"><span id="obj-count"></span><span>可拖入文件，单个文件最多 10 MiB</span></div>
    </section>`;
  page.replaceChildren(panel);
  const find = selector => panel.querySelector(selector);
  const list = find('.obj-list');
  const search = find('#obj-search');
  const sort = find('#obj-sort');
  const picker = find('#obj-files');
  const message = find('#obj-message');
  const files = find('.obj-box');
  let objects = [], limits, prefix = '', busy = false;
  const active = () => !signal.aborted && panel.isConnected;
  const tell = (text, kind, retry) => message.replaceChildren(notice(text, kind, retry));
  const signin = () => login(notice('请重新登录后继续管理文件。', 'error'));

  async function run(task) {
    if (busy || !active()) return;
    busy = true;
    message.replaceChildren();
    panel.setAttribute('aria-busy', 'true');
    files.inert = find('.obj-bar').inert = find('#obj-exit').disabled = true;
    try {
      await task();
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) return signin();
      tell(errorText(error, '操作失败'), 'error', () => run(refresh));
    } finally {
      busy = false;
      panel.setAttribute('aria-busy', 'false');
      files.inert = find('.obj-bar').inert = find('#obj-exit').disabled = false;
    }
  }

  async function refresh() {
    const data = await api(endpoint, signal);
    if (!active()) return;
    objects = data.objects;
    limits = data.limits;
    const used = objects.reduce((sum, item) => sum + item.size, 0);
    const folders = objects.filter(row => folder(row.key)).length;
    find('#obj-usage').textContent = `${objects.length - folders} 个文件 · ${folders} 个文件夹　${size(used)} / ${size(limits.total)}`;
    find('progress').value = used / limits.total;
    if (prefix && !objects.some(row => row.key === prefix)) prefix = '';
    render();
  }

  function openFolder(path) {
    prefix = path;
    search.value = '';
    message.replaceChildren();
    render();
    find('nav button:last-child')?.focus();
  }

  function render() {
    const nav = find('nav');
    find('.obj-more')?.remove();
    nav.replaceChildren(action('全部文件', () => openFolder('')));
    let path = '';
    for (const part of prefix.split('/').filter(Boolean)) {
      path += part + '/';
      const target = path;
      nav.append(' / ', action(part, () => openFolder(target)));
    }
    const query = search.value.trim().toLowerCase();
    if (query) nav.append(' / ', action('退出搜索', () => openFolder(prefix)));
    const matches = objects.filter(({key}) => {
      if (query) return filename(key).toLowerCase().includes(query);
      return key.startsWith(prefix) && key !== prefix && !key.slice(prefix.length).replace(/\/$/, '').includes('/');
    });
    const count = find('#obj-count');
    count.textContent = (query ? '全桶搜索 · ' : '') + `${matches.length} 项`;
    matches.sort((a, b) => Number(folder(b.key)) - Number(folder(a.key))
      || (sort.value === 'date' && b.updatedAt.localeCompare(a.updatedAt))
      || (sort.value === 'size' && b.size - a.size)
      || byName.compare(a.key, b.key));
    list.replaceChildren();
    if (!matches.length) {
      const empty = element('li', 'obj-empty');
      empty.append(element('strong', '', query ? '没有找到匹配的文件' : '这里还没有文件'),
        element('span', '', query ? '换个名称，或清空搜索框。' : '把文件拖到这里，或点击「上传文件」。'));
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
        const type = folder(key) ? '目录' : (label.match(/\.([a-z\d]{1,5})$/i)?.[1].toUpperCase() || '文件');
        const icon = element('span', folder(key) ? 'obj-icon obj-folder' : 'obj-icon', type);
        const name = action(query ? key : label, () => folder(key) ? openFolder(key) : details(row));
        name.className = 'obj-name';
        const actions = element('div', 'obj-actions');
        if (!folder(key)) {
          const link = anchor('下载', downloadPath(key));
          link.download = label;
          actions.append(link);
        }
        const remove = action('删除', () => confirmRemove(row));
        remove.className = 'text-action';
        remove.setAttribute('aria-label', '删除 ' + label);
        actions.append(remove);
        item.append(icon, name, element('span', 'obj-size', folder(key) ? '—' : size(row.size)),
          element('time', '', date.format(new Date(row.updatedAt))), actions);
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
        search.value = '';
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
      search.value = '';
      await refresh();
      tell(`已上传 ${sent} / ${queue.length} 个文件。`, failures.length ? 'error' : 'good');
      for (const line of failures) message.append(element('p', 'obj-error', line));
    });
  }

  find('#obj-create').onclick = newFolder;
  find('#obj-refresh').onclick = () => run(refresh);
  find('#obj-upload').onclick = () => picker.click();
  picker.onchange = () => { upload(picker.files); picker.value = ''; };
  search.oninput = sort.onchange = render;
  find('#obj-exit').onclick = () => run(async () => {
    await api('/api/admin/logout', signal, 'POST', {});
    if (active()) login(notice('已退出登录。', 'good'));
  });
  panel.addEventListener('dragover', event => {
    event.preventDefault();
    if (!busy) files.classList.add('obj-drop');
  });
  panel.addEventListener('dragleave', event => {
    if (!panel.contains(event.relatedTarget)) files.classList.remove('obj-drop');
  });
  panel.addEventListener('drop', event => {
    event.preventDefault();
    files.classList.remove('obj-drop');
    if (!busy) upload(event.dataTransfer.files);
  });
  await run(refresh);
}
