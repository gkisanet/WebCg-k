import {
  applyGraphicFields,
  type CuesheetFieldVersions,
  type CuesheetItem,
  canonicalJson,
  changedGraphicKeys,
  fieldRevision,
  fieldVersions,
  type GraphicFieldEdit,
  type GraphicUsage,
  graphicEditContext,
  isCuesheetGraphic,
} from "@webcg/contracts";
import { ApiError } from "./errors";

export function mergeGraphicFields(
  current: GraphicUsage,
  proposed: GraphicUsage,
  edit: GraphicFieldEdit,
  versions: CuesheetFieldVersions | undefined,
): GraphicUsage {
  const saved = fieldVersions(versions, current.id, current.revision);
  if (
    saved.context !== edit.expectedContextRevision ||
    graphicEditContext(current) !== graphicEditContext(proposed)
  )
    throw new ApiError(409, "revision_conflict");
  if (
    edit.motionStep &&
    (saved.motionStep ?? saved.baseline) !== edit.motionStep.expectedRevision
  )
    throw new ApiError(409, "revision_conflict");
  for (const area of ["data", "overrides", "editorOverrides"] as const)
    for (const { key, expectedRevision } of edit[area] ?? [])
      if (
        fieldRevision(saved[area] ?? {}, key, saved.baseline) !==
        expectedRevision
      )
        throw new ApiError(409, "revision_conflict");
  const merged = applyGraphicFields(current, proposed, edit);
  // Local counters are not trusted and unrelated areas retain their revision.
  if (canonicalJson(current.data.values) !== canonicalJson(merged.data.values))
    merged.data.revision = advance(current.data.revision);
  if (
    canonicalJson(current.instance.overrides) !==
      canonicalJson(merged.instance.overrides) ||
    canonicalJson(current.instance.editorOverrides ?? {}) !==
      canonicalJson(merged.instance.editorOverrides ?? {})
  )
    merged.instance.revision = advance(current.instance.revision);
  return merged;
}
function advance(value: number) {
  if (!Number.isSafeInteger(value) || value >= Number.MAX_SAFE_INTEGER)
    throw new ApiError(409, "revision_conflict");
  return value + 1;
}
/** Called after server item revisions are assigned, for every writer including full saves. */
export function persistedFieldVersions(
  versions: CuesheetFieldVersions | undefined,
  before: CuesheetItem[],
  after: CuesheetItem[],
): CuesheetFieldVersions {
  const old = new Map(before.map((item) => [item.id, item]));
  return Object.fromEntries(
    after.filter(isCuesheetGraphic).map((item) => {
      const previous = old.get(item.id);
      if (!previous || !isCuesheetGraphic(previous))
        return [
          item.id,
          {
            baseline: item.revision,
            context: item.revision,
            data: {},
            overrides: {},
          },
        ];
      const saved = fieldVersions(versions, item.id, previous.revision);
      const data = new Map(Object.entries(saved.data));
      const overrides = new Map(Object.entries(saved.overrides));
      const editorOverrides = new Map(
        Object.entries(saved.editorOverrides ?? {}),
      );
      for (const key of changedGraphicKeys(
        previous.data.values,
        item.data.values,
      ))
        data.set(key, item.revision);
      for (const key of changedGraphicKeys(
        previous.instance.overrides,
        item.instance.overrides,
      ))
        overrides.set(key, item.revision);
      for (const key of changedGraphicKeys(
        previous.instance.editorOverrides ?? {},
        item.instance.editorOverrides ?? {},
      ))
        editorOverrides.set(key, item.revision);
      return [
        item.id,
        {
          baseline: saved.baseline,
          context:
            graphicEditContext(previous) === graphicEditContext(item)
              ? saved.context
              : item.revision,
          data: Object.fromEntries(data),
          overrides: Object.fromEntries(overrides),
          ...(previous.motionStep !== item.motionStep
            ? { motionStep: item.revision }
            : saved.motionStep !== undefined
              ? { motionStep: saved.motionStep }
              : {}),
          ...(editorOverrides.size
            ? { editorOverrides: Object.fromEntries(editorOverrides) }
            : {}),
        },
      ];
    }),
  );
}
