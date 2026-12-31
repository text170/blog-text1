(() => {
  'use strict';

  // The script directory is the site root, even on nested GitHub Pages URLs.
  const key = 'paper-pixels:bookmarks:' + new URL('.', document.currentScript.src).pathname;
  const valid = id => typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id);
  const changes = new EventTarget();
  let temporary = false;
  let saved = new Set();

  function read() {
    if (temporary) return;
    let raw;
    try { raw = localStorage.getItem(key); }
    catch { temporary = true; return; }
    let ids;
    try { ids = JSON.parse(raw); } catch { /* Ignore malformed entries. */ }
    saved = new Set(Array.isArray(ids) ? ids.filter(valid) : []);
  }

  function refresh() {
    if (temporary) return;
    read();
    changes.dispatchEvent(new Event('change'));
  }
  read();
  window.addEventListener('storage', event => {
    if (event.key === key || event.key === null) refresh();
  });
  window.addEventListener('pageshow', event => {
    if (event.persisted) refresh();
  });

  function bindFilter(button, onChange, signal) {
    const options = { signal };
    const active = () => button.getAttribute('aria-pressed') === 'true';
    const reset = () => button.setAttribute('aria-pressed', 'false');
    button.type = 'button';
    reset();
    button.addEventListener('click', () => {
      button.setAttribute('aria-pressed', String(!active()));
      onChange();
    }, options);
    changes.addEventListener('change', () => { if (active()) onChange(); }, options);
    return { get active() { return active(); }, reset };
  }

  function toggleButton(id, signal) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'text-action bookmark-toggle';
    button.disabled = !valid(id);
    button.innerHTML = '<svg width="16" height="16" viewBox="0 0 20 20" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><path d="M5 2.5h10a1 1 0 0 1 1 1v14l-6-4-6 4v-14a1 1 0 0 1 1-1Z"/></svg>';
    const label = document.createElement('span');
    button.append(label);
    function render() {
      const marked = saved.has(id);
      button.setAttribute('aria-pressed', String(marked));
      button.firstElementChild.setAttribute('fill', marked ? 'currentColor' : 'none');
      label.textContent = marked ? '已收藏' : '收藏文章';
      button.title = marked ? '取消收藏' : '收藏到当前浏览器';
    }
    render();
    changes.addEventListener('change', render, { signal });
    let warning;
    button.addEventListener('click', () => {
      if (!valid(id)) return;
      read();
      if (!saved.delete(id)) saved.add(id);
      if (!temporary) {
        try {
          if (saved.size) localStorage.setItem(key, JSON.stringify([...saved]));
          else localStorage.removeItem(key);
        } catch { temporary = true; }
      }
      if (temporary && !warning) {
        warning = document.createElement('p');
        warning.className = 'notice bookmark-notice';
        warning.setAttribute('role', 'status');
        warning.textContent = '浏览器无法保存收藏。当前修改仅在本页有效，刷新或关闭页面后会丢失。';
        (button.closest('.article-tools') || button).after(warning);
      }
      changes.dispatchEvent(new Event('change'));
    }, { signal });
    return button;
  }

  window.readingList = { bindFilter, includes: id => saved.has(id), toggleButton };
})();
