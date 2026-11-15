// Authored test geometry, CC0. Deliberately 2:1 to reveal image-fit regressions.
import { writeFileSync } from "node:fs";
import { PNG } from "pngjs";

const colors = [
  [244, 180, 98],
  [90, 157, 144],
  [220, 235, 230],
  [52, 81, 92],
];
for (const revision of [1, 2]) {
  const png = new PNG({ width: 600, height: 300 });
  for (let y = 0; y < 300; y++)
    for (let x = 0; x < 600; x++) {
      const color =
        colors[(Math.floor(x / 150) + revision - 1) % colors.length];
      const offset = (y * 600 + x) * 4;
      const dark = y > 220 || (x > 270 && x < 330 && y > 100 && y < 200);
      png.data[offset] = dark ? 23 : color[0];
      png.data[offset + 1] = dark ? 43 : color[1];
      png.data[offset + 2] = dark ? 50 : color[2];
      png.data[offset + 3] = 255;
    }
  writeFileSync(
    new URL(`./assets/pattern-${revision}.png`, import.meta.url),
    PNG.sync.write(png),
  );
}
