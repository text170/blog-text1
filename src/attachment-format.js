const attachmentKey = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}[.](?:jpg|png|webp|gif|pdf|zip)$/;
const imageTypes = /[.](?:jpg|png|webp|gif)$/;
const maxFileSize = 10 * 1024 * 1024;
const types = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", pdf: "application/pdf", zip: "application/zip" };

async function inspectUpload(filename, body) {
  if (typeof filename !== "string" || !Buffer.isBuffer(body) || !body.length || body.length > maxFileSize) return null;
  const safe = filename.normalize("NFC").replace(/[\\\/:*?"<>|\p{C}]/gu, "_").trim();
  const match = /[.]([a-z]{2,5})$/i.exec(safe);
  if (!match) return null;
  const name = `${Array.from(safe.slice(0, match.index)).slice(0, 140).join("") || "attachment"}${match[0]}`;
  const suffix = match[1].toLowerCase();
  const extension = suffix === "jpeg" ? "jpg" : suffix;
  if (!extension || !Object.hasOwn(types, extension)) return null;
  const { fileTypeFromBuffer } = await import("file-type");
  const detected = await fileTypeFromBuffer(body).catch(() => null);
  if (detected?.ext !== extension || detected.mime !== types[extension]) return null;
  return { name, extension, size: body.length, type: types[extension] };
}

function validateOwner(ownerId) {
  if (ownerId !== "admin" && (typeof ownerId !== "string" ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ownerId))) {
    throw new TypeError("Invalid attachment owner");
  }
}

module.exports = { attachmentKey, imageTypes, maxFileSize, types, inspectUpload, validateOwner };
