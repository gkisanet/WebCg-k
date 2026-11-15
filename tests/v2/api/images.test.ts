import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { expect, it } from "vitest";
import { LocalAssetFiles, sha256 } from "../../../apps/api/src/asset-files";
import {
  MAX_IMAGE_PIXELS,
  normalizeImage,
} from "../../../apps/api/src/image-upload";
import { RegisteredFonts } from "../../../apps/api/src/registered-fonts";
import { MAX_IMAGE_PIXELS as RUNTIME_MAX_PIXELS } from "../../../packages/scene/src/images";
import { approvedFonts, imageFixture } from "./asset-fixtures";

it("normalizes fully decoded PNG to deterministic bytes without reducing native pixels", async () => {
  const bytes = await imageFixture();
  const first = await normalizeImage(bytes, "image/png");
  const second = await normalizeImage(bytes, "image/png");
  expect(first).toMatchObject({
    width: 1920,
    height: 1080,
    mimeType: "image/png",
  });
  expect(first.bytes).toEqual(second.bytes);
  expect(MAX_IMAGE_PIXELS).toBe(RUNTIME_MAX_PIXELS);
});

it("rejects active/external content, mismatched MIME and truncated images", async () => {
  await expect(
    normalizeImage(
      Buffer.from('<svg><image href="file:///etc/passwd"/></svg>'),
      "image/png",
    ),
  ).rejects.toMatchObject({ code: "unsupported_asset" });
  await expect(
    normalizeImage(await imageFixture(), "image/jpeg"),
  ).rejects.toMatchObject({ code: "unsupported_asset" });
  await expect(
    normalizeImage((await imageFixture()).subarray(0, 80), "image/png"),
  ).rejects.toMatchObject({ code: "invalid_asset" });
});

it("rejects APNG instead of silently accepting its first frame", async () => {
  const bytes = await imageFixture();
  const chunk = Buffer.alloc(20);
  chunk.writeUInt32BE(8, 0);
  chunk.write("acTL", 4);
  const animated = Buffer.concat([
    bytes.subarray(0, 33),
    chunk,
    bytes.subarray(33),
  ]);
  await expect(normalizeImage(animated, "image/png")).rejects.toMatchObject({
    code: "unsupported_asset",
  });
});

it("decodes JPEG/WebP, normalizes EXIF orientation and strips source metadata", async () => {
  const source = sharp({
    create: { width: 30, height: 20, channels: 4, background: "#aaccff80" },
  });
  const jpeg = await source
    .clone()
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const normalized = await normalizeImage(jpeg, "image/jpeg");
  expect(normalized).toMatchObject({ width: 20, height: 30 });
  expect((await sharp(normalized.bytes).metadata()).exif).toBeUndefined();
  const webp = await source.clone().webp({ lossless: true }).toBuffer();
  const transparent = await normalizeImage(webp, "image/webp");
  expect((await sharp(transparent.bytes).metadata()).hasAlpha).toBe(true);
});

it("keeps original dimensions while bounding the full-image output derivative", async () => {
  const oversized = await sharp({
    create: { width: 4097, height: 4097, channels: 3, background: "white" },
  })
    .png()
    .toBuffer();
  const result = await normalizeImage(oversized, "image/png");
  expect(result).toMatchObject({
    originalWidth: 4097,
    originalHeight: 4097,
    width: 4096,
    height: 4096,
  });
  expect(result.width * result.height).toBeLessThanOrEqual(RUNTIME_MAX_PIXELS);
});

