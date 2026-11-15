import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  compileStaticEditor,
  editorFontWeight,
  editorTextFontSchema,
  staticEditorAssetFace,
  staticEditorFaceWeights,
  staticEditorFontFamilySchema,
  staticEditorRegisteredFace,
  staticEditorSourceSchema,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import {
  fontUploadMetadataSchema,
  inspectFont,
} from "../../apps/api/src/font-upload";
import { staticEditorFontIssues } from "../../apps/api/src/static-editor-assets";
import { staticEditorFixture } from "./fixtures/static-editor";

const bytes = () =>
  readFile(
    new URL(
      "../../apps/studio/public/fonts/SUIT-Regular.woff2",
      import.meta.url,
    ),
  );
it("reads actual family, normal style and file weights from separate real WOFF2 faces", async () => {
  expect(await inspectFont(await bytes())).toMatchObject({
    mimeType: "font/woff2",
    info: { family: "SUIT", weight: 400, style: "normal", variable: false },
  });
  expect(
    await inspectFont(
      await readFile(
        new URL(
          "../../apps/studio/public/fonts/SUIT-Bold.woff2",
          import.meta.url,
        ),
      ),
    ),
  ).toMatchObject({ info: { family: "SUIT", weight: 700 } });
});
it("accepts a valid custom container without aliasing the bundled face by name", async () => {
  const b = await bytes();
  b.writeUInt16BE(2, 24);
  expect((await inspectFont(b)).info.family).toBe("SUIT");
  const face = staticEditorAssetFace({
    sha256: createHash("sha256").update(b).digest("hex"),
    weight: 400,
    style: "normal",
  });
  expect(face?.family).toMatch(/^asset-font-/);
  expect(
    staticEditorRegisteredFace({
      sha256: createHash("sha256").update(b).digest("hex"),
      weight: 400,
      style: "normal",
    }),
  ).toBeUndefined();
});
it("rejects non-font bytes, truncation, inconsistent declared size and excessive expanded size", async () => {
  await expect(
    inspectFont(Buffer.from("<!doctype html>font")),
  ).rejects.toMatchObject({ status: 415 });
  await expect(inspectFont(Buffer.from("wOF2"))).rejects.toMatchObject({
    status: 422,
  });
  const b = await bytes();
  b.writeUInt32BE(b.length + 1, 8);
  await expect(inspectFont(b)).rejects.toMatchObject({ status: 422 });
  b.writeUInt32BE(b.length, 8);
  b.writeUInt32BE(40 * 1024 * 1024, 16);
  await expect(inspectFont(b)).rejects.toMatchObject({ status: 422 });
});
it("does not accept a plausible WOFF2 header when actual tables cannot be decoded", async () => {
  const b = await bytes();
  b.fill(0, 48);
  await expect(inspectFont(b)).rejects.toMatchObject({ status: 422 });
});
it("requires explicit rights, nonempty license and HTTPS source with a bounded upload scope", () => {
  const base = {
    name: "서체",
    license: "OFL",
    source: "https://example.com/font",
    rightsConfirmed: true,
  };
  expect(fontUploadMetadataSchema.parse(base).scope).toBe("workspace");
  expect(
    fontUploadMetadataSchema.parse({
      ...base,
      rightsConfirmed: "true",
      scope: "private",
    }).rightsConfirmed,
  ).toBe(true);
  for (const patch of [
    { license: " " },
    { rightsConfirmed: false },
    { rightsConfirmed: "false" },
    { source: "javascript:alert(1)" },
    { scope: "public" },
  ])
    expect(() =>
      fontUploadMetadataSchema.parse({ ...base, ...patch }),
    ).toThrow();
});
it("accepts byte-identified italic faces and only the face's actual weight in source/partial formatting", () => {
  const face = staticEditorAssetFace({
    sha256: "a".repeat(64),
    weight: 600,
    style: "italic",
  });
  if (!face) throw Error("fixture face");
  expect(staticEditorFontFamilySchema.parse(face.family)).toBe(face.family);
  expect(staticEditorFaceWeights(face.family)).toEqual([600]);
  expect(
    editorFontWeight({ fontFamily: face.family, fontWeight: 700, bold: true }),
  ).toBe(600);
  expect(editorTextFontSchema.parse(face)).toEqual(face);
  expect(() => editorTextFontSchema.parse({ ...face, weight: 700 })).toThrow();
  expect(() => staticEditorFontFamilySchema.parse("Unverified-SUIT")).toThrow();
});
it("compiles a custom face to its exact asset and rejects rebinding it to different bytes or style", () => {
  const { draft, source } = staticEditorFixture();
  const node = source.document.elements.find((n) => n.type === "text");
  if (!node) throw Error("text fixture");
  const face = staticEditorAssetFace({
    sha256: "b".repeat(64),
    weight: 600,
    style: "italic",
  });
  if (!face) throw Error("face fixture");
  const descriptor = {
    id: "uploaded",
    revision: 1,
    url: "/font",
    weight: 600,
    style: "italic" as const,
  };
  source.document.elements = [
    { ...node, fontFamily: face.family, fontWeight: 600, fieldId: undefined },
  ];
  source.document.fields = [];
  source.fonts = [{ ...face, font: { id: descriptor.id, revision: 1 } }];
  const parsed = staticEditorSourceSchema.parse(source);
  const scene = compileStaticEditor(parsed, {
    ...draft.scene,
    fonts: [descriptor],
  });
  expect(scene.elements[0]).toMatchObject({
    type: "text",
    font: { id: "uploaded", revision: 1 },
  });
  const asset = {
    workspaceId: draft.workspaceId,
    id: "uploaded",
    revision: 1 as const,
    name: "custom",
    sha256: "b".repeat(64),
    byteLength: 100,
    kind: "font" as const,
    mimeType: "font/woff2" as const,
    license: "OFL",
    source: "",
    descriptor,
  };
  expect(staticEditorFontIssues(parsed, [asset])).toEqual([]);
  expect(
    staticEditorFontIssues(parsed, [{ ...asset, sha256: "c".repeat(64) }]),
  ).toHaveLength(1);
  expect(() =>
    compileStaticEditor(parsed, {
      ...draft.scene,
      fonts: [{ ...descriptor, style: "normal" }],
    }),
  ).toThrow();
});
