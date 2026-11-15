import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  compileStaticEditor,
  parseRenderInput,
  RUNTIME_VERSION,
  staticEditorFontFiles,
  staticEditorRegisteredFace,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { staticEditorFixture } from "./fixtures/static-editor";

describe("static editor registered faces and explicitly empty pictures", () => {
  it.each(staticEditorFontFiles)(
    "%s %i uses the same approved bytes in the editor and registered font store",
    async (family, weight, file, digest) => {
      const editor = await readFile(
        new URL(
          `../../apps/studio/public/fonts/${file}.woff2`,
          import.meta.url,
        ),
      );
      const registered = await readFile(
        new URL(
          family === "suit"
            ? `./fixtures/assets/${file}.woff2`
            : `../../infra/v2-dev/fonts/${file}.woff2`,
          import.meta.url,
        ),
      );
      expect(createHash("sha256").update(editor).digest("hex")).toBe(digest);
      // Compare every byte using the native Buffer operation, avoiding a per-index assertion walk.
      expect(registered.equals(editor)).toBe(true);
      expect(
        staticEditorRegisteredFace({ sha256: digest, weight, style: "normal" }),
      ).toEqual({ family, weight });
    },
  );

  it("does not treat matching labels, wrong weights, italics or unknown bytes as an editor face", () => {
    const digest = staticEditorFontFiles[0][3];
    expect(
      staticEditorRegisteredFace({
        sha256: digest,
        weight: 700,
        style: "normal",
      }),
    ).toBeUndefined();
    expect(
      staticEditorRegisteredFace({
        sha256: digest,
        weight: 400,
        style: "italic",
      }),
    ).toBeUndefined();
    expect(
      staticEditorRegisteredFace({
        sha256: "0".repeat(64),
        weight: 400,
        style: "normal",
      }),
    ).toBeUndefined();
  });

  it("persists explicit empty semantics without changing the picture crop or normal photo source", () => {
    const { draft, source } = staticEditorFixture();
    const picture = source.document.elements.find((n) => n.type === "image");
    if (!picture) throw Error("photo fixture");
    const before = structuredClone(picture);
    const empty = { id: "empty-image", revision: 1, url: "/empty.png" };
    source.emptyImage = { id: empty.id, revision: 1 };
    const catalog = { ...draft.scene, assets: [...draft.scene.assets, empty] };
    const normal = compileStaticEditor(source, catalog).elements.find(
      (n) => n.id === picture.id,
    );
    expect(normal).toMatchObject({
      appearance: { emptyImage: source.emptyImage },
      source: { asset: { id: draft.scene.assets[0]?.id } },
    });
    picture.source = "";
    const document = compileStaticEditor(source, catalog);
    const compiled = document.elements.find((n) => n.id === picture.id);
    expect(compiled).toMatchObject({
      appearance: { emptyImage: source.emptyImage },
      source: { asset: source.emptyImage },
      crop: before.imageCrop,
    });
    const input = {
      document,
      data: { revision: 1, values: {} },
      output: { width: 3840, height: 2160, imageQuality: "strict" },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    };
    expect(parseRenderInput(input).document).toEqual(document);
    const invalid = structuredClone(input);
    invalid.document.assets = invalid.document.assets.filter(
      (a) => a.id !== empty.id,
    );
    expect(() => parseRenderInput(invalid)).toThrow();
    const wrongKind = structuredClone(input);
    const rect = wrongKind.document.elements.find((n) => n.type === "rect");
    if (rect?.type !== "rect") throw Error("rect fixture");
    rect.appearance = { emptyImage: source.emptyImage };
    expect(() => parseRenderInput(wrongKind)).toThrow(/빈 사진/);
  });
});
