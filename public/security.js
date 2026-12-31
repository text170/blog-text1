import { validPassword } from './account.js';

// Both the storage dialog and the account page use the same security controls.
export function bindSecurity(signal, ui, user, { content, actions, modal, tell, signin, setBusy }) {
  const { action, api, element, errorText, notice, sessionChanged } = ui;
  const active = () => !signal.aborted && content.isConnected;
  const account = element('div', 'obj-account');
  const feedback = element('div', 'obj-feedback');
  const revoke = action('退出其他登录', () => {
    if (window.confirm('退出此账号在其他浏览器的登录？当前浏览器将保持登录。')) submit(false);
  });
  revoke.className = 'text-action';
  account.append(modal ? element('strong', '', user.username) : element('h2', '', '账号安全'), revoke);
  actions.before(account, feedback);
  if (modal) actions.firstChild.textContent = '关闭';
  let pending = false;

  if (user.role === 'admin') {
    feedback.before(element('p', '', '管理员密码由站点配置管理，无法在网页上修改。'));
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
    setBusy?.(true);
    const { currentPassword, newPassword } = content.elements;
    for (const control of content.elements) control.disabled = true;
    feedback.replaceChildren(notice('正在处理…'));
    try {
      const { revoked } = change
        ? await api('/api/auth/password', signal, 'POST', { currentPassword: currentPassword.value, newPassword: newPassword.value })
        : await api('/api/auth/logout-others', signal, 'POST', {});
      if (!active()) return;
      if (change) sessionChanged();
      modal?.close();
      const result = revoked ? '已退出其他 ' + revoked + ' 个登录。' : '没有其他登录。';
      const text = (change ? '密码已修改。' : '') + result;
      if (modal) tell(text, 'good');
      else feedback.replaceChildren(notice(text, 'good'));
    } catch (error) {
      if (!active()) return;
      if (error.status === 401) {
        modal?.close();
        return signin();
      }
      feedback.replaceChildren(notice(errorText(error, change ? '修改密码失败' : '退出其他登录失败'), 'error'));
    } finally {
      if (change) content.reset();
      for (const control of content.elements) control.disabled = false;
      pending = false;
      setBusy?.(false);
      if (active() && (!modal || modal.open)) (change ? currentPassword : revoke).focus();
    }
  }

  if (modal) {
    modal.oncancel = event => { if (pending) event.preventDefault(); };
    modal.onclose = () => content.reset();
  }
}
