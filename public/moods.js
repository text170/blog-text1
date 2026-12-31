import { mountAccount } from './account.js';

const zone = { timeZone: 'Asia/Shanghai' };
const day = new Intl.DateTimeFormat('sv-SE', zone);
const time = new Intl.DateTimeFormat('zh-CN', { ...zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const fullDate = new Intl.DateTimeFormat('zh-CN', { ...zone, month: 'long', day: 'numeric', weekday: 'short' });
const privateLabel = value => value === 'friends' ? '朋友可见' : '仅自己可见';
const visOptions = '<option value="private">仅自己可见</option><option value="friends">朋友可见</option>';
const expressions = {
  开心: 'M10 15q2-4 4 0m8 0q2-4 4 0M11 21q7 10 14 0Z',
  平静: 'M9 15q3 3 6 0m6 0q3 3 6 0M14 23q4 2 8 0',
  期待: 'M8 14h7m-3-3v7m9-4h7m-3-3v7M14 22q4 5 8 0',
  感动: 'M12 15c-4-6-9 0 0 5 9-5 4-11 0-5Zm12 0c-4-6-9 0 0 5 9-5 4-11 0-5ZM15 24q3 2 6 0',
  疲惫: 'M8 15l6 1m8 0 6-1M15 23a3 2 0 1 0 6 0 3 2 0 1 0-6 0',
  焦虑: 'M8 12l6 5-6 2m20-7-6 5 6 2M12 24l3-2 3 2 3-2 3 2',
  难过: 'M9 15q2 2 5-2m8 0q3 4 5 2M13 25q5-6 10 0M9 19v2',
  生气: 'M8 12l6 3m8 0 6-3M12 17v1m12-1v1M13 25q5-5 10 0',
};

function face(mood, element) {
  const mark = element('span', 'mood-face');
  mark.dataset.mood = mood;
  mark.setAttribute('aria-hidden', 'true');
  // Paths are fixed artwork. Notes and usernames are rendered only as text.
  mark.innerHTML = '<svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="16"/><path d="' +
    (expressions[mood] || expressions.平静) + '"/></svg>';
  return mark;
}

export function mountMoods(signal, ui) {
  return mountAccount(signal, ui, {
    label: '心情手记', eyebrow: 'MOOD JOURNAL', description: '登录记录心情，查看朋友分享的手记和私信。',
    stylesheet: '/moods.css', open: openJournal,
  });
}

async function openJournal(page, signal, ui, user, login) {
  const { api, element, notice, errorText, confirmLeaving, editing, sessionChanged } = ui;
  const root = element('section', 'journal');
  root.innerHTML = [
    '<header class="journal-head"><div><p class="eyebrow">MOOD JOURNAL</p><h1>心情手记</h1></div>',
    '<div class="journal-account"><strong></strong><button id="mood-profile" type="button" class="button" aria-haspopup="dialog">设置个人心情</button>',
    '<button id="mood-exit" type="button" class="text-action">退出登录</button></div></header>',
    '<nav id="journal-tabs" aria-label="手记与朋友"><button type="button">我的手记</button><button type="button">朋友与私信</button></nav>',
    '<div id="journal-alert" role="status"></div><div id="journal-panel"></div>',
  ].join('');
  page.replaceChildren(root);
  const get = selector => root.querySelector(selector);
  get('.journal-account strong').textContent = user.username;
  const profileButton = get('#mood-profile');
  const field = get('#journal-panel');
  const tabs = [...root.querySelectorAll('#journal-tabs button')];
  const account = user.username;
  let current, profile, moods;
  function expire(note) {
    current?.abort();
    editing.hasChanges = () => false;
    if (!signal.aborted) login(note);
  }
  signal.addEventListener('abort', () => current?.abort(), { once: true });
  function updateProfile(value) {
    profile = value;
    profileButton.replaceChildren();
    if (value) profileButton.append(face(value.mood, element), value.mood + ' · ' + privateLabel(value.visibility));
    else profileButton.textContent = '设置个人心情';
  }
  function profileDialog() {
    if (!moods) return;
    const dialog = element('dialog', 'feed-dialog mood-profile');
    dialog.setAttribute('aria-label', '个人心情');
    dialog.innerHTML = '<form method="post"><h2>个人心情</h2><p>这枚标签显示在你的名字旁，和每条手记分开设置。</p>' +
      '<label class="field">心情标签<select name="mood"><option value="">不设置</option></select></label>' +
      '<label class="field">谁能看到<select name="visibility">' + visOptions + '</select></label>' +
      '<div role="alert"></div><div class="mood-actions"><button class="button" type="button">取消</button>' +
      '<button class="button button--primary" type="submit">保存标签</button></div></form>';
    const form = dialog.querySelector('form');
    for (const mood of moods) form.elements.mood.add(new Option(mood, mood));
    form.elements.mood.value = profile?.mood ?? '';
    form.elements.visibility.value = profile?.visibility ?? 'private';
    form.querySelector('[type=button]').onclick = () => dialog.close();
    form.onsubmit = async event => {
      event.preventDefault();
      const submit = form.querySelector('[type=submit]');
      if (submit.disabled) return;
      submit.disabled = true;
      try {
        const result = await api('/api/moods/profile', signal, 'PUT', { account, mood: form.elements.mood.value, visibility: form.elements.visibility.value });
        if (!root.isConnected) return;
        updateProfile(result.profile);
        dialog.close();
      } catch (error) {
        form.querySelector('[role=alert]').textContent = errorText(error, '未保存');
      } finally { submit.disabled = false; }
    };
    dialog.onclose = () => dialog.remove();
    root.append(dialog);
    dialog.showModal();
  }
  profileButton.onclick = profileDialog;
  profileButton.disabled = true;
  get('#mood-exit').onclick = async () => {
    if (!confirmLeaving()) return;
    try {
      await api('/api/auth/logout', signal, 'POST', {});
      sessionChanged();
      expire(notice('已退出登录。', 'good'));
    } catch (error) {
      get('#journal-alert').replaceChildren(notice(errorText(error, '退出失败'), 'error'));
    }
  };
  async function show(index) {
    if (!confirmLeaving()) return;
    current?.abort();
    current = new AbortController();
    const tab = current.signal;
    editing.hasChanges = () => false;
    tabs.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    field.replaceChildren(notice('正在载入…'));
    try {
      if (index === 1) {
        const css = element('link');
        css.rel = 'stylesheet';
        css.href = '/friends.css';
        document.head.append(css);
        tab.addEventListener('abort', () => css.remove(), { once: true });
        const { mountFriends } = await import('./friends.js');
        if (!tab.aborted) await mountFriends(field, tab, ui, user, expire);
      } else {
        const data = await api('/api/moods?account=' + encodeURIComponent(account), tab);
        if (tab.aborted) return;
        if (data.account !== account) return expire(notice('账号已切换，请重新登录。'));
        moods = data.moods;
        updateProfile(data.profile);
        profileButton.disabled = false;
        mountDiary(field, tab, ui, data);
      }
    } catch (error) {
      if (tab.aborted) return;
      if (error.status === 401) return expire(notice('登录已过期。'));
      field.replaceChildren(notice(errorText(error, '载入失败'), 'error', () => show(index)));
    }
  }
  tabs.forEach((button, i) => { button.onclick = () => {
    if (button.getAttribute('aria-pressed') !== 'true') void show(i);
  }; });
  await show(0);
}

function mountDiary(panel, signal, ui, { account, moods, entries }) {
  const { api, element, anchor, action, editing, notice, errorText, confirmLeaving } = ui;
  panel.innerHTML = [
    '<div class="mood-layout"><form method="post" class="mood-compose">',
    '<div class="mood-bar"><h2 tabindex="-1">此刻心情如何？</h2><time></time></div>',
    '<div class="mood-options" role="group" aria-label="选择心情"></div>',
    '<div class="mood-line"><label for="mood-note">随手记 <small>Markdown · 选填</small></label>',
    '<button type="button" class="text-action" id="mood-preview" aria-pressed="false">预览</button></div>',
    '<textarea id="mood-note" rows="4" maxlength="5000" placeholder="今天有什么想记下来的事？"></textarea>',
    '<div class="prose" id="mood-render" hidden></div>',
    '<div class="mood-actions"><select aria-label="手记可见范围" id="mood-visibility">' + visOptions + '</select>',
    '<button id="mood-cancel" type="button" class="text-action" hidden>取消修改</button>',
    '<button id="mood-save" type="submit" class="button button--primary">记录心情</button></div></form>',
    '<aside class="mood-month" aria-label="心情日历"><div class="mood-bar">',
    '<button type="button" aria-label="上个月">‹</button><h2></h2><button type="button" aria-label="下个月">›</button></div>',
    '<div class="mood-days"></div><p></p></aside></div>',
    '<div id="mood-message" role="status"></div>',
    '<div class="mood-bar mood-history"><h2>最近记录</h2><div><select aria-label="按心情筛选"><option value="">全部心情</option></select>',
    '<button class="text-action" type="button" hidden>全部日期</button></div></div>',
    '<div id="mood-list"></div><button id="mood-more" type="button" class="button" hidden>查看更多</button>',
  ].join('');
  const find = selector => panel.querySelector(selector);
  const form = find('form');
  const input = find('#mood-note');
  const visible = find('#mood-visibility');
  const save = find('#mood-save');
  const cancel = find('#mood-cancel');
  const message = find('#mood-message');
  const preview = find('#mood-preview');
  const result = find('#mood-render');
  const check = find('.mood-history select');
  const all = find('.mood-history button');
  const more = find('#mood-more');
  const now = () => day.format(new Date());
  let selected = '', record = null, busy = false, limit = 10;
  let month = now().slice(0, 7), filter = '';
  const stamp = date => fullDate.format(date) + ' · ' + time.format(date);
  const clock = () => { find('form time').textContent = stamp(record ? new Date(record.createdAt) : new Date()); };
  const timer = setInterval(clock, 15000);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
  editing.hasChanges = () => busy || selected !== (record?.mood || '') || input.value !== (record?.body || '')
    || visible.value !== (record?.visibility || 'private');
  function choose(value) {
    selected = value;
    for (const button of options) button.setAttribute('aria-pressed', String(button.value === value));
    message.replaceChildren();
  }
  const options = moods.map(mood => {
    check.add(new Option(mood, mood));
    const button = action('', () => choose(mood));
    button.className = 'mood-choice';
    button.value = mood;
    button.append(face(mood, element), mood);
    return button;
  });
  find('.mood-options').append(...options);
  function source() {
    input.hidden = false;
    result.hidden = true;
    preview.textContent = '预览';
    preview.setAttribute('aria-pressed', 'false');
  }
  preview.onclick = async () => {
    if (!result.hidden) { source(); input.focus(); return; }
    if (!input.value.trim()) { input.focus(); return; }
    preview.disabled = true;
    const body = input.value;
    try {
      const data = await api('/api/moods/preview', signal, 'POST', { body, account });
      if (body !== input.value || signal.aborted) return;
      result.innerHTML = data.html; // Server allowlist excludes links, images, and attributes.
      result.hidden = false;
      input.hidden = true;
      preview.textContent = '继续编辑';
      preview.setAttribute('aria-pressed', 'true');
    } catch (error) { message.replaceChildren(notice(errorText(error, '预览失败'), 'error')); }
    finally { preview.disabled = false; }
  };
  function edit(entry) {
    if (busy || (entry && !confirmLeaving())) return;
    source();
    record = entry;
    input.value = entry?.body || '';
    visible.value = entry?.visibility ?? 'private';
    choose(entry?.mood || '');
    cancel.hidden = !entry;
    save.textContent = entry ? '保存修改' : '记录心情';
    find('form h2').textContent = entry ? '编辑这条手记' : '此刻心情如何？';
    clock();
    if (entry) find('form h2').focus();
  }
  cancel.onclick = () => { if (confirmLeaving()) edit(null); };
  async function change(entry, remove) {
    if (busy) return;
    if (remove && entry.id === record?.id && !confirmLeaving()) return;
    if (remove && !confirm('确定删除这条手记？删除后无法撤销。')) return;
    if (!remove && !selected) {
      message.replaceChildren(notice('请先选择一种心情。', 'error'));
      options[0].focus();
      return;
    }
    busy = panel.inert = true;
    const payload = { account, updatedAt: entry?.updatedAt };
    if (!remove) Object.assign(payload, { mood: selected, body: input.value, visibility: visible.value });
    try {
      const url = '/api/moods' + (entry ? '/' + entry.id : '');
      const data = await api(url, signal, remove ? 'DELETE' : entry ? 'PUT' : 'POST', payload);
      if (signal.aborted) return;
      entries = entries.filter(row => row.id !== entry?.id);
      if (!remove) {
        entries.push(data.entry);
        entries.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
        filter = check.value = '';
        month = day.format(new Date(data.entry.createdAt)).slice(0, 7);
      }
      busy = false;
      if (!remove || entry.id === record?.id) edit(null);
      render();
      message.replaceChildren(notice(remove ? '手记已删除。' : '已保存 · ' + privateLabel(data.entry.visibility), 'good'));
    } catch (error) {
      message.replaceChildren(notice(errorText(error, '未能保存，请先保留输入的内容'), 'error'));
    } finally { busy = panel.inert = false; }
  }
  form.onsubmit = event => { event.preventDefault(); void change(record, false); };
  form.onkeydown = event => {
    if (event.key.toLowerCase() === 's' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault();
      if (!event.repeat) form.requestSubmit();
    }
  };
  const [previous, next] = panel.querySelectorAll('.mood-month button');
  function pageMonth(offset) {
    const date = new Date(month + '-01T00:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + offset);
    month = date.toISOString().slice(0, 7);
    filter = month;
    render();
  }
  previous.onclick = () => pageMonth(-1);
  next.onclick = () => pageMonth(1);
  all.onclick = () => { month = now().slice(0, 7); filter = ''; render(); };
  check.onchange = () => render();
  more.onclick = () => { limit += 10; render(false); };

  function calendar() {
    const counts = new Map();
    for (const entry of entries) {
      const key = day.format(new Date(entry.createdAt));
      if (!key.startsWith(month)) continue;
      const list = counts.get(key) ?? [];
      list.push(entry.mood);
      counts.set(key, list);
    }
    const [y, m] = month.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)).getUTCDay();
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    find('.mood-month h2').textContent = y + ' 年 ' + m + ' 月';
    next.disabled = month >= now().slice(0, 7);
    const grid = find('.mood-days');
    grid.replaceChildren(...Array.from('一二三四五六日', d => element('span', 'mood-weekday', d)));
    for (let i = 0; i < (first + 6) % 7; i++) grid.append(element('span'));
    for (let i = 1; i <= last; i++) {
      const key = month + '-' + String(i).padStart(2, '0');
      const group = counts.get(key);
      const cell = element(group ? 'button' : 'span', 'mood-date', i);
      if (key === now()) cell.setAttribute('aria-current', 'date');
      if (group) {
        cell.dataset.mood = group[0];
        cell.title = group.length + ' 条 · ' + [...new Set(group)].join('、');
        cell.setAttribute('aria-label', key + ' ' + cell.title);
        cell.setAttribute('aria-pressed', String(filter === key));
        cell.onclick = () => {
          filter = filter === key ? '' : key;
          render();
          find('.mood-history h2').focus();
        };
      }
      grid.append(cell);
    }
    find('.mood-month p').textContent = '本月记录了 ' + counts.size + ' 天' + (counts.size ? ' · 点击日期回看' : '');
  }
  function render(reset = true) {
    if (reset) limit = 10;
    calendar();
    const rows = entries.filter(entry => (!check.value || entry.mood === check.value)
      && (!filter || day.format(new Date(entry.createdAt)).startsWith(filter)));
    const heading = find('.mood-history h2');
    heading.tabIndex = -1;
    heading.textContent = (filter || '最近记录') + ' · ' + rows.length;
    all.hidden = !filter;
    more.hidden = rows.length <= limit;
    const list = find('#mood-list');
    list.replaceChildren();
    if (!rows.length) list.append(element('p', 'mood-empty', entries.length ? '没有符合条件的手记。' : '还没有手记。选一个心情，就可以记下此刻。'));
    for (const entry of rows.slice(0, limit)) {
      const row = element('article', 'mood-entry');
      const head = element('div', 'mood-line');
      const date = new Date(entry.createdAt);
      const when = element('time', '', day.format(date) + ' ' + time.format(date));
      when.dateTime = entry.createdAt;
      const meta = element('div', 'mood-meta');
      meta.append(face(entry.mood, element), element('strong', '', entry.mood), when, element('small', '', privateLabel(entry.visibility)));
      const actions = element('div', 'mood-entry-actions');
      const download = anchor('下载 .md', '/api/moods/' + entry.id + '/download?account=' + encodeURIComponent(account), 'text-action');
      download.download = '心情-' + day.format(date) + '-' + entry.id.slice(0, 8) + '.md';
      const modify = action('编辑', () => edit(entry));
      const del = action('删除', () => change(entry, true));
      del.className = modify.className = 'text-action';
      actions.append(modify, download, del);
      head.append(meta, actions);
      row.append(head);
      if (entry.body) row.append(element('p', 'mood-body', entry.body));
      list.append(row);
    }
  }
  edit(null);
  render();
}
