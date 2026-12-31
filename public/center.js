import { mountAccount } from './account.js';
import { bindSecurity } from './security.js';

export function mountCenter(signal, ui) {
  return mountAccount(signal, ui, {
    label: '账号中心', eyebrow: 'ACCOUNT',
    description: '登录后可发布文章、记录心情和联系朋友。',
    stylesheet: '/center.css', open: openCenter,
  });
}

function openCenter(page, signal, ui, user) {
  const { anchor, api, element, errorText, notice, renderRoute, sessionChanged } = ui;
  const admin = user.role === 'admin';
  const root = element('section', 'account-center');
  root.innerHTML = `
    <header class="center-bar">
      <div><p class="eyebrow">ACCOUNT</p><h1>账号管理</h1></div>
      <button class="button" id="center-exit" type="button">退出登录</button>
    </header>
    <div class="center-alert"></div>
    <div class="center-columns">
      <section class="center-person">
        <div class="center-identity">
          <span aria-hidden="true" class="center-initial"></span>
          <div><strong></strong><span class="badge"></span></div>
        </div>
        <nav aria-label="个人空间">
          <a href="/moods">心情手记与朋友</a>
        </nav>
      </section>
      <div class="center-settings">
        <form method="post" id="center-security">
          <div class="center-actions"></div>
        </form>
      </div>
    </div>`;
  page.replaceChildren(root);
  if (admin) root.querySelector('.center-person nav').append(anchor('对象存储', '/storage'));
  const find = selector => root.querySelector(selector);
  const active = () => !signal.aborted && root.isConnected;
  const signin = () => { if (active()) void renderRoute(); };
  find('.center-initial').textContent = Array.from(user.username)[0].toUpperCase();
  find('.center-identity strong').textContent = user.username;
  find('.center-identity .badge').textContent = admin ? '管理员' : '普通用户';
  const exit = find('#center-exit');
  exit.onclick = async () => {
    if (!active() || exit.disabled) return;
    root.inert = true;
    try {
      await api('/api/auth/logout', signal, 'POST', {});
      if (!active()) return;
      sessionChanged();
      signin();
    } catch (error) {
      if (active()) find('.center-alert').replaceChildren(notice(errorText(error, '退出失败'), 'error'));
    } finally { root.inert = false; }
  };
  bindSecurity(signal, ui, user, {
    content: find('#center-security'), actions: find('.center-actions'),
    signin, setBusy: busy => { exit.disabled = busy; },
  });
  find('.center-person nav').prepend(admin ? anchor('写作后台', '/admin') : anchor('写文章', '/write'));
  if (admin) mountMembers(find('.center-settings'), signal, ui, signin);
}

function mountMembers(parent, signal, ui, signin) {
  const { action, api, element, errorText, notice } = ui;
  const panel = element('section');
  panel.id = 'center-members';
  panel.innerHTML = `
    <header class="center-bar">
      <h2>注册用户 <span class="section-count"></span></h2>
      <button type="button" id="members-refresh" class="text-action">刷新</button>
    </header>
    <input hidden type="search" placeholder="搜索用户名" aria-label="搜索用户名">
    <div class="center-feedback"></div>
    <ul></ul>`;
  parent.append(panel);
  const refresh = panel.querySelector('#members-refresh');
  const count = panel.querySelector('.section-count');
  const feedback = panel.querySelector('.center-feedback');
  const list = panel.querySelector('ul');
  const search = panel.querySelector('input');
  const active = () => !signal.aborted && panel.isConnected;
  let members = [];

  function render() {
    list.replaceChildren();
    count.textContent = members.length + ' 人';
    search.hidden = members.length < 6 && !search.value;
    const query = search.value.normalize('NFKC').trim().toLowerCase();
    for (const member of members) {
      const { username, disabled, sessions } = member;
      if (!username.includes(query)) continue;
      const row = element('li', 'center-member');
      const identity = element('div');
      identity.append(element('strong', '', username),
        element('small', '', disabled ? '已停用' : sessions ? sessions + ' 个有效登录' : '未登录'));
      const controls = element('div', 'center-actions');
      controls.setAttribute('role', 'group');
      controls.setAttribute('aria-label', username);
      if (sessions) controls.append(action('强制下线', () => change(member, 'logout')));
      const toggle = action(disabled ? '启用账号' : '停用账号', () => change(member, 'status'));
      toggle.className = 'text-action';
      controls.append(toggle);
      row.append(identity, controls);
      list.append(row);
    }
    if (!list.childElementCount) list.append(element('li', 'center-empty', query ? '没有匹配的用户。' : '暂时没有注册用户。'));
  }

  function change({ username, disabled }, endpoint) {
    const logout = endpoint === 'logout';
    const question = logout ? '确定让“' + username + '”在所有浏览器退出登录吗？'
      : disabled ? '确定允许“' + username + '”重新登录吗？'
        : '确定停用“' + username + '”吗？该用户将退出所有登录，原有数据会保留。';
    if (!window.confirm(question)) return;
    void load(async () => {
      const path = '/api/auth/members/' + encodeURIComponent(username) + '/' + endpoint;
      const result = await api(path, signal, 'POST', logout ? {} : { disabled: !disabled });
      return username + (logout ? ' 已退出 ' + result.revoked + ' 个登录。' : result.disabled ? ' 已停用。' : ' 已启用。');
    });
  }

  async function load(update) {
    if (!active() || refresh.disabled) return;
    refresh.disabled = list.inert = true;
    feedback.replaceChildren(notice(update ? '正在处理…' : '正在读取用户…'));
    let success;
    try {
      if (update) success = await update();
      if (!active()) return;
      const data = await api('/api/auth/members', signal);
      if (!active()) return;
      members = data.members;
      render();
      feedback.replaceChildren();
      if (success) feedback.append(notice(success, 'good'));
    } catch (error) {
      if (!active()) return;
      if (error.status === 401 || error.status === 403) return signin();
      members = [];
      list.replaceChildren();
      count.textContent = search.value = '';
      search.hidden = true;
      feedback.replaceChildren(notice(errorText(error, success ? success + '请刷新用户列表' : '操作失败'), 'error'));
    } finally {
      refresh.disabled = list.inert = false;
    }
  }
  search.oninput = render;
  refresh.onclick = () => load();
  void load();
}
