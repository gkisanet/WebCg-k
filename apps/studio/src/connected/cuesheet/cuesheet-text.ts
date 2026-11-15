import {
  canonicalJson,
  type EditorOverrideValue,
  fieldVersions,
  type GraphicOverrideValue,
  type GraphicUsage,
  graphicEditContext,
  graphicFieldEdit,
  type ImageSource,
  isCuesheetGraphic,
  type SaveCuesheetItems,
} from "@webcg/contracts";
import type { CuesheetRecord } from "../../services/api";

export type CuesheetAdjustmentChanges = {
  overrides?: Record<string, GraphicOverrideValue | undefined>;
  editorOverrides?: Record<string, EditorOverrideValue | undefined>;
};
export type TextDraft = CuesheetAdjustmentChanges & {
  base: CuesheetRecord;
  item: GraphicUsage;
  values: Record<string, string | ImageSource | undefined>;
  /** undefined: unchanged, null: restore publication's first step. */
  motionStep?: string | null;
};

/** Public IDs are arbitrary own keys. Map avoids the __proto__ setter in all
 * three independent value namespaces, including explicit undefined resets. */
function mergeValues<T>(
  before: Record<string, T>,
  changes: Record<string, T | undefined>,
): Record<string, T> {
  const next = new Map(Object.entries(before));
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) next.delete(key);
    else next.set(key, value);
  }
  return Object.fromEntries(next);
}

function adjustmentDeltas<T>(
  before: Record<string, T>,
  pending: Record<string, T | undefined>,
  changes: Record<string, T | undefined>,
): Record<string, T | undefined> {
  const next = new Map(Object.entries(pending));
  for (const [key, value] of Object.entries(changes)) {
    const original = Object.hasOwn(before, key) ? before[key] : undefined;
    if (canonicalJson(value) === canonicalJson(original)) next.delete(key);
    else next.set(key, value);
  }
  return Object.fromEntries(next);
}

/** The caller validates public IDs and values against the pinned publication.
 * Keep native and authoring deltas separate until the existing field CAS. */
export function adjustText(
  draft: TextDraft,
  changes: CuesheetAdjustmentChanges,
): TextDraft {
  return {
    ...draft,
    ...(changes.overrides !== undefined
      ? {
          overrides: adjustmentDeltas(
            draft.item.instance.overrides,
            draft.overrides ?? {},
            changes.overrides,
          ),
        }
      : {}),
    ...(changes.editorOverrides !== undefined
      ? {
          editorOverrides: adjustmentDeltas(
            draft.item.instance.editorOverrides ?? {},
            draft.editorOverrides ?? {},
            changes.editorOverrides,
          ),
        }
      : {}),
  };
}

export function editedUsage(draft: TextDraft): GraphicUsage {
  const item = { ...draft.item };
  if (draft.motionStep === null) delete item.motionStep;
  else if (draft.motionStep !== undefined) item.motionStep = draft.motionStep;
  const values = mergeValues(draft.item.data.values, draft.values);
  const overrides = mergeValues(
    draft.item.instance.overrides,
    draft.overrides ?? {},
  );
  return {
    ...item,
    instance: {
      ...draft.item.instance,
      overrides,
      ...(draft.item.instance.editorOverrides !== undefined ||
      Object.keys(draft.editorOverrides ?? {}).length
        ? {
            editorOverrides: mergeValues(
              draft.item.instance.editorOverrides ?? {},
              draft.editorOverrides ?? {},
            ),
          }
        : {}),
    },
    data: {
      ...draft.item.data,
      values,
    },
  };
}
export function textSave(draft: TextDraft): SaveCuesheetItems | null {
  const item = editedUsage(draft);
  const fields = graphicFieldEdit(
    draft.item,
    item,
    fieldVersions(
      draft.base.cuesheet.fieldVersions,
      item.id,
      draft.item.revision,
    ),
  );
  return fields
    ? {
        expectedStructureRevision: draft.base.cuesheet.structureRevision ?? 1,
        changes: [{ item, expectedRevision: draft.item.revision, fields }],
      }
    : null;
}
export function canReviewText(
  draft: TextDraft,
  remote: CuesheetRecord,
): boolean {
  const item = remote.items.find((i) => i.id === draft.item.id);
  return (
    !!item &&
    isCuesheetGraphic(item) &&
    (draft.base.cuesheet.structureRevision ?? 1) ===
      (remote.cuesheet.structureRevision ?? 1) &&
    graphicEditContext(draft.item) === graphicEditContext(item) &&
    fieldVersions(
      draft.base.cuesheet.fieldVersions,
      item.id,
      draft.item.revision,
    ).context ===
      fieldVersions(remote.cuesheet.fieldVersions, item.id, item.revision)
        .context
  );
}
export function reviewText(
  draft: TextDraft,
  remote: CuesheetRecord,
  keys: string[],
  overrideKeys: string[] = [],
  editorOverrideKeys: string[] = [],
  keepMotionStep = false,
): TextDraft | null {
  if (!canReviewText(draft, remote)) return null;
  const item = remote.items.find((i) => i.id === draft.item.id);
  if (!item || !isCuesheetGraphic(item)) return null;
  return {
    ...(keepMotionStep && draft.motionStep !== undefined
      ? { motionStep: draft.motionStep }
      : {}),
    overrides: Object.fromEntries(
      overrideKeys
        .filter((k) => Object.hasOwn(draft.overrides ?? {}, k))
        .map((k) => [k, draft.overrides?.[k]]),
    ),
    ...(draft.editorOverrides !== undefined
      ? {
          editorOverrides: Object.fromEntries(
            editorOverrideKeys
              .filter((key) => Object.hasOwn(draft.editorOverrides ?? {}, key))
              .map((key) => [key, draft.editorOverrides?.[key]]),
          ),
        }
      : {}),
    base: remote,
    item,
    values: Object.fromEntries(
      keys
        .filter((k) => Object.hasOwn(draft.values, k))
        .map((k) => [k, draft.values[k]]),
    ),
  };
}
