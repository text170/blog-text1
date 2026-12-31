const inlineImageLimit = 24 * 1024;

function validInlineImage(source) {
  if (typeof source !== "string" || source.length > Math.ceil(inlineImageLimit / 3) * 4 + 32) return false;
  const match = /^data:image[/](png|jpeg|gif|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(source);
  if (!match || match[2].length % 4) return false;
  const data = match[2];
  const bytes = data.length / 4 * 3 - (data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0);
  if (bytes > inlineImageLimit) return false;
  const head = atob(data.slice(0, 16));
  switch (match[1].toLowerCase()) {
    case "png": return head.startsWith("\x89PNG\r\n\x1a\n");
    case "jpeg": return head.startsWith("\xff\xd8\xff");
    case "gif": return /^GIF8[79]a/.test(head);
    case "webp": return head.startsWith("RIFF") && head.slice(8, 12) === "WEBP";
    default: return false;
  }
}

function validImageSource(source) {
  if (validInlineImage(source)) return true;
  if (typeof source !== "string" || !source || /[\\\x00-\x20\x7f]/.test(source) || source.startsWith("//")) return false;
  try {
    const url = new URL(source, "https://relative.invalid/");
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

module.exports = { inlineImageLimit, validInlineImage, validImageSource };
