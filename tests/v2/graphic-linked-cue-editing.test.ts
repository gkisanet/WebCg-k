import { applyEditorOverrides, compileStaticEditor } from "@webcg/contracts";
import { expect, it } from "vitest";
import { projectStaticEditorDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-save";
import { withLinkedCueEditing } from "../../apps/studio/src/features/graphic-editor/graphic-cue-editing";
import { createGraphicDocument } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import { autoBoxFixture } from "./fixtures/auto-box";
import { staticEditorFixture } from "./fixtures/static-editor";

it("allows supported text/image properties only for a matching input connection", () => {
  const doc = createGraphicDocument(),
    before = structuredClone(doc);
  const next = withLinkedCueEditing(doc);
  expect(doc).toEqual(before);
  expect(next.elements.find((n) => n.id === "name")?.exposed).toEqual(
    expect.arrayContaining(["x", "width", "fontFamily", "fontSize", "fill"]),
  );
  expect(next.elements.find((n) => n.id === "photo")?.exposed).toEqual(
    expect.arrayContaining(["x", "width", "imageCrop", "imageAdjust", "fit"]),
  );
  for (const node of next.elements.filter((n) => !n.fieldId))
    expect(node.exposed).toEqual([]);
  const photo = next.elements.find((n) => n.id === "photo");
  expect(photo?.exposed).not.toContain("fontSize");
  expect(photo?.exposed).not.toContain("stroke");
  if (!photo) throw Error("photo");
  photo.fieldId = "headline"; // Wrong type must not grant anything.
  expect(
    withLinkedCueEditing(next).elements.find((n) => n.id === photo.id)?.exposed,
  ).toEqual([]);
  photo.fieldId = "missing";
  expect(
    withLinkedCueEditing(next).elements.find((n) => n.id === photo.id)?.exposed,
  ).toEqual([]);
  expect(withLinkedCueEditing(withLinkedCueEditing(doc))).toEqual(
    withLinkedCueEditing(doc),
  );
});

it("keeps auto-box geometry and fitting under the parent's rules while allowing text styling", () => {
  const { source } = autoBoxFixture();
  const next = withLinkedCueEditing(source.document);
  const text = next.elements.find((n) => n.type === "text" && n.fieldId);
  expect(text?.exposed).toEqual(
    expect.arrayContaining(["fontSize", "fontFamily", "color"]),
  );
  for (const key of [
    "x",
    "y",
    "width",
    "height",
    "rotation",
    "textFit",
    "minFontSize",
    "maxLines",
  ])
    expect(text?.exposed).not.toContain(key);
  for (const node of next.elements.filter((n) => n.type === "rect"))
    expect(node.exposed).toEqual([]);
  expect(next.groups).toEqual(source.document.groups);
});

it("freezes linked corrections in a new catalog and rejects fixed-element or unknown edits", () => {
  const { draft, source } = staticEditorFixture();
  const previous = structuredClone(source);
  const next = { ...source, document: withLinkedCueEditing(source.document) };
  const saved = projectStaticEditorDraft(
    draft,
    next,
    compileStaticEditor(next, draft.scene),
    "연결 보정",
  );
  const catalog = saved.editorExposedProperties ?? [];
  expect(
    catalog.every(
      (p) => next.document.elements.find((n) => n.id === p.nodeId)?.fieldId,
    ),
  ).toBe(true);
  const x = catalog.find((p) => p.nodeId === "name" && p.property === "x");
  if (!x) throw Error("missing x");
  const applied = applyEditorOverrides(next, catalog, { [x.id]: 300 });
  expect(applied.document.elements.find((n) => n.id === "name")?.x).toBe(300);
  expect(() =>
    applyEditorOverrides(next, catalog, { "fixed-background": 300 }),
  ).toThrow("editor_override_unknown");
  expect(source).toEqual(previous);
  // An old pinned document does not gain properties just by being read.
  expect(() =>
    applyEditorOverrides(
      source,
      [{ id: "old-x", nodeId: "name", property: "x" }],
      { "old-x": 300 },
    ),
  ).toThrow("editor_override_unknown");
});
