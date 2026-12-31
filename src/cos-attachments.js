"use strict";

const { randomUUID } = require("node:crypto");
const { attachmentKey, types, maxFileSize, validateOwner } = require("./attachment-format");
const { validPacking, packAttachment, unpackAttachment } = require("./attachment-packing");

class CosAttachmentError extends Error {
  constructor() {
    super("腾讯云 COS 附件操作失败，请检查私有桶、地域、权限及网络。");
  }
}

function settings(env) {
  const Bucket = env.ATTACHMENT_COS_BUCKET?.trim() || env.COS_BUCKET?.trim();
  const Region = env.ATTACHMENT_COS_REGION?.trim() || env.COS_REGION?.trim();
  const ownKeys = env.ATTACHMENT_COS_SECRET_ID?.trim() || env.ATTACHMENT_COS_SECRET_KEY?.trim();
  const SecretId = (ownKeys ? env.ATTACHMENT_COS_SECRET_ID : env.COS_SECRET_ID)?.trim();
  const SecretKey = (ownKeys ? env.ATTACHMENT_COS_SECRET_KEY : env.COS_SECRET_KEY)?.trim();
  if (!Bucket || !/^[a-z0-9][a-z0-9-]*-[0-9]+$/.test(Bucket) || Bucket.length > 63) {
    throw new Error("请设置包含 APPID 的 ATTACHMENT_COS_BUCKET。");
  }
  if (!Region || !/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(Region)) throw new Error("请检查 ATTACHMENT_COS_REGION。");
  if (!SecretId || !SecretKey) throw new Error("请成对配置 ATTACHMENT_COS_SECRET_ID 和 ATTACHMENT_COS_SECRET_KEY。");
  const prefix = (env.ATTACHMENT_COS_PREFIX?.trim() || "blog/attachments").replace(/\/$/, "") + "/";
  const articles = (env.COS_PREFIX?.trim() || "blog/articles").replace(/\/+$/, "") + "/";
  if (Buffer.byteLength(prefix) > 800 || !/^(?:[\p{L}\p{N}_-][\p{L}\p{N}_.-]*\/)+$/u.test(prefix)
    || (Bucket === env.COS_BUCKET?.trim() && (prefix.startsWith(articles) || articles.startsWith(prefix)))) {
    throw new Error("ATTACHMENT_COS_PREFIX 必须是与文章目录隔离的相对路径。");
  }
  return { bucket: { Bucket, Region }, prefix, SecretId, SecretKey };
}

