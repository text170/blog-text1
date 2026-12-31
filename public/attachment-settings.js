// The administrator's files above this form are separate from everyone's article attachments.
export function mountAttachmentSettings(panel, signal, ui) {
  const { element, notice, api, errorText, renderRoute } = ui;
  const endpoint = '/api/admin/attachment-storage';
  const form = element('form', 'obj-summary attachment-location');
  form.innerHTML = `
    <div class="obj-space">
      <strong>新文章附件的保存位置</strong>
      <p>对所有作者的新上传生效，已有附件保留在原位置。</p>
      <p class="location-setup" hidden>使用云端附件前，请在 .env 配置附件专用的 COS 桶、地域和密钥。</p>
    </div>
    <div class="obj-actions">
      <select aria-label="新附件保存位置" disabled>
        <option value="local">服务器本地</option><option value="cos">腾讯云 COS</option>
      </select>
      <button type="submit" class="button" disabled>保存设置</button>
    </div>
    <div class="location-status" role="status"></div>`;
  panel.querySelector('.obj-box').after(form);
  const location = form.querySelector('select');
  const save = form.querySelector('button');
  const messages = form.querySelector('.location-status');
  let mode;
  function apply(data) {
    mode = location.value = data.mode;
    location.options[1].disabled = !data.cosConfigured;
    form.querySelector('.location-setup').hidden = data.cosConfigured;
    location.disabled = false;
    save.disabled = true;
  }
  async function update(submit) {
    location.disabled = save.disabled = true;
    messages.textContent = submit ? '正在保存…' : '正在读取设置…';
    try {
      const data = submit ? await api(endpoint, signal, 'PUT', { mode: location.value }) : await api(endpoint, signal);
      if (signal.aborted) return;
      apply(data);
      messages.textContent = submit ? '已保存，新附件将存放在' + location.selectedOptions[0].textContent + '。' : '';
    } catch (error) {
      if (signal.aborted) return;
      if ([401, 403].includes(error.status)) return renderRoute();
      messages.replaceChildren(notice(errorText(error, submit ? '未能确认保存结果' : '无法读取设置'), 'error', () => update(false)));
      save.disabled = true;
      location.disabled = !mode;
      if (mode) location.value = mode;
    }
  }
  location.onchange = () => {
    save.disabled = location.value === mode;
    messages.replaceChildren();
  };
  form.onsubmit = event => {
    event.preventDefault();
    if (!save.disabled) void update(true);
  };
  void update(false);
}
