const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { Script } = require("node:vm");

const script = new Script(readFileSync(require.resolve("../public/reading-list.js"), "utf8"));
const id = "0e8f08b7-6e41-4f62-8d11-c3c43418b1ad";

class Element extends EventTarget {
  attrs = new Map();
  setAttribute(key, value) { this.attrs.set(key, String(value)); }
  getAttribute(key) { return this.attrs.get(key); }
  set innerHTML(html) { this.firstElementChild = new Element(); }
  append(child) { this.lastElementChild = child; }
  closest() { return null; }
  after(node) { this.nextElementSibling = node; }
  click() { this.dispatchEvent(new Event("click")); }
}

function tab(data, path = "/blog/") {
  const window = new EventTarget();
  const document = {
    currentScript: { src: `https://example.invalid${path}reading-list.js` },
    createElement: () => new Element(),
  };
  const localStorage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  };
  script.runInNewContext({ window, document, localStorage, EventTarget, Event, URL });
  return window;
}

test("bookmarks persist only UUIDs and stay within the site's path", () => {
  const data = new Map();
  const list = tab(data).readingList;
  assert.ok(list.toggleButton("invalid").disabled);
  const button = list.toggleButton(id);
  button.click();
  assert.equal(button.getAttribute("aria-pressed"), "true");
  assert.deepEqual([...data.values()], [JSON.stringify([id])]);
  assert.ok(tab(data).readingList.includes(id));
  assert.ok(!tab(data, "/").readingList.includes(id));
  button.click();
  assert.equal(button.getAttribute("aria-pressed"), "false");
  assert.ok(!tab(data).readingList.includes(id));
});

test("storage events refresh an active filter until it is reset or unbound", () => {
  const data = new Map();
  const home = tab(data);
  const button = new Element();
  const controller = new AbortController();
  const updates = [];
  const filter = home.readingList.bindFilter(button, () => updates.push(home.readingList.includes(id)), controller.signal);
  assert.equal(filter.active, false);
  button.click();
  const article = tab(data).readingList.toggleButton(id);
  article.click();
  const key = data.keys().next().value;
  const notify = () => home.dispatchEvent(Object.assign(new Event("storage"), { key }));
  notify();
  assert.deepEqual(updates, [false, true]);
  filter.reset();
  article.click();
  notify();
  assert.ok(!home.readingList.includes(id));
  assert.deepEqual(updates, [false, true]);
  button.click();
  controller.abort();
  notify();
  assert.deepEqual(updates, [false, true, false]);
});

test("failed storage writes leave bookmarks usable in memory and show a warning", () => {
  const data = new Map();
  data.set = () => { throw new Error("Quota exceeded"); };
  const list = tab(data).readingList;
  const button = list.toggleButton(id);
  button.click();
  assert.ok(list.includes(id));
  assert.match(button.nextElementSibling.textContent, /仅在本页/);
  assert.ok(!tab(data).readingList.includes(id));
  button.click();
  assert.ok(!list.includes(id));
});
