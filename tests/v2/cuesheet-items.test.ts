import {
  applyGraphicFields,
  fieldVersions,
  graphicFieldEdit,
  isCuesheetGraphic,
} from "@webcg/contracts";
import { expect, it } from "vitest";
import type { CuesheetRecord } from "../../apps/studio/src/services/api";
import { newSection, newUsage } from "../../apps/studio/src/services/usage";
import { authoringFixture } from "./fixtures/authoring";

function fixture(): CuesheetRecord {
  const { draft, publication: pub } = authoringFixture();
  return {
    cuesheet: {
      schemaVersion: 1,
      workspaceId: draft.workspaceId,
      id: "cue",
      revision: 8,
      structureRevision: 3,
      title: "큐",
      programId: null,
      airDate: null,
    },
    items: [
      newSection("cue", draft.workspaceId, "section", "꼭지"),
      newUsage("cue", draft.workspaceId, pub, "one", "첫 그래픽"),
      newUsage("cue", draft.workspaceId, pub, "two", "두 번째 그래픽"),
    ],
  };
}
it("uses field tokens, keeps independent remote values during conflict recovery, and supports reset", () => {
  const base = fixture(),
    local = structuredClone(base);
  const one = local.items[1],
    original = base.items[1];
  if (
    !one ||
    !original ||
    !isCuesheetGraphic(one) ||
    !isCuesheetGraphic(original)
  )
    throw Error("fixture");
  original.instance.overrides["title-size"] = 64;
  one.instance.overrides["title-color"] = "#ff0000";
  base.cuesheet.fieldVersions = {
    [one.id]: {
      baseline: 1,
      context: 7,
      data: {},
      overrides: { "title-size": 9 },
    },
  };
  const fields = graphicFieldEdit(
    original,
    one,
    fieldVersions(base.cuesheet.fieldVersions, one.id, original.revision),
  );
  expect(fields).toEqual({
    expectedContextRevision: 7,
    data: [],
    overrides: [
      { key: "title-size", expectedRevision: 9 },
      { key: "title-color", expectedRevision: 1 },
    ],
  });
  if (!fields) throw Error("fields");
  const remote = structuredClone(original);
  remote.data.values["title-field"] = "new reporter text";
  remote.instance.overrides.visibility = 0.5;
  const merged = applyGraphicFields(remote, one, fields);
  expect(merged.data).toEqual(remote.data);
  expect(merged.instance.overrides).toEqual({
    visibility: 0.5,
    "title-color": "#ff0000",
  });
  expect(original.instance.overrides).toEqual({ "title-size": 64 });
});
it("keeps reference and variant changes under the item revision gate", () => {
  const base = fixture(),
    local = structuredClone(base);
  const one = local.items[1];
  if (!one || !isCuesheetGraphic(one)) throw Error("fixture");
  one.instance.variantId = "new-layout";
  one.data.values["title-field"] = "changed";
  const original = base.items[1];
  if (!original || !isCuesheetGraphic(original)) throw Error("fixture");
  expect(
    graphicFieldEdit(
      original,
      one,
      fieldVersions(base.cuesheet.fieldVersions, one.id, original.revision),
    ),
  ).toBeUndefined();
});
it("treats prototype-like IDs as own keys without mutating prototypes", () => {
  const { usage: base } = authoringFixture(),
    local = structuredClone(base);
  base.data.values = JSON.parse('{"__proto__":"old","constructor":"old"}');
  local.data.values = JSON.parse('{"__proto__":"new"}');
  const versions = fieldVersions({}, "__proto__");
  const fields = graphicFieldEdit(base, local, versions);
  if (!fields) throw Error("fields");
  const merged = applyGraphicFields(base, local, fields);
  expect(Object.entries(merged.data.values)).toEqual([["__proto__", "new"]]);
  expect(Object.getPrototypeOf(merged.data.values)).toBe(Object.prototype);
});
