// Independently authored second photo-pattern family, CC0; no source image edits.
import { writeFileSync } from "node:fs";
import { PNG } from "pngjs";

for (const [name, width, height] of [
  ["hd", 1920, 1080],
  ["uhd", 3840, 2160],
]) {
  const png = new PNG({ width, height });
  const colors = [
    [40, 180, 220],
    [220, 60, 160],
    [220, 160, 40],
    [80, 60, 220],
  ];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = colors[(x < width / 2 ? 0 : 1) + (y < height / 2 ? 0 : 2)];
      png.data.set([...color, 255], (y * width + x) * 4);
    }
  }
  writeFileSync(
    new URL(`./assets/alternate-${name}.png`, import.meta.url),
    PNG.sync.write(png),
  );
}
