const { test } = require("node:test");
const assert = require("node:assert/strict");
const { gunzipSync } = require("node:zlib");
const { randomBytes } = require("node:crypto");

const compression = import("../public/attachment-compression.mjs");

test("the browser only attempts to encode recognized static images", async () => {
  const { stillImage, optimizeImage } = await compression;
  const data = hex => Uint8Array.from(Buffer.from(hex, "hex")).buffer;
  const png = "89504e470d0a1a0a00000000";
  const webp = "52494646000000005745425056503858" + "0a000000";
  assert.ok(stillImage("image.png", data(png + "49444154")));
  assert.ok(!stillImage("animated.png", data(png + "6163544c")));
  assert.ok(!stillImage("missing-IDAT.png", data(png)));
  assert.ok(stillImage("test.webp", data(webp + "10")));
  assert.ok(!stillImage("animated.webp", data(webp + "12")));
  assert.ok(stillImage("test.JPEG", data("ffd8ffe0")));
  for (const name of ["video.gif", "doc.pdf", "fake.jpg", "empty.png", "test.webp"]) {
    assert.equal(stillImage(name, new ArrayBuffer(0)), false);
    const file = new File(["original"], name);
    assert.equal(await optimizeImage(file, "original"), file);
  }
});

test("flat colors and transparent graphics use the high fidelity path", async () => {
  const { looksLikeGraphic } = await compression;
  const values = new Uint8ClampedArray(1024).fill(255);
  assert.ok(looksLikeGraphic(values));
  for (let i = 0; i < values.length; i += 4) values[i] = i / 4;
  assert.equal(looksLikeGraphic(values), false);
  values[7] = 0;
  assert.ok(looksLikeGraphic(values));
});

test("wire compression round-trips original files and skips tiny or incompressible data", async () => {
  const { transferBody } = await compression;
  for (const name of ["animation.gif", "pdf.ZIP", "notes.PDF"]) {
    const bytes = Buffer.from("payload".repeat(10_000));
    const file = new File([bytes], name);
    const result = await transferBody(file);
    assert.ok(result.size < bytes.length * 0.95);
    assert.deepEqual(gunzipSync(new Uint8Array(await result.arrayBuffer())), bytes);
  }
  for (const file of [new File([randomBytes(8192)], "done.zip"), new File(["x"], "tiny.gif"),
    new File([Buffer.alloc(4096)], "photo.jpg")]) assert.equal(await transferBody(file), file);
});
