const endpoint = '/api/objects';
const folder = key => key.endsWith('/');
const filename = key => key.replace(/\/$/, '').split('/').at(-1);
const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Shanghai' });
const size = n => n < 1024 ? n + ' B' : n < 1048576 ? +(n / 1024).toFixed(1) + ' KiB' : +(n / 1048576).toFixed(2) + ' MiB';
const downloadPath = key => endpoint + '/download?key=' + encodeURIComponent(key);
const byName = new Intl.Collator('zh-CN', { numeric: true });

export async function mountStorage(signal, ui) {
  const { main, adminNav, api, element, errorText, notice, renderRoute, sessionChanged } = ui;
  const css = element('link');
  css.rel = 'stylesheet';
  css.href = '/objects.css';
  document.head.append(css);
  signal.addEventListener('abort', () => css.remove(), { once: true });
  const page = element('section', 'admin-page');
  page.append(notice('正在检查登录状态…'));
  main.replaceChildren(page);
  let registrationEnabled;

  function enter(user) {
    adminNav.hidden = user.role !== 'admin';
    return mountObjects(page, signal, ui, user, login);
  }

  function login(note) {
    adminNav.hidden = true;
    const form = element('form', 'login-panel obj-login');
    form.method = 'post';
    form.noValidate = true;
    form.innerHTML = `
      <div class="panel-heading">
        <p class="eyebrow">04 / OBJECT STORAGE</p>
        <h1>对象存储</h1>
        <span class="obj-stamp" aria-hidden="true">存 档</span>
        <p>每个账号都有独立的文件空间。</p>
      </div>
      <div class="obj-modes" role="group" aria-label="账号操作">
        <button type="button" aria-pressed="true">登录</button>
        <button type="button" aria-pressed="false">注册</button>
      </div>
      <p class="obj-closed" hidden>暂未开放注册，已有账号可直接登录。</p>
      <label class="field">
        <span id="username-label">用户名</span>
        <input name="username" autocomplete="username" spellcheck="false" autocapitalize="none" required aria-labelledby="username-label" aria-describedby="username-help">
        <small id="username-help"></small>
      </label>
      <label class="field">
        <span id="password-label">密码</span>
        <input type="password" name="password" autocomplete="current-password" required aria-labelledby="password-label">
        <small id="password-help" hidden>请输入 12–128 个字符。</small>
      </label>
      <label class="field" hidden>
        <span>确认密码</span>
        <input type="password" name="confirmation" autocomplete="new-password" disabled required>
      </label>
      <label class="obj-show"><input type="checkbox" name="reveal">显示密码</label>
      <div class="obj-feedback" aria-live="polite"></div>
      <button type="submit" class="button button--primary"></button>`;
    const find = selector => form.querySelector(selector);
    const modes = find('.obj-modes');
    modes.hidden = !registrationEnabled;
    find('.obj-closed').hidden = registrationEnabled;
    const [signIn, signUp] = modes.children;
    const { username, password, confirmation, reveal } = form.elements;
    const messages = find('.obj-feedback');
    const submit = find('[type="submit"]');
    let registering;

    function showPasswords() {
      password.type = confirmation.type = reveal.checked ? 'text' : 'password';
    }

    function setMode(register) {
      if (registering === register || submit.disabled) return;
      registering = register;
      signIn.setAttribute('aria-pressed', !register);
      signUp.setAttribute('aria-pressed', register);
      find('#username-help').textContent = register
        ? '3–24 个汉字、英文字母、数字、下划线或短横线，不区分大小写。'
        : '管理员请使用 admin 和原写作后台密码。';
      find('#password-help').hidden = !register;
      if (register) password.setAttribute('aria-describedby', 'password-help');
      else password.removeAttribute('aria-describedby');
      password.autocomplete = register ? 'new-password' : 'current-password';
      confirmation.disabled = confirmation.closest('label').hidden = !register;
      password.value = confirmation.value = '';
      reveal.checked = false;
      showPasswords();
      submit.textContent = register ? '注册并进入' : '登录并进入';
      messages.replaceChildren();
    }

    function invalid(input, text) {
      messages.replaceChildren(notice(text, 'error'));
      input.focus();
      input.select();
    }

    reveal.onchange = showPasswords;
    signIn.onclick = () => setMode(false);
    signUp.onclick = () => setMode(true);
    setMode(false);
    if (note) messages.append(note);
    page.replaceChildren(form);

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled || signal.aborted) return;
      const name = username.value.normalize('NFKC').trim().toLowerCase();
      if (!name) return invalid(username, '请填写用户名。');
      if (!password.value) return invalid(password, '请填写密码。');
      if (registering) {
        if (!/^[a-z0-9_\p{Unified_Ideograph}-]{3,24}$/u.test(name)) return invalid(username, '请按提示填写用户名。');
        if (name === 'admin') return invalid(username, 'admin 是管理员专用账号，请换一个用户名。');
        const length = [...password.value].length;
        if (length < 12 || length > 128 || !password.value.trim()) return invalid(password, '密码应为 12–128 个字符，且不能全为空白。');
        if (password.value !== confirmation.value) return invalid(confirmation, '两次输入的密码不一致。');
      }
      const verb = registering ? '注册' : '登录';
      const path = registering ? '/api/auth/register' : '/api/auth/login';
      submit.disabled = true;
      messages.replaceChildren(notice('正在' + verb + '…'));
      try {
        const result = await api(path, signal, 'POST', { username: name, password: password.value });
        if (signal.aborted) return;
        if (!result.authenticated || !result.user) throw new Error('未能建立登录会话。');
        password.value = confirmation.value = '';
        sessionChanged();
        await enter(result.user);
      } catch (error) {
        if (signal.aborted) return;
        invalid(registering ? username : password, errorText(error, verb + '失败'));
      } finally {
        submit.disabled = false;
      }
    });
  }

  try {
    const session = await api('/api/auth/session', signal);
    if (signal.aborted) return;
    registrationEnabled = session.registrationEnabled;
    if (session.authenticated && session.user) await enter(session.user);
    else login();
  } catch (error) {
    if (!signal.aborted) page.replaceChildren(notice(errorText(error, '无法打开对象存储'), 'error', () => void renderRoute()));
  }
}

async function mountObjects(page, signal, ui, user, login) {
  const { action, anchor, api, element, errorText, jsonResponse, notice, sessionChanged } = ui;
  const panel = element('section', 'objects');
  // Static markup only. All object names and messages below use textContent.
  panel.innerHTML = `
    <div class="obj-heading">
      <div><p class="eyebrow">04 / OBJECT STORAGE</p><h1>对象存储 <span>本地模拟</span></h1></div>
      <div class="obj-actions">
        <span class="obj-identity"><strong></strong><span class="badge"></span></span>
        <button class="button" id="obj-exit">退出登录</button>
      </div>
    </div>
    <div class="obj-summary">
      <div><strong>我的存储空间</strong><p>文件保存在本站服务器上，与博客文章和附件库分开存放。</p></div>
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
  find('.obj-identity strong').textContent = user.username;
  find('.obj-identity .badge').textContent = user.role === 'admin' ? '管理员' : '普通用户';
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
    await api('/api/auth/logout', signal, 'POST', {});
    if (active()) {
      sessionChanged();
      login(notice('已退出登录。', 'good'));
    }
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
