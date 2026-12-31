"use strict";

const maxBytes = 10 * 1024 ** 2;
class CosObjectError extends Error {}
const failure = (status, message) => Object.assign(new CosObjectError(message), { status });
const conflict = () => failure(409, "COS object already exists or has changed");

function validPath(path) {
  return typeof path === "string" && path.length <= 850 && path.normalize("NFC") === path
    && !/[\\:*?"<>|\p{C}]|%[0-9a-f]{2}/iu.test(path)
    && path.replace(/\/$/, "").split("/").every(part => part && part.trim() === part && !part.endsWith("."));
}

function metadata(key, length, modified, tag) {
  const size = Number(length);
  const time = Date.parse(modified);
  const etag = typeof tag === "string" && tag.replace(/^"|"$/g, "");
  if (!/^\d+$/.test(length) || !Number.isSafeInteger(size) || !Number.isFinite(time)
    || !etag || /["\s\p{C}]/u.test(etag)) {
    throw failure(502, "Invalid COS metadata");
  }
  return { key, size, updatedAt: new Date(time).toISOString(), etag };
}

function validPrefix(prefix, reserved = ["blog/articles/", "blog/attachments/"]) {
  return validPath(prefix) && prefix.endsWith("/") && Buffer.byteLength(prefix) < 850
    && reserved.every(path => validPath(path) && !path.startsWith(prefix) && !prefix.startsWith(path));
}

function createCosObjects(client, { Bucket, Region, prefix, reserved }) {
  if (!validPrefix(prefix, reserved)) {
    throw new TypeError("An independent COS manager prefix is required");
  }
  if (!Bucket || !Region) throw new TypeError("COS Bucket and Region are required");
  const bucket = { Bucket, Region };
  const validKey = key => validPath(key) && Buffer.byteLength(prefix + key) <= 850
    && Buffer.byteLength(key) <= 512 && key.replace(/\/$/, "").split("/").length <= 16
    && key.split("/").every(part => Buffer.byteLength(part) <= 200);
  function target(key) {
    if (!validKey(key)) throw failure(400, "Invalid COS object key");
    return { ...bucket, Key: prefix + key };
  }

  async function list() {
    const objects = [];
    let marker;
    for (let page = 0; page < 10; page++) {
      const { Contents = [], IsTruncated, NextMarker } = await client.getBucket({
        ...bucket, Prefix: prefix, Marker: marker, MaxKeys: 1000,
      });
      if (!Array.isArray(Contents) || Contents.length > 1000) throw failure(502, "Invalid COS page");
      for (const { Key, Size, LastModified, ETag } of Contents) {
        if (typeof Key !== "string" || !Key.startsWith(prefix)) continue;
        const key = Key.slice(prefix.length);
        if (validKey(key)) objects.push(metadata(key, Size, LastModified, ETag));
      }
      if (IsTruncated !== true && IsTruncated !== "true") return objects;
      const next = NextMarker || Contents.at(-1)?.Key;
      // COS markers advance in UTF-8 byte order, which differs from JS string order.
      if (typeof next !== "string" || !next.startsWith(prefix) || Buffer.byteLength(next) > 850
        || (marker && Buffer.compare(Buffer.from(next), Buffer.from(marker)) <= 0)) {
        throw failure(502, "Invalid COS continuation marker");
      }
      marker = next;
    }
    throw failure(413, "COS listing exceeds 10 pages");
  }

  async function read(key, includeBody) {
    const params = target(key);
    try {
      const { headers, ETag } = await client.headObject(params);
      const item = metadata(key, headers["content-length"], headers["last-modified"], ETag);
      if (!includeBody) return item;
      if (item.size > maxBytes) throw failure(413, "COS object exceeds 10 MiB");
      if (!item.size) return { ...item, body: Buffer.alloc(0) };
      const result = await client.getObject({ ...params, IfMatch: ETag, Range: `bytes=0-${item.size - 1}` });
      if (result.ETag !== ETag) throw conflict();
      if (!Buffer.isBuffer(result.Body) || result.Body.length !== item.size) throw failure(502, "Invalid COS body");
      return { ...item, body: result.Body };
    } catch (error) {
      const code = error?.error?.Code || error?.Code || error?.code;
      if (code === "NoSuchKey" || (error?.statusCode === 404 && (!code || code === "404" || code === "NotFound"))) return null;
      if (error?.statusCode === 412 || code === "PreconditionFailed") throw conflict();
      throw error;
    }
  }

  async function put(key, body) {
    const params = target(key);
    if (!Buffer.isBuffer(body) || (key.endsWith("/") && body.length)) throw failure(400, "Invalid COS body");
    if (body.length > maxBytes) throw failure(413, "COS object exceeds 10 MiB");
    // COS ignores forbid-overwrite on versioned buckets. Keep the bucket unversioned.
    const { VersioningConfiguration: configuration } = await client.getBucketVersioning(bucket);
    if (!configuration || typeof configuration !== "object" || Array.isArray(configuration)
      || Object.keys(configuration).length) {
      throw failure(501, "Create-only uploads require an unversioned COS bucket");
    }
    try {
      const { ETag, headers } = await client.putObject({
        ...params, Body: body, ContentLength: body.length, ContentType: "application/octet-stream",
        Headers: { "x-cos-forbid-overwrite": "true" },
      });
      return metadata(key, body.length, headers.date, ETag);
    } catch (error) {
      if (error.statusCode === 409 || error.code === "FileAlreadyExists") throw conflict();
      throw error;
    }
  }

  async function remove(key, etag) {
    const item = await read(key, false);
    if (!item) throw failure(404, "COS object not found");
    if (item.etag !== etag) throw conflict();
    // DELETE Object documents versionId only. HEAD followed by DELETE could erase a concurrent replacement.
    throw failure(501, "COS does not guarantee deletion conditional on ETag");
  }

  return { list, get: key => read(key, true), put, remove };
}

module.exports = { createCosObjects, CosObjectError, validPrefix };
