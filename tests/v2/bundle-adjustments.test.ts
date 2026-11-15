import {
  compileStaticEditor,
  type GraphicUsage,
  prepareGraphicPublication,
  staticEditorNodeLocked,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import { bundleAdjustedUsage } from "../../apps/studio/src/connected/bundles/bundle-adjustments";
import {
  editorAdjustmentPatch,
  editorAdjustmentReset,
} from "../../apps/studio/src/connected/cuesheet/cuesheet-editor-adjustments";
import { authoringFixture } from "./fixtures/authoring";
import { staticEditorOverrideFixture } from "./fixtures/static-editor-overrides";

function editorFixture() {
  const f = staticEditorOverrideFixture();
  f.draft.editorSource = f.source;
  const publication = prepareGraphicPublication(f.draft, 1, 1);
  const item: GraphicUsage = {
    schemaVersion: 1,
    workspaceId: publication.workspaceId,
    cuesheetId: "bundle-cue",
    id: "bundle-item",
    revision: 1,
    title: "정적 항목",
    parentId: "parent",
    instance: {
      ...f.request.instance,
      definitionRef: { id: publication.definition.id, revision: 1 },
    },
    data: { revision: 1, values: {} },
  };
  return { publication, item };
}
it("keeps native opacity in0~1 and preserves the recipe's data/ref/parent without mutating either input", () => {
  const { publication, usage } = authoringFixture();
  const target = publication.definition.exposedProperties.find(
    (p) => p.property === "opacity",
  );
  if (!target) throw Error("fixture opacity");
  const before = structuredClone({ publication, usage });
  const next = bundleAdjustedUsage(publication, usage, {
    overrides: { [target.id]: 0.45 },
  });
  expect(next.instance.overrides[target.id]).toBe(0.45);
  expect(next.data).toEqual(usage.data);
  expect(next.parentId).toBe(usage.parentId);
  expect(next.instance.definitionRef).toEqual(usage.instance.definitionRef);
  expect({ publication, usage }).toEqual(before);
});
it("keeps modern editor opacity in0~100, combines public patches and resets only the selected layer", () => {
  const { publication, item } = editorFixture();
  const next = bundleAdjustedUsage(
    publication,
    item,
    editorAdjustmentPatch(publication, item, ["name"], {
      opacity: 65,
      fontSize: 92,
    }),
  );
  expect(next.instance.editorOverrides?.["name.opacity"]).toBe(65);
  expect(next.instance.editorOverrides?.["name.fontSize"]).toBe(92);
  const other = publication.definition.editorExposedProperties?.find(
    (p) => p.nodeId !== "name" && p.property === "opacity",
  );
  if (!other) throw Error("fixture other opacity");
  const second = bundleAdjustedUsage(publication, next, {
    editorOverrides: { [other.id]: 40 },
  });
  const reset = bundleAdjustedUsage(
    publication,
    second,
    editorAdjustmentReset(publication, second, ["name"]),
  );
  expect(reset.instance.editorOverrides?.[other.id]).toBe(40);
  expect(reset.instance.editorOverrides?.["name.opacity"]).toBeUndefined();
  expect(reset.data).toEqual(item.data);
  expect(reset.parentId).toBe(item.parentId);
});
it("rejects unknown public IDs even for deletion and rejects malformed values atomically", () => {
  const { publication, item } = editorFixture(),
    before = structuredClone(item);
  for (const changes of [
    { overrides: { unknown: undefined } },
    { editorOverrides: { unknown: undefined } },
    { editorOverrides: { "name.opacity": 500 } },
  ])
    expect(() => bundleAdjustedUsage(publication, item, changes)).toThrow();
  expect(item).toEqual(before);
});
it("honors publication metadata locks in both namespaces, including reset attempts", () => {
  const native = authoringFixture(),
    target = native.publication.definition.exposedProperties[0];
  if (!target) throw Error("fixture target");
  native.publication.elementMetadata = [
    { nodeId: target.nodeId, label: "잠금", locked: true },
  ];
  expect(() =>
    bundleAdjustedUsage(native.publication, native.usage, {
      overrides: { [target.id]: undefined },
    }),
  ).toThrow("잠긴");
  const { publication, item } = editorFixture();
  const node = publication.definition.editorSource?.document.elements.find(
    (n) => n.id === "name",
  );
  const metadata = publication.elementMetadata.find((m) => m.nodeId === "name");
  if (!node || !metadata) throw Error("fixture layer");
  node.locked = true;
  metadata.locked = true;
  expect(() =>
    bundleAdjustedUsage(publication, item, {
      editorOverrides: { "name.opacity": 60 },
    }),
  ).toThrow("잠긴");
});
it("cannot use another fixed publication as the correction baseline", () => {
  const { publication, item } = editorFixture();
  expect(() =>
    bundleAdjustedUsage({ ...publication, workspaceId: "elsewhere" }, item, {}),
  ).toThrow("workspace");
  expect(() =>
    bundleAdjustedUsage(
      publication,
      {
        ...item,
        instance: {
          ...item.instance,
          definitionRef: { ...item.instance.definitionRef, revision: 2 },
        },
      },
      {},
    ),
  ).toThrow("reference");
});
it("honors an inherited authoring group lock without unlocking a public property", () => {
  const { publication, item } = editorFixture();
  const source = publication.definition.editorSource;
  const group = source?.document.groups.find((g) => g.id === "identity-group");
  if (!source || !group) throw Error("fixture group");
  group.locked = true;
  publication.definition.base = compileStaticEditor(
    source,
    publication.definition.base,
  );
  for (const metadata of publication.elementMetadata) {
    const node = source.document.elements.find((n) => n.id === metadata.nodeId);
    if (!node) throw Error("fixture node");
    metadata.locked = staticEditorNodeLocked(source.document, node);
  }
  expect(() =>
    bundleAdjustedUsage(publication, item, {
      editorOverrides: { "name.opacity": 60 },
    }),
  ).toThrow("잠긴");
  expect(item.instance.editorOverrides).toBeUndefined();
});
