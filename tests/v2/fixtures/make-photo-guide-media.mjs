// Independently authored native-size quadrant fixtures, CC0. No source edits.
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { PNG } from "pngjs";

const manifest = [];
for (const [family, colors] of [
  [
    "photo",
    [
      [240, 40, 20],
      [20, 200, 60],
      [30, 70, 240],
      [240, 200, 30],
    ],
  ],
  [
    "alternate-photo",
    [
      [40, 180, 220],
      [220, 60, 160],
      [220, 160, 40],
      [80, 60, 220],
    ],
  ],
]) {
  for (const width of [640, 1280]) {
    const height = (width * 9) / 16;
    const png = new PNG({ width, height });
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        png.data.set(
          [...colors[(x < width / 2 ? 0 : 1) + (y < height / 2 ? 0 : 2)], 255],
          (y * width + x) * 4,
        );
    const file = `guide-${family}-${width}.png`;
    const bytes = PNG.sync.write(png);
    writeFileSync(new URL(`./assets/${file}`, import.meta.url), bytes);
    manifest.push({
      family,
      width,
      height,
      file,
      bytes: bytes.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
}
writeFileSync(
  new URL("./photo-guide-assets.json", import.meta.url),
  `${JSON.stringify(manifest, null, 2)}\n`,
);
