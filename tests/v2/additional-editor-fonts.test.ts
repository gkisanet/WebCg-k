import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import {
  additionalEditorFontFamilies,
  assetResolveRequestSchema,
  editorFontWeight,
  staticEditorFontFamilySchema,
  staticEditorRegisteredFace,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { inspectFont } from "../../apps/api/src/font-upload";
import { RegisteredFonts } from "../../apps/api/src/registered-fonts";

describe("reviewed Noonnu font bundles", () => {
  it("resolves the expanded native font set while retaining a finite per-request limit", () => {
    const fonts = Array.from({ length: 64 }, (_, i) => ({
      id: `font-${i}`,
      revision: 1,
    }));
    expect(
      assetResolveRequestSchema.parse({ images: [], fonts }).fonts,
    ).toHaveLength(64);
    expect(() =>
      assetResolveRequestSchema.parse({
        images: [],
        fonts: [...fonts, { id: "font-65", revision: 1 }],
      }),
    ).toThrow();
  });
  it("adds 20 distinct families without replacing the existing five", () => {
    expect(additionalEditorFontFamilies).toHaveLength(20);
    const ids = additionalEditorFontFamilies.map((font) => font.id);
    expect(new Set(ids).size).toBe(20);
    for (const font of additionalEditorFontFamilies) {
      expect(["suit", "pretendard", "gowun", "black", "dohyeon"]).not.toContain(
        font.id,
      );
      expect(staticEditorFontFamilySchema.parse(font.id)).toBe(font.id);
      expect(font.noonnu).toMatch(/^https:\/\/noonnu\.cc\/font_page\/\d+$/);
      expect(font.faces.map((face) => face.weight)).toContain(
        editorFontWeight({ fontFamily: font.id, bold: true }),
      );
    }
  });
  for (const family of additionalEditorFontFamilies) {
    it(`${family.name}: bundles the original copyright and OFL text in both distributions`, async () => {
      const license = await readFile(
        new URL(
          `../../infra/v2-dev/fonts/${family.file}-LICENSE.txt`,
          import.meta.url,
        ),
      );
      expect(
        license.equals(
          await readFile(
            new URL(
              `../../apps/studio/public/fonts/${family.file}-LICENSE.txt`,
              import.meta.url,
            ),
          ),
        ),
      ).toBe(true);
      expect(license.toString()).toMatch(/SIL OPEN FONT LICENSE/i);
      expect(license.toString()).toMatch(/Version 1\.1/i);
      expect(license.toString()).toMatch(/Copyright/i);
      expect(license.toString()).toMatch(/redistribut/i);
    });
    for (const face of family.faces)
      it(`${face.file}: is accepted by the real upload inspector and approved-byte catalog`, async () => {
        const file = new URL(
          `../../infra/v2-dev/fonts/${face.file}.woff2`,
          import.meta.url,
        );
        const bytes = await readFile(file);
        const inspected = await inspectFont(bytes);
        expect(inspected.mimeType).toBe("font/woff2");
        expect(inspected.info.weight).toBe(face.weight);
        expect(inspected.info.style).toBe("normal");
        const catalog = new RegisteredFonts([
          {
            key: `${family.id}-${face.weight}`,
            name: family.name,
            weight: face.weight,
            style: "normal",
            license: "SIL Open Font License 1.1",
            source: family.source,
            file: fileURLToPath(file),
            sha256: face.sha256,
          },
        ]);
        expect(catalog.list()[0]?.editorFace).toEqual({
          family: family.id,
          weight: face.weight,
        });
        expect(
          (await catalog.read(`${family.id}-${face.weight}`)).bytes.equals(
            bytes,
          ),
        ).toBe(true);
        expect(
          staticEditorRegisteredFace({
            ...inspected.info,
            sha256: face.sha256,
          }),
        ).toEqual({ family: family.id, weight: face.weight });
      });
  }
});
