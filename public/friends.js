const social = '/api/social';
const dates = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short',
});

export async function mountFriends(panel, signal, ui, user, login) {
  if (signal.aborted) return;
  const { element, action, api, notice, errorText, editing, confirmLeaving } = ui;
  const account = user.username;
  const root = element('div', 'friends');
  // Static markup only. Names, journal entries and messages are always plain text.
  root.innerHTML = `
    <aside class="fr-side" aria-label="好友管理">
      <form class="fr-request" method="post">
        <label for="fr-username">添加朋友</label>
        <div class="fr-line">
          <input id="fr-username" name="username" required placeholder="对方的用户名" autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="48">
          <button class="button button--primary">发送申请</button>
        </div>
      </form>
      <div class="fr-status" aria-live="polite"></div>
      <section class="fr-requests" hidden><h3>收到的申请</h3><ul id="fr-incoming"></ul></section>
      <section class="fr-requests" hidden><h3>发出的申请</h3><ul id="fr-outgoing"></ul></section>
      <div class="fr-line">
        <h2>我的朋友 <span class="fr-count"></span></h2>
        <button class="text-action" id="fr-refresh" type="button" aria-label="刷新好友和申请">刷新</button>
      </div>
      <ul class="fr-list" aria-label="好友列表"></ul>
    </aside>
    <section class="fr-main" aria-label="好友手记与私信">
      <div class="fr-empty">
        <svg viewBox="0 0 112 82" width="112" height="82" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round">
          <path d="M16 31 56 5l40 26v43H16Z" fill="#f1e8d9"/>
          <path d="M26 48V16h60v32" fill="var(--white)"/>
          <path d="M36 27h40M36 36h29M36 45h18" stroke="#b6ad9c"/>
          <path d="M16 31 56 57 96 31v43H16Z" fill="var(--paper)"/>
          <path d="m16 74 40-27 40 27Z" fill="#f5efe4"/>
          <circle cx="56" cy="53" r="7" fill="var(--orange)" stroke="none"/>
        </svg>
        <h2>正在读取好友列表…</h2>
        <p></p>
      </div>
      <div class="fr-detail" hidden>
        <header class="fr-line">
          <div class="fr-person"><h2 tabindex="-1"></h2><span class="fr-mood" hidden></span></div>
          <button class="text-action" id="fr-remove" type="button">解除好友关系</button>
        </header>
        <details class="fr-journal" hidden>
          <summary></summary>
          <div class="fr-entries"></div>
        </details>
        <div class="fr-line">
          <h3>私信</h3>
          <button class="text-action" type="button" id="fr-reload">刷新会话</button>
        </div>
        <div class="fr-chat-status" aria-live="polite"></div>
        <ol class="fr-history" aria-label="最近 100 条私信" tabindex="0"></ol>
        <form class="fr-compose" method="post" hidden>
          <label for="fr-message"></label>
          <textarea id="fr-message" name="body" rows="3" maxlength="2000" required placeholder="写一条私信…" aria-describedby="fr-counter"></textarea>
          <div class="fr-line">
            <span id="fr-counter"></span>
            <button class="button button--primary">发送私信</button>
          </div>
        </form>
      </div>
    </section>`;
  panel.replaceChildren(root);
  const find = selector => root.querySelector(selector);
  const request = find('.fr-request');
  const username = find('#fr-username');
  const status = find('.fr-status');
  const list = find('.fr-list');
  const empty = find('.fr-empty');
  const detail = find('.fr-detail');
  const name = find('.fr-person h2');
  const mood = find('.fr-mood');
  const journal = find('.fr-journal');
  const entries = find('.fr-entries');
  const chatStatus = find('.fr-chat-status');
  const history = find('.fr-history');
  const compose = find('.fr-compose');
  const draft = find('#fr-message');
  const send = compose.querySelector('button');
  let selected = '', busy = false;
  const active = () => !signal.aborted && root.isConnected;
  const hasDraft = () => Boolean(draft.value);
  editing.hasChanges = hasDraft;
  function clearGuard() {
    draft.value = '';
    if (editing.hasChanges === hasDraft) editing.hasChanges = () => false;
  }
  signal.addEventListener('abort', clearGuard, { once: true });

  function updateDraft() {
    find('#fr-counter').textContent = draft.value.length + ' / 2000';
    send.disabled = busy || !draft.value.trim();
  }

  function clearShared() {
    journal.hidden = mood.hidden = true;
    mood.textContent = '';
    entries.replaceChildren();
    history.replaceChildren();
    chatStatus.replaceChildren();
  }

  function closeConversation() {
    clearShared();
    selected = draft.value = name.textContent = '';
    compose.querySelector('label').textContent = '';
    detail.hidden = compose.hidden = true;
    empty.hidden = false;
    updateDraft();
  }

  // Keep a single recipient throughout each request, including a pending send.
  async function run(task, feedback = status) {
    if (!active() || busy) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    for (const button of root.querySelectorAll('button')) button.disabled = true;
    draft.readOnly = username.readOnly = true;
    feedback.replaceChildren();
    try {
      await task();
    } catch (error) {
      if (!active()) return;
      if (error.status === 401 || (error.status === 409 && feedback === chatStatus)) {
        clearGuard();
        return login(notice('登录状态已变化，请重新登录。', 'error'));
      }
      if (feedback === chatStatus && [403, 404].includes(error.status)) {
        closeConversation();
        list.querySelector('[aria-pressed="true"]')?.closest('li').remove();
        updateCount();
        status.replaceChildren(notice('好友关系已变化，会话已关闭。', 'error', refresh));
        return;
      }
      if (!find('.fr-count').textContent) empty.querySelector('h2').textContent = '请刷新好友列表';
      feedback.replaceChildren(notice(errorText(error, '操作失败'), 'error', refresh));
    } finally {
      busy = false;
      root.setAttribute('aria-busy', 'false');
      for (const button of root.querySelectorAll('button')) button.disabled = false;
      draft.readOnly = username.readOnly = false;
      updateDraft();
    }
  }

  function relation(path, target, message) {
    return run(async () => {
      const data = await api(social + '/' + path, signal, path === 'relations' ? 'DELETE' : 'POST',
        { username: target, account });
      if (!active()) return;
      showFriends(data);
      if (path === 'requests') username.value = '';
      status.replaceChildren(notice(message, 'good'));
    }, path === 'relations' && target === selected ? chatStatus : status);
  }

  function requests(names, incoming) {
    const queue = find(incoming ? '#fr-incoming' : '#fr-outgoing');
    queue.parentElement.hidden = !names.length;
    queue.replaceChildren();
    for (const target of names) {
      const row = element('li', 'fr-line');
      const buttons = element('div');
      if (incoming) {
        const accept = action('接受', () => relation('accept', target, '已和「' + target + '」成为朋友。'));
        accept.setAttribute('aria-label', '接受「' + target + '」的好友申请');
        buttons.append(accept);
      }
      const remove = action(incoming ? '拒绝' : '撤回', () =>
        relation('relations', target, incoming ? '已拒绝好友申请。' : '已撤回好友申请。'));
      remove.className = 'text-action';
      remove.setAttribute('aria-label', (incoming ? '拒绝来自' : '撤回发给') + '「' + target + '」的好友申请');
      buttons.append(remove);
      row.append(element('span', '', target), buttons);
      queue.append(row);
    }
  }

  function updateCount() {
    const count = list.childElementCount;
    find('.fr-count').textContent = count + ' 位';
    empty.querySelector('h2').textContent = count ? '选一位朋友，写封私信' : '从一份好友申请开始';
    empty.querySelector('p').textContent = count
      ? '在好友列表中选择名字，查看对方分享的心情和手记。'
      : '输入对方的用户名。成为好友后，就能互发私信、阅读彼此分享的手记。';
  }

  function showFriends({ account: owner, friends, incoming, outgoing }) {
    if (owner !== account) throw Object.assign(new Error(), { status: 401 });
    requests(incoming, true);
    requests(outgoing, false);
    if (selected && !friends.includes(selected)) {
      closeConversation();
      status.replaceChildren(notice('好友关系已变化，会话已关闭。'));
    }
    list.replaceChildren();
    for (const friend of friends) {
      const row = element('li');
      const button = action(friend, event => select(friend, event.currentTarget));
      const mark = element('span', 'fr-initial', Array.from(friend)[0].toUpperCase());
      mark.setAttribute('aria-hidden', 'true');
      button.prepend(mark);
      button.className = 'fr-contact';
      button.setAttribute('aria-pressed', friend === selected);
      row.append(button);
      list.append(row);
    }
    updateCount();
  }

  function timestamp(value) {
    const node = element('time', '', dates.format(new Date(value)));
    node.dateTime = value;
    return node;
  }

  function appendMessage({ from, body, createdAt }) {
    if (from !== account && from !== selected) return;
    const item = element('li', from === account ? 'fr-mine' : '');
    const meta = element('div', 'fr-meta');
    meta.append(element('strong', '', from), timestamp(createdAt));
    item.append(meta, element('p', '', body));
    history.append(item);
  }

  async function loadConversation() {
    const target = encodeURIComponent(selected);
    const owner = encodeURIComponent(account);
    const [shared, inbox] = await Promise.all([
      api('/api/moods/friends/' + target + '?account=' + owner, signal),
      api(social + '/messages?username=' + target + '&account=' + owner, signal),
    ]);
    if (!active()) return;
    if (shared.account !== selected) throw Object.assign(new Error(), { status: 403 });
    clearShared();
    if (shared.profile?.visibility === 'friends') {
      mood.textContent = '心情 · ' + shared.profile.mood;
      mood.hidden = false;
    }
    const notes = shared.entries.filter(entry => entry.visibility === 'friends');
    journal.hidden = false;
    journal.querySelector('summary').textContent = '分享的手记 · ' + notes.length + ' 篇';
    for (const note of notes) {
      const article = element('article');
      const meta = element('div', 'fr-meta');
      meta.append(element('strong', '', note.mood), timestamp(note.createdAt));
      article.append(meta, element('p', '', note.body));
      entries.append(article);
    }
    if (!notes.length) entries.append(element('p', 'fr-muted', '还没有分享的手记。'));
    for (const message of inbox.messages.slice(-100)) appendMessage(message);
    if (!history.childElementCount) chatStatus.replaceChildren(element('p', 'fr-muted', '还没有私信，给对方写几句话吧。'));
    history.scrollTop = history.scrollHeight;
    compose.hidden = false;
  }

  function select(friend, current) {
    if (busy || (friend !== selected && !confirmLeaving())) return;
    if (selected !== friend) {
      closeConversation();
      selected = friend;
      journal.open = false;
      for (const button of list.querySelectorAll('button')) button.setAttribute('aria-pressed', button === current);
      name.textContent = friend;
      compose.querySelector('label').textContent = '给「' + friend + '」发私信';
      empty.hidden = true;
      detail.hidden = false;
      name.focus();
      if (matchMedia('(max-width: 770px)').matches) detail.scrollIntoView({ block: 'start' });
    }
    status.replaceChildren();
    return run(loadConversation, chatStatus);
  }

  function refresh() {
    return run(async () => {
      const data = await api(social, signal);
      if (!active()) return;
      showFriends(data);
      if (selected) await loadConversation();
    }, selected ? chatStatus : status);
  }

  request.onsubmit = event => {
    event.preventDefault();
    const target = username.value.normalize('NFKC').trim().toLowerCase();
    if (!target || target === account) {
      status.replaceChildren(notice(target ? '不能添加自己为好友。' : '请输入对方的用户名。', 'error'));
      return username.focus();
    }
    relation('requests', target, '已向「' + target + '」发送好友申请。');
  };
  find('#fr-refresh').onclick = refresh;
  find('#fr-reload').onclick = refresh;
  find('#fr-remove').onclick = () => {
    const warning = hasDraft() ? '未发送的私信会丢弃。' : '';
    if (window.confirm('确定与「' + selected + '」解除好友关系？双方将无法查看彼此的私信和分享内容。' + warning)) {
      relation('relations', selected, '已解除好友关系。');
    }
  };
  draft.oninput = updateDraft;
  compose.onsubmit = event => {
    event.preventDefault();
    if (!selected || compose.hidden || !draft.value.trim()) return;
    run(async () => {
      const { message } = await api(social + '/messages', signal, 'POST', { username: selected, body: draft.value, account });
      if (!active()) return;
      appendMessage(message);
      if (history.childElementCount > 100) history.firstChild.remove();
      history.scrollTop = history.scrollHeight;
      draft.value = '';
      draft.focus();
    }, chatStatus);
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && active()) refresh();
  }, { signal });
  await refresh();
}
