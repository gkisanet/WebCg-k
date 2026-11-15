import {
  applyGraphicFields,
  canonicalJson,
  changedGraphicKeys,
  cuesheetStructure,
  fieldRevision,
  fieldVersions,
  type GraphicFieldEdit,
  type GraphicPublication,
  type GraphicUsage,
  graphicEditContext,
  isCuesheetGraphic,
  isCuesheetSection,
  parseGraphicUsage,
  staticEditorNodeLocked,
  validateGraphicUsage,
} from "@webcg/contracts";
import type { CuesheetRecord } from "../../services/api";
import { canReviewText, editedUsage, type TextDraft } from "./cuesheet-text";

/** The detached modal draft is separate from both server state and the parent's
 * unsaved deltas. Its baseline may include edits already made in that parent. */
export type ItemEditorSession = {
  source: CuesheetRecord;
  baseline: GraphicUsage[];
  drafts: GraphicUsage[];
  past: GraphicUsage[][];
  future: GraphicUsage[][];
  batch: string;
};

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("item_session_structure");
  return value;
}

function graphic(record: CuesheetRecord, id: string): GraphicUsage {
  const item = record.items.find((entry) => entry.id === id);
  if (!item || !isCuesheetGraphic(item))
    throw Error(`item_session_missing: ${id}`);
  return item;
}

function sameContext(before: GraphicUsage, after: GraphicUsage) {
  return graphicEditContext(before) === graphicEditContext(after);
}

function sameRevisions(before: GraphicUsage, after: GraphicUsage) {
  return (
    before.revision === after.revision &&
    before.instance.revision === after.instance.revision &&
    before.data.revision === after.data.revision
  );
}

function valueMaps(item: GraphicUsage) {
  return {
    data: item.data.values,
    overrides: item.instance.overrides,
    editorOverrides: item.instance.editorOverrides ?? {},
  };
}

function changes(before: GraphicUsage, after: GraphicUsage): GraphicFieldEdit {
  const original = valueMaps(before),
    next = valueMaps(after);
  return {
    expectedContextRevision: 1,
    data: changedGraphicKeys(original.data, next.data).map((key) => ({
      key,
      expectedRevision: 1,
    })),
    overrides: changedGraphicKeys(original.overrides, next.overrides).map(
      (key) => ({ key, expectedRevision: 1 }),
    ),
    editorOverrides: changedGraphicKeys(
      original.editorOverrides,
      next.editorOverrides,
    ).map((key) => ({ key, expectedRevision: 1 })),
  };
}

function hasChanges(edit: GraphicFieldEdit) {
  return (
    edit.data.length +
      edit.overrides.length +
      (edit.editorOverrides?.length ?? 0) >
    0
  );
}

/** Keep the section's server order, including descendants and the graphics
 * before its first explicit section. Entries in other sections are excluded. */
export function createItemEditorSession(
  record: CuesheetRecord,
  currentUsages: readonly GraphicUsage[],
  initialId: string,
): ItemEditorSession {
  const initial = record.items.findIndex((item) => item.id === initialId);
  if (initial < 0) throw Error(`item_session_missing: ${initialId}`);
  let start = initial;
  while (start >= 0 && !isCuesheetSection(required(record.items[start])))
    start--;
  let end = initial + 1;
  while (
    end < record.items.length &&
    !isCuesheetSection(required(record.items[end]))
  )
    end++;
  const current = new Map(currentUsages.map((item) => [item.id, item]));
  if (current.size !== currentUsages.length)
    throw Error("item_session_duplicate");
  const baseline = record.items
    .slice(start + 1, end)
    .filter(isCuesheetGraphic)
    .map((original) => {
      const item = parseGraphicUsage(current.get(original.id) ?? original);
      if (
        original.workspaceId !== record.cuesheet.workspaceId ||
        original.cuesheetId !== record.cuesheet.id ||
        !sameContext(original, item) ||
        !sameRevisions(original, item)
      )
        throw Error(`item_session_context: ${original.id}`);
      return item;
    });
  return {
    source: structuredClone(record),
    baseline: structuredClone(baseline),
    drafts: structuredClone(baseline),
    past: [],
    future: [],
    batch: "",
  };
}

function checkSession(session: ItemEditorSession) {
  if (
    session.baseline.length !== session.drafts.length ||
    new Set(session.baseline.map((item) => item.id)).size !==
      session.baseline.length
  )
    throw Error("item_session_structure");
  for (let index = 0; index < session.baseline.length; index++) {
    const baseline = required(session.baseline[index]),
      draft = required(session.drafts[index]),
      original = graphic(session.source, baseline.id);
    if (
      draft.id !== baseline.id ||
      !sameContext(baseline, draft) ||
      !sameRevisions(baseline, draft) ||
      !sameContext(original, baseline) ||
      !sameRevisions(original, baseline)
    )
      throw Error(`item_session_context: ${baseline.id}`);
  }
}

