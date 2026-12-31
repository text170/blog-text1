export function validPassword(value) {
  if (!value.trim() || value.length > 256) return false;
  const length = [...value].length;
  return length >= 12 && length <= 128;
}

export async function mountAccount(signal, ui, { label, eyebrow, description, stylesheet, icon, open }) {
  const { main, showAccount, readSession, api, element, errorText, notice, renderRoute, sessionChanged } = ui;
  for (const href of ['/account.css', stylesheet]) {
    const css = element('link');
    css.rel = 'stylesheet';
    css.href = href;
    document.head.append(css);
    signal.addEventListener('abort', () => css.remove(), { once: true });
  }
  const page = element('section', 'admin-page');
  page.append(notice('正在检查登录状态…'));
  main.replaceChildren(page);
  let registrationEnabled;

  function enter(user) {
    showAccount(user, registrationEnabled);
    return open(page, signal, ui, user, login);
  }

  function login(note) {
    if (signal.aborted) return;
    showAccount(null, registrationEnabled);
    const form = element('form', 'login-panel obj-login');
    form.method = 'post';
    form.noValidate = true;
    form.innerHTML = `
      <div class="panel-heading">
        <p class="eyebrow"></p>
        <h1></h1>
        <p></p>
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
      <div id="obj-feedback" class="obj-feedback" aria-live="polite"></div>
      <button type="submit" class="button button--primary"></button>`;
    const find = selector => form.querySelector(selector);
    find('.eyebrow').textContent = eyebrow;
    find('h1').textContent = label;
    find('.panel-heading p:last-child').textContent = description;
    if (icon) find('.panel-heading').prepend(icon());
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

    function clearPasswords() {
      password.value = confirmation.value = '';
      reveal.checked = false;
      showPasswords();
    }

    function setMode(register) {
      if (registering === register || submit.disabled) return;
      clearError();
      registering = register;
      signIn.setAttribute('aria-pressed', !register);
      signUp.setAttribute('aria-pressed', register);
      find('#username-help').textContent = register
        ? '3–24 个汉字、英文字母、数字、下划线或短横线，不区分大小写。'
        : '管理员可用 admin 和写作后台密码登录。';
      find('#password-help').hidden = !register;
      if (register) password.setAttribute('aria-describedby', 'password-help');
      else password.removeAttribute('aria-describedby');
      password.autocomplete = register ? 'new-password' : 'current-password';
      confirmation.disabled = confirmation.closest('label').hidden = !register;
      clearPasswords();
      submit.textContent = register ? '注册并进入' : '登录并进入';
      messages.replaceChildren();
    }

    function clearError() {
      const field = find('[aria-invalid]');
      if (!field) return;
      field.removeAttribute('aria-invalid');
      field.removeAttribute('aria-errormessage');
      messages.replaceChildren();
    }

    function invalid(input, text) {
      clearPasswords();
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('aria-errormessage', 'obj-feedback');
      messages.replaceChildren(notice(text, 'error'));
      input.focus();
      input.select();
    }

    reveal.onchange = showPasswords;
    form.addEventListener('input', event => {
      if (event.target !== reveal) clearError();
    });
    signIn.onclick = () => setMode(false);
    signUp.onclick = () => setMode(true);
    setMode(false);
    if (note) messages.append(note);
    page.replaceChildren(form);

    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submit.disabled || signal.aborted) return;
      clearError();
      const name = username.value.normalize('NFKC').trim().toLowerCase();
      if (!name) return invalid(username, '请填写用户名。');
      if (!password.value) return invalid(password, '请填写密码。');
      if (registering) {
        if (!/^[a-z0-9_\p{Unified_Ideograph}-]{3,24}$/u.test(name)) return invalid(username, '请按提示填写用户名。');
        if (name === 'admin') return invalid(username, 'admin 是管理员专用账号，请换一个用户名。');
        if (!validPassword(password.value)) return invalid(password, '密码应为 12–128 个字符，且不能全为空白。');
        if (password.value !== confirmation.value) return invalid(password, '两次输入的密码不一致，请重新输入。');
      }
      const verb = registering ? '注册' : '登录';
      const path = registering ? '/api/auth/register' : '/api/auth/login';
      submit.disabled = signIn.disabled = signUp.disabled = true;
      messages.replaceChildren(notice('正在' + verb + '…'));
      try {
        const result = await api(path, signal, 'POST', { username: name, password: password.value });
        if (signal.aborted) return;
        if (!result.authenticated || !result.user) throw new Error('未能建立登录会话。');
        clearPasswords();
        sessionChanged();
        await enter(result.user);
      } catch (error) {
        if (signal.aborted) return;
        invalid(registering ? username : password, errorText(error, verb + '失败'));
      } finally {
        submit.disabled = signIn.disabled = signUp.disabled = false;
      }
    });
  }

  try {
    const session = await readSession(signal);
    if (signal.aborted) return;
    registrationEnabled = session.registrationEnabled;
    if (session.authenticated && session.user) await enter(session.user);
    else login();
  } catch (error) {
    if (!signal.aborted) page.replaceChildren(notice(errorText(error, '无法打开' + label), 'error', () => void renderRoute()));
  }
}
