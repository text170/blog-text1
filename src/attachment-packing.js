"use strict";

const { promisify } = require("node:util");
const zlib = require("node:zlib");
const { maxFileSize } = require("./attachment-format");

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const eligible = new Set(["application/pdf", "application/zip", "image/gif"]);
const packedLimit = size => Math.floor(size * 95 / 100);

// The public size is always the original byte count, including for ZIP export quotas.
function validPacking({ size, type }, encoding, storedSize) {
  if (!Number.isSafeInteger(size) || size < 1 || size > maxFileSize) return false;
  if (encoding === undefined) return storedSize === size;
  return encoding === "gzip" && eligible.has(type) && Number.isSafeInteger(storedSize)
    && storedSize >= 20 && storedSize <= packedLimit(size);
}

async function packAttachment(attachment, body) {
  if (!Buffer.isBuffer(body) || !validPacking(attachment, undefined, body.length)) {
    throw new Error("Invalid attachment size");
  }
  if (eligible.has(attachment.type) && packedLimit(body.length) >= 20) {
    try {
      // Stop allocating output once the candidate cannot save at least 5%.
      const bytes = await gzip(body, { level: 6, maxOutputLength: packedLimit(body.length) });
      return { bytes, encoding: "gzip" };
    } catch (error) {
      if (error.code !== "ERR_BUFFER_TOO_LARGE") throw error;
    }
  }
  return { bytes: body };
}

async function unpackAttachment({ attachment, encoding, storedSize }, bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length !== storedSize || !validPacking(attachment, encoding, storedSize)) {
    throw new Error("Invalid stored attachment");
  }
  if (!encoding) return { attachment, body: bytes };
  // Our encoder writes a single gzip member. Its trailer is a cheap early check, not an allocation bound.
  if (bytes.readUInt32LE(bytes.length - 4) !== attachment.size) throw new Error("Invalid gzip size");
  const body = await gunzip(bytes, { maxOutputLength: attachment.size });
  if (body.length !== attachment.size) throw new Error("Invalid decompressed attachment size");
  return { attachment, body, gzip: bytes };
}

module.exports = { validPacking, packAttachment, unpackAttachment };
