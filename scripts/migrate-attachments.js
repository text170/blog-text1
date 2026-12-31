const fs = require("node:fs/promises");
const path = require("node:path");
const { isDeepStrictEqual } = require("node:util");
const { attachmentKey, createAttachmentProvider, inspectUpload, maxFileSize } = require("../src/attachments");

const memberId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
class MigrationError extends Error {}

async function checkDirectory(dir) {
  if (!(await fs.lstat(dir)).isDirectory()) throw new MigrationError("附件目录无效或包含符号链接。");
}

async function directoryEntries(dir) {
  await checkDirectory(dir);
  return (await fs.readdir(dir)).sort();
}

async function inventory(base) {
  const files = [];
  let names;
  try {
    names = await directoryEntries(base);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  // Older administrator uploads have no owner directory.
  for (const name of names) {
    if (attachmentKey.test(name)) files.push({ owner: "admin", key: name });
    if (!memberId.test(name)) continue;
    for (const key of await directoryEntries(path.join(base, name))) {
      if (attachmentKey.test(key)) files.push({ owner: name, key });
    }
  }
  return files;
}

async function readLocal(provider, base, { owner, key }) {
  const folder = owner === "admin" ? base : path.join(base, owner);
  const dir = path.join(folder, key);
  await checkDirectory(base);
  if (owner !== "admin") await checkDirectory(folder);
  await checkDirectory(dir);
  for (const [file, limit] of [["metadata.json", 16384], ["content", maxFileSize]]) {
    const stat = await fs.lstat(path.join(dir, file));
    if (!stat.isFile() || stat.size < 1 || stat.size > limit) throw new MigrationError("附件文件无效或包含符号链接。");
  }
  const stored = await provider.forOwner(owner).read(key);
  if (!stored) throw new MigrationError("本地附件不完整。");
  const { attachment, body } = stored;
  const info = await inspectUpload(attachment.name, body);
  if (!info || info.type !== attachment.type || info.name !== attachment.name || !key.endsWith(`.${info.extension}`)
    || new Date(attachment.createdAt).toISOString() !== attachment.createdAt) {
    throw new MigrationError("本地附件的格式或元数据不正确。");
  }
  return stored;
}

function sameFile(source, target) {
  return isDeepStrictEqual(source.attachment, target?.attachment)
    && Buffer.isBuffer(target?.body) && source.body.equals(target.body);
}

async function migrateAttachments(args = [], options = {}) {
  if (args.length && (args.length !== 1 || args[0] !== "--apply")) {
    throw new MigrationError("仅支持无参数预检或 --apply 迁移。");
  }
  try {
    return await transfer(args[0] === "--apply", options);
  } catch (error) {
    // Filesystem and SDK errors may contain private filenames, URLs or credentials.
    if (error instanceof MigrationError) throw error;
    throw new MigrationError(args.length
      ? "请检查本地附件、COS 配置、读写权限及版本控制查询权限。新迁入的对象需要目标桶从未启用版本控制。"
      : "请检查本地附件目录和文件完整性。");
  }
}

async function transfer(apply, { env = process.env, createProvider = createAttachmentProvider }) {
  const data = path.resolve(env.BLOG_DATA_DIR || "./data");
  const base = path.join(data, "attachments");
  const local = createProvider({ ...env, BLOG_ATTACHMENT_STORAGE: "local" });
  const result = { checked: 0, bytes: 0, uploaded: 0, skipped: 0 };
  // Check every source before connecting to COS. Retain only paths, not file bodies.
  await checkDirectory(data);
  const files = await inventory(base);
  for (const file of files) {
    const { attachment } = await readLocal(local, base, file);
    result.checked++;
    result.bytes += attachment.size;
  }
  if (!apply) return result;

  const cloud = createProvider({ ...env, BLOG_ATTACHMENT_STORAGE: "cos" });
  if (cloud.mode !== "cos") throw new MigrationError("请检查附件 COS 存储配置。");
  for (const file of files) {
    const source = await readLocal(local, base, file);
    const target = cloud.forOwner(file.owner);
    const existing = await target.read(file.key);
    if (existing) {
      if (!sameFile(source, existing)) throw new MigrationError("COS 已存在同名但内容或元数据不同的对象，已停止迁移。");
      result.skipped++;
      continue;
    }
    await target.importFile(source.attachment, source.body);
    if (!sameFile(source, await target.read(file.key))) throw new MigrationError("COS 上传后读回校验失败，已停止迁移。");
    result.uploaded++;
  }
  return result;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  migrateAttachments(args).then(({ checked, bytes, uploaded, skipped }) => {
    console.log(`本地预检通过，共 ${checked} 个附件，合计 ${bytes} 字节。`);
    console.log(args.length ? `已上传并校验 ${uploaded} 个，跳过 ${skipped} 个相同对象。` : "仅检查本地文件，未访问 COS。");
  }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { migrateAttachments };