it("rejects originals above the 40MP upload boundary", async () => {
  const oversized = await sharp({
    create: { width: 8001, height: 5000, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  await expect(normalizeImage(oversized, "image/jpeg")).rejects.toMatchObject({
    code: "invalid_asset",
  });
});

it("prepares a UHD crop from native 40MP pixels rather than an enlarged full-image derivative", async () => {
  const original = await sharp({
    create: { width: 8000, height: 5000, channels: 3, background: "#abcdee" },
  })
    .png()
    .toBuffer();
  const full = await normalizeImage(original, "image/png");
  const cropped = await normalizeImage(original, "image/png", {
    sourceRegion: { x: 0.25, y: 0.2, width: 0.5, height: 0.45 },
    pixels: { width: 3840, height: 2160 },
  });
  expect(full.width * full.height).toBeLessThanOrEqual(RUNTIME_MAX_PIXELS);
  expect(full.width * 0.5).toBeLessThan(3840);
  expect(cropped).toMatchObject({
    width: 3840,
    height: 2160,
    originalWidth: 8000,
    originalHeight: 5000,
    sourceRegion: { x: 0.25, y: 0.2, width: 0.5, height: 0.45 },
  });
});

it("reports the actual pixel region and never fabricates enlarged source pixels", async () => {
  const original = await sharp({
    create: { width: 101, height: 79, channels: 3, background: "white" },
  })
    .jpeg()
    .toBuffer();
  const cropped = await normalizeImage(original, "image/jpeg", {
    sourceRegion: { x: 0.21, y: 0.2, width: 0.4, height: 0.5 },
    pixels: { width: 1920, height: 1080 },
  });
  expect(cropped.width).toBe(41);
  expect(cropped.height).toBe(41);
  expect(cropped.sourceRegion).toEqual({
    x: 21 / 101,
    y: 15 / 79,
    width: 41 / 101,
    height: 41 / 79,
  });
});

it("uses oriented original coordinates for native crop pixels", async () => {
  const blue = await sharp({
    create: { width: 15, height: 20, channels: 3, background: "blue" },
  })
    .png()
    .toBuffer();
  const original = await sharp({
    create: { width: 30, height: 20, channels: 3, background: "red" },
  })
    .composite([{ input: blue, left: 15, top: 0 }])
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();
  const cropped = await normalizeImage(original, "image/jpeg", {
    sourceRegion: { x: 0, y: 0.5, width: 1, height: 0.5 },
    pixels: { width: 20, height: 15 },
  });
  expect(cropped).toMatchObject({
    originalWidth: 20,
    originalHeight: 30,
    width: 20,
    height: 15,
    sourceRegion: { x: 0, y: 0.5, width: 1, height: 0.5 },
  });
  const pixel = await sharp(cropped.bytes)
    .extract({ left: 10, top: 7, width: 1, height: 1 })
    .raw()
    .toBuffer();
  expect(pixel[0]).toBeLessThan(30);
  expect(pixel[2]).toBeGreaterThan(200);
});

it("rejects an actual animated WebP rather than importing just the first frame", async () => {
  const animation = await sharp(Buffer.from([255, 0, 0, 255, 0, 0, 255, 255]), {
    raw: { width: 1, height: 2, channels: 4, pageHeight: 1 },
  })
    .webp({ loop: 0, delay: [100, 100] })
    .toBuffer();
  expect((await sharp(animation).metadata()).pages).toBe(2);
  await expect(normalizeImage(animation, "image/webp")).rejects.toMatchObject({
    code: "unsupported_asset",
  });
});

it("writes immutable bytes atomically and detects corruption without overwriting it", async () => {
  const root = await mkdtemp(join(tmpdir(), "webcg-v2-assets-unit-"));
  try {
    const files = new LocalAssetFiles(root);
    const bytes = Buffer.from("immutable test bytes");
    const [first, second] = await Promise.all([
      files.put(bytes),
      files.put(bytes),
    ]);
    expect(first).toBe(second);
    expect(await readdir(root)).toEqual([first]);
    expect(await new LocalAssetFiles(root).read(first, bytes.length)).toEqual(
      bytes,
    );
    await expect(files.read("../../elsewhere", 1)).rejects.toMatchObject({
      code: "invalid_request",
    });
    await writeFile(join(root, first), "damaged");
    await expect(files.put(bytes)).rejects.toMatchObject({
      code: "asset_unavailable",
    });
    expect(await readFile(join(root, first), "utf8")).toBe("damaged");
    expect(
      (await readdir(root)).filter((name) => name.startsWith(".upload")),
    ).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("registered fonts are an exact approved local-byte allowlist, not arbitrary paths", async () => {
  const regular = await approvedFonts.read("suit-regular-v1");
  const bold = await approvedFonts.read("suit-bold-v1");
  expect(regular.metadata.weight).toBe(400);
  expect(bold.metadata.weight).toBe(700);
  expect(sha256(regular.bytes)).not.toBe(sha256(bold.bytes));
  expect(JSON.stringify(approvedFonts.list())).not.toContain("/home/");
  await expect(
    approvedFonts.read("../../arbitrary.woff2"),
  ).rejects.toMatchObject({ code: "not_found" });
  expect(
    () =>
      new RegisteredFonts([
        { ...regular.metadata, file: "/explicit/font.woff2", license: "" },
      ]),
  ).toThrow();
  const changed = new RegisteredFonts([
    {
      ...regular.metadata,
      file: new URL("../fixtures/assets/SUIT-Regular.woff2", import.meta.url)
        .pathname,
      sha256: "0".repeat(64),
    },
  ]);
  await expect(changed.read("suit-regular-v1")).rejects.toMatchObject({
    code: "asset_unavailable",
  });
});
