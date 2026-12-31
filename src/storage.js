'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const demoArticles = require('./demo-articles');

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const READ_CONCURRENCY = 8;

function articleId(id) {
  if (typeof id !== 'string' || id.length !== 36 || !UUID.test(id)) {
    throw new TypeError('Article id must be a UUID');
  }
  return id.toLowerCase();
}

function filenameId(name) {
  if (name.length !== 41 || !name.endsWith('.json')) return null;
  const id = name.slice(0, -5);
  return id === id.toLowerCase() && UUID.test(id) ? id : null;
}

async function readArticles(ids, get) {
  const articles = [];
  for (let i = 0; i < ids.length; i += READ_CONCURRENCY) {
    const batch = await Promise.all(ids.slice(i, i + READ_CONCURRENCY).map(get));
    articles.push(...batch.filter((article) => article !== null));
  }
  return articles;
}

function serialize(article) {
  return `${JSON.stringify(article, null, 2)}\n`;
}

async function createLocalStorage(env) {
  const dir = path.resolve(env.BLOG_DATA_DIR || './data');
  await fs.mkdir(dir, { recursive: true });
  const fileFor = (id) => path.join(dir, `${articleId(id)}.json`);

  async function get(id) {
    const file = fileFor(id);
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async function save(article) {
    const file = fileFor(article.id);
    const body = serialize(article);
    const temp = path.join(dir, `.${randomUUID()}.tmp`);
    const handle = await fs.open(temp, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(body, 'utf8');
      } finally {
        await handle.close();
      }
      await fs.rename(temp, file);
    } catch (error) {
      await fs.rm(temp, { force: true }).catch(() => {});
      throw error;
    }
  }

  async function idsInDirectory() {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    return entries.filter((entry) => entry.isFile()).map((entry) => filenameId(entry.name)).filter(Boolean);
  }

  if (env.BLOG_DEMO_CONTENT?.trim().toLowerCase() !== 'false' && !(await idsInDirectory()).length) {
    for (const article of demoArticles) await save(article);
  }
  return { list: async () => readArticles(await idsInDirectory(), get), get, save };
}

function createCosStorage(env) {
  const required = ['COS_SECRET_ID', 'COS_SECRET_KEY', 'COS_BUCKET', 'COS_REGION'];
  const missing = required.filter((key) => !env[key]?.trim());
  if (missing.length) throw new Error(`Missing COS storage configuration: ${missing.join(', ')}`);

  const COS = require('cos-nodejs-sdk-v5');
  const client = new COS({ SecretId: env.COS_SECRET_ID.trim(), SecretKey: env.COS_SECRET_KEY.trim(), Protocol: 'https:' });
  const location = { Bucket: env.COS_BUCKET.trim(), Region: env.COS_REGION.trim() };
  const prefix = `${(env.COS_PREFIX?.trim() || 'blog/articles/').replace(/[/]+$/, '')}/`;
  const keyFor = (id) => `${prefix}${articleId(id)}.json`;
  const call = (method, params) => new Promise((resolve, reject) => {
    client[method]({ ...location, ...params }, (error, data) => (error ? reject(error) : resolve(data)));
  });

  async function get(id) {
    const Key = keyFor(id);
    try {
      const { Body } = await call('getObject', { Key });
      return JSON.parse(Body.toString('utf8'));
    } catch (error) {
      if ([error.code, error.Code, error.error?.Code].includes('NoSuchKey')) return null;
      throw error;
    }
  }

  async function list() {
    const articles = [];
    let marker;
    for (;;) {
      const page = await call('getBucket', { Prefix: prefix, MaxKeys: 1000, ...(marker ? { Marker: marker } : {}) });
      const objects = page.Contents || [];
      const ids = objects.map(({ Key }) => Key.startsWith(prefix) ? filenameId(Key.slice(prefix.length)) : null).filter(Boolean);
      for (const article of await readArticles(ids, get)) articles.push(article);
      if (page.IsTruncated !== 'true' && page.IsTruncated !== true) return articles;
      const next = page.NextMarker || objects.at(-1)?.Key;
      if (!next || next === marker) throw new Error('COS listing returned no advancing marker');
      marker = next;
    }
  }

  async function save(article) {
    const Key = keyFor(article.id);
    await call('putObject', { Key, Body: Buffer.from(serialize(article)), ContentType: 'application/json; charset=utf-8' });
  }

  // Objects inherit the bucket's ACL; deployment must use a private bucket.
  return { list, get, save };
}

async function createStorage(env = process.env) {
  const mode = env.BLOG_STORAGE?.trim().toLowerCase() || 'local';
  if (mode === 'local') return createLocalStorage(env);
  if (mode === 'cos') return createCosStorage(env);
  throw new Error('BLOG_STORAGE must be local or cos');
}

module.exports = { createStorage };