export function changedItemUsages(session: ItemEditorSession): GraphicUsage[] {
  checkSession(session);
  return session.drafts.filter((draft, index) =>
    hasChanges(changes(required(session.baseline[index]), draft)),
  );
}

/** A continuous gesture shares one undo entry. A value-identical empty batch
 * closes that gesture without creating an otherwise empty history entry. */
export function changeItemSession(
  session: ItemEditorSession,
  nextUsage: GraphicUsage,
  batch = "",
): ItemEditorSession {
  checkSession(session);
  const next = parseGraphicUsage(nextUsage),
    index = session.baseline.findIndex((item) => item.id === next.id),
    original = session.baseline[index];
  if (!original) throw Error(`item_session_missing: ${next.id}`);
  if (!sameContext(original, next) || !sameRevisions(original, next))
    throw Error(`item_session_context: ${next.id}`);
  if (!hasChanges(changes(required(session.drafts[index]), next)))
    return batch ? session : { ...session, batch: "" };
  return {
    ...session,
    drafts: session.drafts.map((item, at) => (at === index ? next : item)),
    past:
      batch && batch === session.batch
        ? session.past
        : [...session.past, structuredClone(session.drafts)],
    future: [],
    batch,
  };
}

export function travelItemSession(
  session: ItemEditorSession,
  redo = false,
): ItemEditorSession {
  const history = redo ? session.future : session.past;
  const target = history.at(-1);
  if (!target) return { ...session, batch: "" };
  return {
    ...session,
    drafts: structuredClone(target),
    past: redo
      ? [...session.past, structuredClone(session.drafts)]
      : session.past.slice(0, -1),
    future: redo
      ? session.future.slice(0, -1)
      : [...session.future, structuredClone(session.drafts)],
    batch: "",
  };
}

function sameValue(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  key: string,
) {
  return (
    Object.hasOwn(before, key) === Object.hasOwn(after, key) &&
    canonicalJson(before[key]) === canonicalJson(after[key])
  );
}

function checkTokens(
  source: CuesheetRecord,
  original: GraphicUsage,
  record: CuesheetRecord,
  current: GraphicUsage,
  edit: GraphicFieldEdit,
) {
  if (
    source.cuesheet.id !== record.cuesheet.id ||
    source.cuesheet.workspaceId !== record.cuesheet.workspaceId ||
    !canReviewText({ base: source, item: original, values: {} }, record)
  )
    throw Error(`item_session_context: ${original.id}`);
  const before = fieldVersions(
      source.cuesheet.fieldVersions,
      original.id,
      original.revision,
    ),
    after = fieldVersions(
      record.cuesheet.fieldVersions,
      current.id,
      current.revision,
    );
  for (const namespace of ["data", "overrides", "editorOverrides"] as const)
    for (const { key } of edit[namespace] ?? [])
      if (
        fieldRevision(before[namespace] ?? {}, key, before.baseline) !==
        fieldRevision(after[namespace] ?? {}, key, after.baseline)
      )
        throw Error(
          `item_session_conflict: ${original.id}.${namespace}.${key}`,
        );
}

function checkLocks(publication: GraphicPublication, edit: GraphicFieldEdit) {
  for (const namespace of ["overrides", "editorOverrides"] as const) {
    const targets =
      namespace === "overrides"
        ? publication.definition.exposedProperties
        : (publication.definition.editorExposedProperties ?? []);
    for (const { key } of edit[namespace] ?? []) {
      const target = targets.find((property) => property.id === key);
      if (!target) throw Error(`item_session_unknown: ${namespace}.${key}`);
      const source = publication.definition.editorSource;
      const node = source?.document.elements.find(
        (item) => item.id === target.nodeId,
      );
      if (
        publication.elementMetadata.some(
          (metadata) => metadata.nodeId === target.nodeId && metadata.locked,
        ) ||
        (source && node && staticEditorNodeLocked(source.document, node))
      )
        throw Error(`item_session_locked: ${target.nodeId}`);
    }
  }
}

/** Rebuild only touched deltas against the parent's original baseline. Map
 * retains arbitrary public IDs and explicit undefined deletions safely. */
