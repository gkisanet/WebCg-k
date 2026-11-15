import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { normalizeImage } from "../../apps/api/src/image-upload";
import {
  importSvg,
  normalizeSvg,
  SVG_LIMITS,
} from "../../packages/contracts/src/svg";

const basic =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><rect width="120" height="80" fill="#1469ac"/></svg>';

describe("static SVG file import", () => {
  it("retains old canonical AI sources and accepts ordinary XML/whitespace without requiring canonical upload bytes", async () => {
    const canonical = normalizeSvg(basic);
    expect(importSvg(canonical.svg)).toEqual(canonical);
    const raw = Buffer.from(
      `\uFEFF<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!-- logo -->\n${basic}\n`,
    );
    const result = await normalizeImage(raw, "image/svg+xml");
    expect(result.vector?.width).toBe(120);
    expect(result.vector?.svg).not.toBe(raw.toString());
    expect(result.mimeType).toBe("image/png");
    expect(await sharp(result.bytes).metadata()).toMatchObject({
      width: 240,
      height: 160,
    });
    expect(raw.toString()).toContain("<!-- logo -->");
  });

  it.each([
    '<svg xmlns="http://www.w3.org/2000/svg" width="120px" height="80px" viewBox="-10 -20 60 40"><title>A &amp; B</title><desc>Example</desc><rect x="-10" y="-20" width="60" height="40" style="fill:rgb(20,105,172);stroke-width:0"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="-10.5 -20.25 60.5 40.25"><rect x="-10.5" y="-20.25" width="60.5" height="40.25" fill="#1469ac"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><rect width="100%" height="100%" fill="white"/><svg x="10" y="10" width="40" height="40" viewBox="0 0 10 10"><rect x="-5" y="-5" width="20" height="20" fill="red"/></svg></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><svg viewBox="0 0 12 8"><rect width="100%" height="100%" fill="#1469ac"/></svg></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 60 80" preserveAspectRatio="none"><rect width="50%" height="100%" fill="blue"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80" color="red" fill="currentColor"><rect width="60" height="80"/><g color="blue"><rect x="60" width="60" height="80"/></g></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 60 40"><defs><linearGradient id="paint" gradientUnits="userSpaceOnUse" x1="0%" x2="100%" y1="0%" y2="0%"><stop offset="0" stop-color="#000000"/><stop offset="1" stop-color="#ffffff"/></linearGradient></defs><rect width="60" height="40" fill="url(#paint)"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 60 40" clip-path="url(#crop)"><defs><clipPath id="crop"><rect x="10" y="5" width="20" height="20"/></clipPath></defs><rect width="60" height="40" fill="#1469ac"/></svg>',
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 60 40" style="fill:none;stroke:blue;stroke-width:1px"><rect x="5" y="5" width="40" height="30"/></svg>',
  ])("preserves rendered geometry, paint and clipping: %s", async (raw) => {
    const normalized = importSvg(raw);
    expect(normalizeSvg(normalized.svg)).toEqual(normalized);
    const render = (source: string) =>
      sharp(Buffer.from(source))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    const [before, after] = await Promise.all([
      render(raw),
      render(normalized.svg),
    ]);
    expect(after.info).toEqual(before.info);
    const difference =
      after.data.reduce(
        (sum, value, index) =>
          sum + Math.abs(value - (before.data[index] ?? 0)),
        0,
      ) / after.data.length;
    expect(difference).toBeLessThan(0.5);
  });

  it.each([
    '<svg viewBox="0 0 10 10"><script>alert(1)</script></svg>',
    '<svg viewBox="0 0 10 10" onload="alert(1)"></svg>',
    '<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///etc/passwd">]><svg viewBox="0 0 10 10"></svg>',
    '<svg viewBox="0 0 10 10"><image href="https://example.com/image.png"/></svg>',
    '<svg viewBox="0 0 10 10"><use href="#x"/></svg>',
    '<svg viewBox="0 0 10 10"><rect width="10" height="10" style="fill:url(https://example.com/image.svg)"/></svg>',
    '<svg viewBox="0 0 10 10"><foreignObject width="10" height="10"></foreignObject></svg>',
    '<svg viewBox="0 0 10 10"><style>.a{fill:red}</style></svg>',
    '<svg viewBox="0 0 10 10"><text x="0" y="5">News</text></svg>',
    '<svg viewBox="0 0 10 10"><rect width="10" height="10" style="fill:rgba(255,0,0)"/></svg>',
    '<svg viewBox="0 0 10 10"><rect width="10" height="10" style="transform:rotate(45)"/></svg>',
  ])(
    "rejects executable, externally dependent or unsupported content: %s",
    (raw) => {
      expect(() => importSvg(raw)).toThrow(/SVG/);
    },
  );

  it("normalizes a nested viewport clip to Chromium's source-space geometry for portable PNG output", async () => {
    // librsvg interprets this raw nested-SVG clip differently. The browser
    // regression compares the original, normalized SVG and prepared PNG.
    const raw =
      '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80"><defs><clipPath id="crop"><rect x="5" y="5" width="10" height="10"/></clipPath></defs><svg x="10" y="10" width="40" height="40" viewBox="0 0 10 10" clip-path="url(#crop)"><rect width="10" height="10" fill="red"/></svg></svg>';
    const { data } = await sharp(Buffer.from(importSvg(raw).svg))
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let opaque = 0;
    for (let y = 0; y < 80; y++)
      for (let x = 0; x < 120; x++)
        if (data[(y * 120 + x) * 4 + 3]) {
          opaque++;
          expect(x).toBeGreaterThanOrEqual(30);
          expect(x).toBeLessThan(50);
          expect(y).toBeGreaterThanOrEqual(30);
          expect(y).toBeLessThan(50);
        }
    expect(opaque).toBe(400);
  });

  it("keeps byte/node/depth bounds and reports conversion instructions", () => {
    expect(() => importSvg(" ".repeat(SVG_LIMITS.bytes + 1))).toThrow(/256KiB/);
    expect(() =>
      importSvg(
        `<svg viewBox="0 0 10 10">${"<g>".repeat(33)}${"</g>".repeat(33)}</svg>`,
      ),
    ).toThrow(/중첩/);
    expect(() =>
      importSvg('<svg viewBox="0 0 10 10"><text>News</text></svg>'),
    ).toThrow(/윤곽선/);
  });
});
