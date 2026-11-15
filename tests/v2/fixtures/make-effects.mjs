// Authored alpha-only mask fixture, CC0. RGB differs while alpha stays identical.
import { writeFileSync } from "node:fs";
import { PNG } from "pngjs";

const png = new PNG({ width: 600, height: 480 });
for (let y = 0; y < png.height; y++)
  for (let x = 0; x < png.width; x++) {
    const value = x < 300 ? 0 : 255;
    png.data.set([value, value, value, 128], (y * png.width + x) * 4);
  }
writeFileSync(
  new URL("./assets/alpha-mask.png", import.meta.url),
  PNG.sync.write(png),
);
