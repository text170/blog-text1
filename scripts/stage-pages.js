const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createStorage } = require("../src/storage");
const { createAttachmentLibrary } = require("../src/attachment-library");
const { isArticleId, lstatIfExists, renderArticle, snapshotDirectory, snapshotDirExists, validateArticle } = require("./build-pages");

async function ensureSnapshotDir(directory) {
  if (!(await snapshotDirExists(directory))) await fs.mkdir(directory);
}

async function checkSnapshotFile(file) {
  const stat = await lstatIfExists(file);
  if (stat && !stat.isFile()) throw new Error(`Not a regular Pages snapshot file: ${path.basename(file)}`);
  return Boolean(stat);
}

async function replaceArticleFile(file, article) {
  const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);
  const handle = await fs.open(temp, "wx");
  try {
    try {
      await handle.writeFile(`${JSON.stringify(article, null, 2)}\n`);
    } finally {
      await handle.close();
    }
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function stagePages(id, { env = process.env, contentDir = snapshotDirectory } = {}) {
  if (!isArticleId(id)) throw new Error("Expected one lowercase article UUID");
  if ((env.BLOG_STORAGE?.trim().toLowerCase() || "local") !== "local") {
    throw new Error("Pages staging requires BLOG_STORAGE=local");
  }
  const store = await createStorage({ ...env, BLOG_DEMO_CONTENT: "false" });
  const source = await store.get(id);
  if (!source || source.status !== "published" || (source.visibility !== undefined && source.visibility !== "public")) {
    throw new Error(`Not a published local article: ${id}`);
  }
  const article = validateArticle(source, id);
  const { keys } = renderArticle(article);
  const media = new Map();
  if (keys.size) {
    // Keep the owner's storage identifier local. Only the byline is staged.
    const owner = source.authorId ?? "admin";
    if (article.author === "admin" ? owner !== "admin" : !isArticleId(owner)) {
      throw new Error(`Missing or invalid local attachment owner: ${id}`);
    }
    const attachments = (await createAttachmentLibrary(env)).forOwner(owner);
    for (const key of keys) {
      const stored = await attachments.read(key);
      if (!stored || stored.attachment?.key !== key || !Buffer.isBuffer(stored.body)) {
        throw new Error(`Missing or invalid local attachment: ${key}`);
      }
      media.set(key, stored.body);
    }
  }

  const articlesDir = path.join(contentDir, "articles");
  const mediaDir = path.join(contentDir, "media");
  await ensureSnapshotDir(contentDir);
  await ensureSnapshotDir(articlesDir);
  const articleFile = path.join(articlesDir, `${id}.json`);
  await checkSnapshotFile(articleFile);
  if (media.size) {
    await ensureSnapshotDir(mediaDir);
    const pending = new Map();
    for (const [key, body] of media) {
      const file = path.join(mediaDir, key);
      if (!(await checkSnapshotFile(file))) pending.set(file, body);
      else if (!(await fs.readFile(file)).equals(body)) throw new Error(`Conflicting Pages attachment: ${key}`);
    }
    for (const [file, body] of pending) await fs.writeFile(file, body, { flag: "wx" });
  }
  await replaceArticleFile(articleFile, article);
  return { id, attachments: [...keys] };
}

async function main() {
  if (process.argv.length !== 3 || !isArticleId(process.argv[2])) {
    throw new Error("Usage: node --env-file-if-exists=.env scripts/stage-pages.js <article-uuid>");
  }
  const { id, attachments } = await stagePages(process.argv[2]);
  console.log(`Staged ${id} with ${attachments.length} attachment(s). Review pages-content before committing.`);
}

if (require.main === module) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
module.exports = { stagePages };
