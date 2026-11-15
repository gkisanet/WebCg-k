// Authored quadrant pattern, CC0. Same composition at native HD and UHD.
import { writeFileSync } from "node:fs";
import { PNG } from "pngjs";

for (const [name, width, height] of [
  ["hd", 1920, 1080],
  ["uhd", 3840, 2160],
]) {
  const png = new PNG({ width, height });
  const colors = [
    [240, 40, 20],
    [20, 200, 60],
    [30, 70, 240],
    [240, 200, 30],
  ];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const color = colors[(x < width / 2 ? 0 : 1) + (y < height / 2 ? 0 : 2)];
      png.data.set([...color, 255], (y * width + x) * 4);
    }
  writeFileSync(
    new URL(`./assets/media-${name}.png`, import.meta.url),
    PNG.sync.write(png),
  );
}
