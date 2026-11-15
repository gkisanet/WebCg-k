import { z } from "zod";
import type { GraphicUsage } from "./authoring";
import { MAX_EDITOR_PROPERTIES } from "./static-editor-overrides";
import { canonicalJson, id } from "./values";

const token = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
const fields = (limit: number) =>
  z
    .array(z.strictObject({ key: id, expectedRevision: token }))
    .max(limit)
    .refine(
      (rows) => new Set(rows.map((row) => row.key)).size === rows.length,
      "중복 필드",
    );
export const graphicFieldEditSchema = z
  .strictObject({
    expectedContextRevision: token,
    data: fields(512),
    overrides: fields(512),
    editorOverrides: fields(MAX_EDITOR_PROPERTIES).optional(),
    motionStep: z.strictObject({ expectedRevision: token }).optional(),
  })
  .refine(
    (edit) =>
      edit.data.length +
        edit.overrides.length +
        (edit.editorOverrides?.length ?? 0) >
        0 || edit.motionStep !== undefined,
    "빈 변경",
  );
export type GraphicFieldEdit = z.infer<typeof graphicFieldEditSchema>;
export type GraphicFieldVersions = {
  baseline: number;
  context: number;
  data: Record<string, number>;
  overrides: Record<string, number>;
  editorOverrides?: Record<string, number>;
  motionStep?: number;
};
export type CuesheetFieldVersions = Record<string, GraphicFieldVersions>;
export function fieldVersions(
  versions: CuesheetFieldVersions | undefined,
  id: string,
  initialRevision = 1,
): GraphicFieldVersions {
  const initial = {
    baseline: initialRevision,
    context: initialRevision,
    data: {},
    overrides: {},
  };
  return versions && Object.hasOwn(versions, id)
    ? (versions[id] ?? initial)
    : initial;
}
export function fieldRevision(
  versions: Record<string, number>,
  key: string,
  baseline = 1,
): number {
  return Object.hasOwn(versions, key) ? (versions[key] ?? baseline) : baseline;
}
/** All context outside independently editable inputs must remain identical. */
export function graphicEditContext(item: GraphicUsage): string {
  const { motionStep: _motionStep, ...context } = item;
  return canonicalJson({
    ...context,
    revision: 1,
    data: { ...item.data, revision: 1, values: {} },
    instance: {
      ...item.instance,
      revision: 1,
      overrides: {},
      editorOverrides: {},
    },
  });
}
export function changedGraphicKeys(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
): string[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) =>
      Object.hasOwn(before, key) !== Object.hasOwn(after, key) ||
      canonicalJson(before[key]) !== canonicalJson(after[key]),
  );
}
export function graphicFieldEdit(
  base: GraphicUsage,
  local: GraphicUsage,
  versions: GraphicFieldVersions,
): GraphicFieldEdit | undefined {
  if (graphicEditContext(base) !== graphicEditContext(local)) return undefined;
  const data = changedGraphicKeys(base.data.values, local.data.values).map(
    (key) => ({
      key,
      expectedRevision: fieldRevision(versions.data, key, versions.baseline),
    }),
  );
  const overrides = changedGraphicKeys(
    base.instance.overrides,
    local.instance.overrides,
  ).map((key) => ({
    key,
    expectedRevision: fieldRevision(versions.overrides, key, versions.baseline),
  }));
  const editorOverrides = changedGraphicKeys(
    base.instance.editorOverrides ?? {},
    local.instance.editorOverrides ?? {},
  ).map((key) => ({
    key,
    expectedRevision: fieldRevision(
      versions.editorOverrides ?? {},
      key,
      versions.baseline,
    ),
  }));
  const motionStep = base.motionStep !== local.motionStep;
  return data.length + overrides.length + editorOverrides.length || motionStep
    ? {
        expectedContextRevision: versions.context,
        data,
        overrides,
        ...(editorOverrides.length ? { editorOverrides } : {}),
        ...(motionStep
          ? {
              motionStep: {
                expectedRevision: versions.motionStep ?? versions.baseline,
              },
            }
          : {}),
      }
    : undefined;
}
/** Use only selected deltas; stale unrelated values must never enter the merged item. */
export function applyGraphicFields(
  current: GraphicUsage,
  local: GraphicUsage,
  edit: GraphicFieldEdit,
): GraphicUsage {
  const merge = <T>(
    old: Record<string, T>,
    next: Record<string, T>,
    keys: { key: string }[],
  ) => {
    const result = new Map(Object.entries(old));
    for (const { key } of keys) {
      if (Object.hasOwn(next, key)) result.set(key, next[key] as T);
      else result.delete(key);
    }
    return Object.fromEntries(result);
  };
  const result = { ...current };
  if (edit.motionStep) {
    if (local.motionStep === undefined) delete result.motionStep;
    else result.motionStep = local.motionStep;
  }
  return {
    ...result,
    data: {
      ...current.data,
      values: merge(current.data.values, local.data.values, edit.data),
    },
    instance: {
      ...current.instance,
      overrides: merge(
        current.instance.overrides,
        local.instance.overrides,
        edit.overrides,
      ),
      ...(current.instance.editorOverrides !== undefined ||
      (edit.editorOverrides?.length ?? 0) > 0
        ? {
            editorOverrides: merge(
              current.instance.editorOverrides ?? {},
              local.instance.editorOverrides ?? {},
              edit.editorOverrides ?? [],
            ),
          }
        : {}),
    },
  };
}