function nextDeltas<T>(
  baseline: Record<string, T>,
  pending: Record<string, T | undefined>,
  next: Record<string, T>,
  touched: readonly { key: string }[],
): Record<string, T | undefined> {
  const delta = new Map(Object.entries(pending));
  for (const { key } of touched) {
    if (sameValue(baseline, next, key)) delta.delete(key);
    else delta.set(key, Object.hasOwn(next, key) ? next[key] : undefined);
  }
  return Object.fromEntries(delta);
}

function latestBaseline(original: GraphicUsage, current: GraphicUsage) {
  const item = structuredClone(original);
  item.instance.overrides = structuredClone(current.instance.overrides);
  if (current.instance.editorOverrides !== undefined)
    item.instance.editorOverrides = structuredClone(
      current.instance.editorOverrides,
    );
  else delete item.instance.editorOverrides;
  if (current.motionStep === undefined) delete item.motionStep;
  else item.motionStep = current.motionStep;
  item.data.values = structuredClone(current.data.values);
  return item;
}

/** Validate the entire modal result before publishing any parent draft. A
 * failure in one item leaves both caller-owned sessions and drafts untouched. */
export function applyItemSession(
  record: CuesheetRecord,
  parentDrafts: Readonly<Record<string, TextDraft>>,
  session: ItemEditorSession,
  publications: ReadonlyMap<string, GraphicPublication>,
): Record<string, TextDraft> {
  checkSession(session);
  if (
    record.cuesheet.id !== session.source.cuesheet.id ||
    record.cuesheet.workspaceId !== session.source.cuesheet.workspaceId ||
    (record.cuesheet.structureRevision ?? 1) !==
      (session.source.cuesheet.structureRevision ?? 1) ||
    cuesheetStructure(record.items) !== cuesheetStructure(session.source.items)
  )
    throw Error("item_session_structure");
  const result = new Map(Object.entries(parentDrafts));
  for (const draft of changedItemUsages(session)) {
    const baseline = required(
        session.baseline.find((item) => item.id === draft.id),
      ),
      original = graphic(session.source, draft.id),
      current = graphic(record, draft.id),
      edit = changes(baseline, draft);
    checkTokens(session.source, original, record, current, edit);
    const parent = Object.hasOwn(parentDrafts, draft.id)
      ? parentDrafts[draft.id]
      : undefined;
    if (parent) checkTokens(parent.base, parent.item, record, current, edit);
    const active = parent ? editedUsage(parent) : current;
    if (!sameContext(baseline, active))
      throw Error(`item_session_context: ${draft.id}`);
    const before = valueMaps(baseline),
      after = valueMaps(active);
    for (const namespace of ["data", "overrides", "editorOverrides"] as const)
      for (const { key } of edit[namespace] ?? [])
        if (!sameValue(before[namespace], after[namespace], key))
          throw Error(`item_session_conflict: ${draft.id}.${namespace}.${key}`);
    const { definitionRef } = draft.instance;
    const publication = publications.get(
      `${definitionRef.id}@${definitionRef.revision}`,
    );
    if (!publication) throw Error(`item_session_publication: ${draft.id}`);
    checkLocks(publication, edit);
    validateGraphicUsage(publication, draft);
    const merged = applyGraphicFields(active, draft, edit);
    validateGraphicUsage(publication, merged);
    const initial: TextDraft = parent ?? {
      base: session.source,
      // Keep original server counters and tokens; copy unrelated latest values
      // into this detached baseline rather than sending them back as edits.
      item: latestBaseline(original, current),
      values: {},
    };
    const next = {
      ...initial,
      values: nextDeltas(
        initial.item.data.values,
        initial.values,
        merged.data.values,
        edit.data,
      ),
      ...(edit.overrides.length
        ? {
            overrides: nextDeltas(
              initial.item.instance.overrides,
              initial.overrides ?? {},
              merged.instance.overrides,
              edit.overrides,
            ),
          }
        : {}),
      ...(edit.editorOverrides?.length
        ? {
            editorOverrides: nextDeltas(
              initial.item.instance.editorOverrides ?? {},
              initial.editorOverrides ?? {},
              merged.instance.editorOverrides ?? {},
              edit.editorOverrides,
            ),
          }
        : {}),
    };
    validateGraphicUsage(publication, editedUsage(next));
    // Returning to the parent's saved values cancels its pending edits. Do not
    // leave an empty draft whose old base could later be treated as a save.
    if (
      Object.keys(next.values).length ||
      Object.keys(next.overrides ?? {}).length ||
      Object.keys(next.editorOverrides ?? {}).length ||
      next.motionStep !== undefined
    )
      result.set(draft.id, next);
    else result.delete(draft.id);
  }
  return Object.fromEntries(result);
}