function checkMetadata({ key, name, type, size, createdAt }) {
  if (typeof key !== "string" || !attachmentKey.test(key) || type !== types[key.split(".").at(-1)]
    || typeof name !== "string" || !name.trim() || name.length > 300 || /[\\\/:*?"<>|\p{C}]/u.test(name)
    || typeof createdAt !== "string" || !Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt
    || !Number.isSafeInteger(size) || size < 1 || size > maxFileSize) throw new CosAttachmentError();
  return { key, name, type, size, createdAt };
}

function record(key, headers) {
  const encoded = headers?.["x-cos-meta-blog-name"];
  if (typeof encoded !== "string" || encoded.length > 1024) throw new CosAttachmentError();
  const name = Buffer.from(encoded, "base64url").toString("utf8");
  if (Buffer.from(name).toString("base64url") !== encoded) throw new CosAttachmentError();
  const encoding = headers["x-cos-meta-blog-encoding"];
  const originalSize = headers["x-cos-meta-blog-size"];
  const storedSize = Number(headers["content-length"]);
  if ((encoding === undefined) !== (originalSize === undefined)
    || (originalSize !== undefined && !/^[1-9]\d*$/.test(originalSize))
    || (headers["content-encoding"] && headers["content-encoding"] !== (encoding ?? "identity"))) {
    throw new CosAttachmentError();
  }
  const attachment = checkMetadata({
    key, name, type: headers["content-type"], size: originalSize === undefined ? storedSize : Number(originalSize),
    createdAt: headers["x-cos-meta-blog-created"],
  });
  if (!validPacking(attachment, encoding, storedSize)) throw new CosAttachmentError();
  return { attachment, encoding, storedSize };
}

function createCosAttachments(env, injectedClient) {
  const { bucket, prefix, SecretId, SecretKey } = settings(env);
  const client = injectedClient ?? new (require("cos-nodejs-sdk-v5"))({
    SecretId, SecretKey, Protocol: "https:", Timeout: 30000, UploadCheckContentMd5: true,
  });

  async function request(method, params) {
    try {
      return await client[method]({ ...bucket, ...params });
    } catch (error) {
      const code = error?.error?.Code || error?.Code || error?.code;
      // A missing HEAD response can have no XML error body. Never hide a bucket or permission error.
      if (["headObject", "getObject"].includes(method) && (code === "NoSuchKey"
        || (error?.statusCode === 404 && (!code || code === "NotFound" || code === "404")))) return null;
      // SDK exceptions can contain signed requests and credentials.
      throw new CosAttachmentError();
    }
  }

  return function forOwner(owner = "admin") {
    validateOwner(owner);
    const Prefix = prefix + owner + "/";
    function target(key) {
      if (typeof key !== "string" || !attachmentKey.test(key)) throw new TypeError("Invalid attachment key");
      return { Key: Prefix + key };
    }

    async function get(key) {
      const result = await request("headObject", target(key));
      return result && record(key, result.headers).attachment;
    }

    async function list() {
      const rows = [];
      let marker;
      for (;;) {
        const page = await request("getBucket", { Prefix, MaxKeys: 1000, ...(marker && { Marker: marker }) });
        const objects = page.Contents ?? [];
        if (!Array.isArray(objects) || objects.length > 1000) throw new CosAttachmentError();
        const keys = objects.filter(item => typeof item?.Key === "string" && item.Key.startsWith(Prefix))
          .map(item => item.Key.slice(Prefix.length)).filter(key => attachmentKey.test(key));
        // List returns no user metadata. Limit simultaneous HEADs and never download bodies for this view.
        for (let i = 0; i < keys.length; i += 8) {
          const batch = await Promise.all(keys.slice(i, i + 8).map(get));
          rows.push(...batch.filter(Boolean));
        }
        if (page.IsTruncated !== true && page.IsTruncated !== "true") break;
        const next = page.NextMarker || objects.at(-1)?.Key;
        if (typeof next !== "string" || !next.startsWith(Prefix)
          || (marker && Buffer.compare(Buffer.from(next), Buffer.from(marker)) <= 0)) throw new CosAttachmentError();
        marker = next;
      }
      return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }

    async function read(key) {
      // Fetch metadata and bytes in the same response, capped at one byte over the allowed size.
      const row = await request("getObject", { ...target(key), Range: "bytes=0-" + maxFileSize, BodyType: "buffer" });
      if (!row) return null;
      const item = record(key, row.headers);
      const range = row.headers["content-range"];
      if (range && range !== "bytes 0-" + (item.storedSize - 1) + "/" + item.storedSize) throw new CosAttachmentError();
      try {
        return await unpackAttachment(item, row.Body);
      } catch {
        throw new CosAttachmentError();
      }
    }

    async function put(fields, body) {
      const attachment = checkMetadata(fields);
      if (!Buffer.isBuffer(body) || body.length !== attachment.size) throw new CosAttachmentError();
      const { bytes, encoding } = await packAttachment(attachment, body);
      // One private object per upload. A metadata sidecar could get out of sync with its body.
      await request("putObject", {
        ...target(attachment.key), Body: bytes, ContentLength: bytes.length, ContentType: attachment.type,
        ...(encoding && { ContentEncoding: encoding }),
        Headers: {
          "x-cos-forbid-overwrite": "true",
          "x-cos-meta-blog-name": Buffer.from(attachment.name).toString("base64url"),
          "x-cos-meta-blog-created": attachment.createdAt,
          ...(encoding && {
            "x-cos-meta-blog-encoding": encoding,
            "x-cos-meta-blog-size": String(attachment.size),
          }),
        },
      });
      return attachment;
    }

    return {
      get, list, read,
      async checkAccess() {
        await request("getBucket", { Prefix, MaxKeys: 1 });
      },
      save(info, body) {
        return put({ ...info, key: randomUUID() + "." + info.extension, createdAt: new Date().toISOString() }, body);
      },
      async importFile(attachment, body) {
        // Migration reuses existing IDs. COS ignores forbid-overwrite when versioning is enabled.
        const { VersioningConfiguration: version } = await request("getBucketVersioning", {});
        if (!version || typeof version !== "object" || Array.isArray(version) || Object.keys(version).length) {
          throw new Error("迁移到 COS 需要从未启用版本控制的目标桶，以保证同名对象不会被覆盖。");
        }
        return put(attachment, body);
      },
      async remove(key) {
        await request("deleteObject", target(key));
      },
    };
  };
}

module.exports = { createCosAttachments, CosAttachmentError };
