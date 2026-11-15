import { parentPort, workerData } from "node:worker_threads";
import { create } from "fontkit";

try {
  const font = create(new Uint8Array(workerData));
  if (!font.familyName || !font.numGlyphs || font.numGlyphs > 65535)
    throw new Error("Invalid single font");
  const os2 = font["OS/2"];
  const weight = os2?.usWeightClass ?? 400;
  if (!Number.isInteger(weight) || weight < 100 || weight > 900)
    throw new Error("Invalid font weight");
  // Read the name/cmap/metrics and a real outline, rather than accepting a magic header.
  if (!font.characterSet.length || !font.unitsPerEm || font.unitsPerEm > 16384)
    throw new Error("Invalid font metrics");
  void font.getGlyph(0).bbox;
  const clean = (value) =>
    [...String(value ?? "")]
      .filter((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127)
      .join("")
      .slice(0, 160);
  parentPort.postMessage({
    family: clean(font.familyName),
    subfamily: clean(font.subfamilyName),
    postscript: clean(font.postscriptName),
    weight,
    style:
      os2?.fsSelection?.italic || os2?.fsSelection?.oblique || font.italicAngle
        ? "italic"
        : "normal",
    variable: Object.keys(font.variationAxes ?? {}).length > 0,
  });
} catch {
  parentPort.postMessage({ error: "invalid_font" });
}
