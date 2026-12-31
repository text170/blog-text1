// Only encode confirmed still images. Animated or unfamiliar containers pass through intact.
export function stillImage(name, bytes) {
  const view = new DataView(bytes);
  if (/\.jpe?g$/i.test(name)) {
    return bytes.byteLength >= 3 && view.getUint16(0) === 0xffd8 && view.getUint8(2) === 0xff;
  }
  if (/\.webp$/i.test(name)) {
    if (bytes.byteLength < 21 || view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57454250) return false;
    const chunk = view.getUint32(12);
    // A VP8X animation must set bit 1 of its feature flags. VP8 and VP8L are single frames.
    return chunk === 0x56503820 || chunk === 0x5650384c || (chunk === 0x56503858 && !(view.getUint8(20) & 2));
  }
  if (!/\.png$/i.test(name) || bytes.byteLength < 8 || view.getUint32(0) !== 0x89504e47
    || view.getUint32(4) !== 0x0d0a1a0a) return false;
  for (let offset = 8; offset + 8 <= view.byteLength;) {
    const chunk = view.getUint32(offset + 4);
    if (chunk === 0x6163544c) return false; // acTL
    if (chunk === 0x49444154) return true; // IDAT
    offset += view.getUint32(offset) + 12;
  }
  return false;
}

function draw(bitmap, edge) {
  const ratio = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
  canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function encode(canvas, type, quality) {
  return new Promise(resolve => canvas.toBlob(blob => resolve(blob?.type === type && blob.size ? blob : null), type, quality));
}

// Flat runs and transparency are common in screenshots, illustrations, and text.
export function looksLikeGraphic(pixels) {
  let same = 0;
  for (let i = 4; i < pixels.length; i += 4) {
    if (pixels[i + 3] !== 255) return true;
    if (pixels[i] === pixels[i - 4] && pixels[i + 1] === pixels[i - 3] && pixels[i + 2] === pixels[i - 2]) same++;
  }
  return same > pixels.length / 4 * 0.45;
}

function graphic(canvas) {
  const w = Math.min(canvas.width, 1024), h = Math.min(canvas.height, 96);
  const ctx = canvas.getContext('2d');
  return looksLikeGraphic(ctx.getImageData(Math.floor((canvas.width - w) / 2), Math.floor((canvas.height - h) / 2), w, h).data);
}

// Quality 1 does not guarantee lossless WebP in every browser. Check decoded pixels in strips.
async function samePixels(canvas, blob) {
  const bitmap = await createImageBitmap(blob);
  const strip = document.createElement('canvas');
  try {
    const { width, height } = canvas;
    if (bitmap.width !== width || bitmap.height !== height) return false;
    strip.width = width;
    strip.height = 64;
    const source = canvas.getContext('2d');
    const copy = strip.getContext('2d', { willReadFrequently: true });
    for (let y = 0; y < height; y += strip.height) {
      const h = Math.min(strip.height, height - y);
      copy.clearRect(0, 0, width, h);
      copy.drawImage(bitmap, 0, y, width, h, 0, 0, width, h);
      const a = new Uint32Array(source.getImageData(0, y, width, h).data.buffer);
      const b = new Uint32Array(copy.getImageData(0, 0, width, h).data.buffer);
      if (a.some((pixel, i) => pixel !== b[i])) return false;
    }
    return true;
  } finally {
    bitmap.close();
    strip.width = 0;
  }
}

async function compactPhoto(bitmap, original, canvas) {
  // Stop at the highest quality that fits the budget. Never retry a lossy output as the input.
  let best = original;
  const budget = 180 * 1024;
  for (const quality of [0.84, 0.73, 0.66]) {
    const blob = await encode(canvas, 'image/webp', quality);
    if (!blob) break;
    if (blob.size < best.size) best = blob;
    if (best.size <= budget) break;
  }
  if (best.size > budget && Math.max(canvas.width, canvas.height) > 1280) {
    const smaller = draw(bitmap, 1280);
    const blob = await encode(smaller, 'image/webp', 0.72);
    smaller.width = 0;
    if (blob && blob.size < best.size) best = blob;
  }
  // Avoid a generation of quality loss for a negligible saving.
  return best.size <= original.size * 0.90 ? best : original;
}

export async function optimizeImage(file, mode = 'compact') {
  if (mode === 'original' || !/\.(?:jpe?g|png|webp)$/i.test(file.name)
    || file.size > 32 * 1024 * 1024 || typeof createImageBitmap !== 'function') return file;
  let bitmap, canvas;
  try {
    if (!stillImage(file.name, await file.slice(0, 256 * 1024).arrayBuffer())) return file;
    bitmap = await createImageBitmap(file);
    const edge = Math.max(bitmap.width, bitmap.height);
    const pixels = bitmap.width * bitmap.height;
    const canCompare = pixels <= 8_500_000 && edge <= 8192;
    if (mode === 'lossless' && !canCompare) return file;
    canvas = draw(bitmap, canCompare ? edge : 1600);
    let best = file;
    if (mode === 'lossless' || graphic(canvas)) {
      // Preserve the resolution of graphics whenever we can do an exact comparison.
      for (const type of ['image/webp', 'image/png']) {
        const blob = await encode(canvas, type, 1);
        if (blob && blob.size < best.size && await samePixels(canvas, blob)) best = blob;
      }
    } else {
      if (edge > 1600 && canCompare) {
        canvas.width = 0;
        canvas = draw(bitmap, 1600);
      }
      best = await compactPhoto(bitmap, file, canvas);
    }
    if (best === file) return file;
    const extension = best.type === 'image/png' ? '.png' : '.webp';
    return new File([best], file.name.replace(/\.[^.]+$/, extension), { type: best.type, lastModified: file.lastModified });
  } catch {
    return file;
  } finally {
    bitmap?.close();
    if (canvas) canvas.width = 0;
  }
}

export async function transferBody(file) {
  if (file.size >= 1024 && /\.(?:pdf|zip|gif)$/i.test(file.name) && typeof CompressionStream === 'function') {
    try {
      const stream = file.stream().pipeThrough(new CompressionStream('gzip'));
      const packed = await new Response(stream).blob();
      if (packed.size > 0 && packed.size <= file.size * 0.95) return packed;
    } catch { /* The original file is always a supported upload format. */ }
  }
  return file;
}
