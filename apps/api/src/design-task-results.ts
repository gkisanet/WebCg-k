import { createHash } from "node:crypto";
import {
  canonicalJson,
  changedGraphicKeys,
  type DesignTask,
  type DesignTaskCommand,
  fieldVersions,
  type GraphicPublication,
  type GraphicUsage,
  graphicEditContext,
  isCuesheetGraphic,
  isCuesheetSection,
  parseGraphicPublication,
  staticEditorNodeLocked,
  validateGraphicUsage,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { persistedFieldVersions } from "./cuesheet-fields";
import { monotonicCuesheetItemRevisions } from "./cuesheet-item-identities";
import { trackSectionChanges } from "./cuesheet-workflow";
import {
  type CuesheetRecord,
  cuesheetItemDesignSource,
  nextItemRevision,
  persistedItemRevisions,
} from "./cuesheets";
import { ApiError } from "./errors";
import { deliverPlayoutSourceChange } from "./playout-source-notifications";
import { validateUsageAssets } from "./usage-assets";
import type { WorkspaceScope } from "./workspaces";

const hash = (value: unknown) =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");
const cueScope = (record: CuesheetRecord) => ({
  programId: record.cuesheet.programId,
  designRef: record.cuesheet.designRef ?? null,
});
function section(record: CuesheetRecord, id: string) {
  let found: string | null = null;
  for (const item of record.items) {
    if (isCuesheetSection(item)) found = item.id;
    if (item.id === id) return found;
  }
  return undefined;
}
export function taskCandidates(record: CuesheetRecord, task: DesignTask) {
  return record.items
    .filter(isCuesheetGraphic)
    .filter(
      (item) =>
        (task.entryId
          ? item.id === task.entryId
          : section(record, item.id) === task.sectionId) &&
        section(record, item.id) === task.sectionId,
    );
}
const source = (record: CuesheetRecord, id: string) =>
  cuesheetItemDesignSource(record.cuesheet, id) ??
  (cuesheetItemDesignSource(record.cuesheet, id) === null
    ? null
    : ("unknown" as const));
export function taskDesignStamp(record: CuesheetRecord, task: DesignTask) {
  return hash({
    scope: cueScope(record),
    target: [task.entryId, task.sectionId],
    items: taskCandidates(record, task).map((item) => {
      const versions = fieldVersions(
        record.cuesheet.fieldVersions,
        item.id,
        item.revision,
      );
      return {
        context: graphicEditContext(item),
        section: section(record, item.id),
        source: source(record, item.id),
        overrides: item.instance.overrides,
        editorOverrides: item.instance.editorOverrides ?? {},
        tokens: {
          context: versions.context,
          overrides: versions.overrides,
          editorOverrides: versions.editorOverrides ?? {},
        },
      };
    }),
  });
}
export function taskApplicationStamp(record: CuesheetRecord, ids: string[]) {
  return hash({
    scope: cueScope(record),
    items: ids.map((id) => ({
      item: record.items.find((item) => item.id === id) ?? null,
      section: section(record, id) ?? null,
      source: source(record, id),
    })),
  });
}
export function taskAppliedScope(record: CuesheetRecord, ids: string[]) {
  return {
    ...cueScope(record),
    sources: Object.fromEntries(ids.map((id) => [id, source(record, id)])),
    sections: Object.fromEntries(
      ids.map((id) => [id, section(record, id) ?? null]),
    ),
  };
}
export function taskReview(record: CuesheetRecord, task: DesignTask) {
  if (!task.result) return null;
  const result = task.result,
    candidates = taskCandidates(record, task),
    stamp = hash({
      resultId: result.id,
      current: taskApplicationStamp(
        record,
        result.drafts.map((item) => item.id),
      ),
    });
  if (result.designStamp !== taskDesignStamp(record, task))
    return {
      items: [],
      stamp,
      contentChanged: false,
      error:
        "게시본·디자인 보정·소속이 바뀌었습니다. 결과를 다시 준비해 주세요.",
    };
  const items = result.drafts.map((draft) => {
    const now = candidates.find((item) => item.id === draft.id);
    if (!now) throw new ApiError(409, "revision_conflict");
    return {
      ...now,
      instance: {
        ...now.instance,
        overrides: structuredClone(draft.instance.overrides),
        ...(draft.instance.editorOverrides === undefined
          ? { editorOverrides: {} }
          : {
              editorOverrides: structuredClone(draft.instance.editorOverrides),
            }),
      },
    };
  });
  return {
    items,
    stamp,
    contentChanged: result.baseline.some(
      (before) =>
        canonicalJson(before.data.values) !==
        canonicalJson(
          candidates.find((item) => item.id === before.id)?.data.values,
        ),
    ),
    error: "",
  };
}
export async function validateTaskItems(
  client: PoolClient,
  scope: WorkspaceScope,
  items: GraphicUsage[],
  baseline: GraphicUsage[],
) {
  for (const item of items) {
    const old = baseline.find((before) => before.id === item.id);
    if (!old || graphicEditContext(old) !== graphicEditContext(item))
      throw new ApiError(422, "usage_invalid");
    const row = (
      await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.publications WHERE workspace_id=$1 AND graphic_id=$2 AND revision=$3",
        [
          scope.workspaceId,
          item.instance.definitionRef.id,
          item.instance.definitionRef.revision,
        ],
      )
    ).rows[0];
    if (!row) throw new ApiError(422, "publication_missing");
    const pub: GraphicPublication = parseGraphicPublication(row.document);
    try {
      validateGraphicUsage(pub, item);
      for (const area of ["overrides", "editorOverrides"] as const) {
        const targets =
          area === "overrides"
            ? pub.definition.exposedProperties
            : (pub.definition.editorExposedProperties ?? []);
        for (const id of changedGraphicKeys(
          old.instance[area] ?? {},
          item.instance[area] ?? {},
        )) {
          const target = targets.find((p) => p.id === id);
          const document = pub.definition.editorSource?.document,
            node = document?.elements.find((n) => n.id === target?.nodeId);
          if (
            !target ||
            pub.elementMetadata.some(
              (metadata) =>
                metadata.nodeId === target.nodeId && metadata.locked,
            ) ||
            (document && node && staticEditorNodeLocked(document, node))
          )
            throw Error("locked_or_unpublished");
        }
      }
    } catch {
      throw new ApiError(422, "usage_invalid");
    }
    await validateUsageAssets(client, scope, pub, item);
  }
}
export async function submittedTaskResult(
  client: PoolClient,
  scope: WorkspaceScope,
  record: CuesheetRecord,
  task: DesignTask,
  command: Extract<DesignTaskCommand, { command: "submit" }>,
) {
  const result = command.result,
    candidates = taskCandidates(record, task);
  if (
    !candidates.length ||
    result.designStamp !== taskDesignStamp(record, task) ||
    (task.result && result.designStamp !== task.result.designStamp)
  )
    throw new ApiError(409, "revision_conflict");
  const ids = candidates.map((item) => item.id).sort();
  if (
    canonicalJson(ids) !==
      canonicalJson(result.baseline.map((item) => item.id).sort()) ||
    canonicalJson(ids) !==
      canonicalJson(result.drafts.map((item) => item.id).sort())
  )
    throw new ApiError(422, "usage_invalid");
  for (const before of result.baseline) {
    const now = candidates.find((item) => item.id === before.id);
    if (
      !now ||
      graphicEditContext(now) !== graphicEditContext(before) ||
      canonicalJson(now.instance.overrides) !==
        canonicalJson(before.instance.overrides) ||
      canonicalJson(now.instance.editorOverrides ?? {}) !==
        canonicalJson(before.instance.editorOverrides ?? {})
    )
      throw new ApiError(409, "revision_conflict");
  }
  const drafts = candidates.map((now) => {
    const draft = result.drafts.find((item) => item.id === now.id);
    if (!draft || graphicEditContext(now) !== graphicEditContext(draft))
      throw new ApiError(422, "usage_invalid");
    return {
      ...now,
      instance: {
        ...now.instance,
        overrides: draft.instance.overrides,
        editorOverrides: draft.instance.editorOverrides ?? {},
      },
    };
  });
  await validateTaskItems(client, scope, drafts, candidates);
  return {
    ...result,
    baseline: task.result?.baseline ?? result.baseline,
    drafts,
  };
}
export async function applyTaskResult(
  client: PoolClient,
  scope: WorkspaceScope,
  record: CuesheetRecord,
  task: DesignTask,
  stamp: string,
) {
  const review = taskReview(record, task);
  if (!review || review.error || review.stamp !== stamp)
    throw new ApiError(409, "revision_conflict");
  await validateTaskItems(
    client,
    scope,
    review.items,
    taskCandidates(record, task),
  );
  const proposed = record.items.map((item) => {
    const next = review.items.find((candidate) => candidate.id === item.id);
    if (!next || !isCuesheetGraphic(item)) return item;
    const changed =
      canonicalJson(item.instance.overrides) !==
        canonicalJson(next.instance.overrides) ||
      canonicalJson(item.instance.editorOverrides ?? {}) !==
        canonicalJson(next.instance.editorOverrides ?? {});
    return {
      ...next,
      instance: {
        ...next.instance,
        revision: changed
          ? nextItemRevision(item.instance.revision)
          : item.instance.revision,
      },
    };
  });
  const items = await monotonicCuesheetItemRevisions(
    client,
    scope.workspaceId,
    record.cuesheet.id,
    record.items,
    persistedItemRevisions(record.items, proposed),
    record.cuesheet.revision,
  );
  const cuesheet = {
    ...record.cuesheet,
    revision: nextItemRevision(record.cuesheet.revision),
    fieldVersions: persistedFieldVersions(
      record.cuesheet.fieldVersions,
      record.items,
      items,
    ),
  };
  for (const item of items)
    if (review.items.some((candidate) => candidate.id === item.id))
      await client.query(
        "UPDATE v2_authoring.cuesheet_items SET document=$4::jsonb WHERE workspace_id=$1 AND cuesheet_id=$2 AND id=$3",
        [scope.workspaceId, cuesheet.id, item.id, JSON.stringify(item)],
      );
  await client.query(
    "UPDATE v2_authoring.cuesheets SET document=$3::jsonb,revision=$4,updated_at=now() WHERE workspace_id=$1 AND id=$2",
    [
      scope.workspaceId,
      cuesheet.id,
      JSON.stringify(cuesheet),
      cuesheet.revision,
    ],
  );
  await deliverPlayoutSourceChange(
    client,
    scope.workspaceId,
    cuesheet.id,
    cuesheet.revision,
  );
  await trackSectionChanges(client, scope, cuesheet.id, record.items, items);
  const appliedRecord = { cuesheet, items },
    selected = items
      .filter(isCuesheetGraphic)
      .filter((item) =>
        review.items.some((candidate) => candidate.id === item.id),
      );
  return {
    items: selected,
    stamp: taskApplicationStamp(
      appliedRecord,
      selected.map((item) => item.id),
    ),
    scope: taskAppliedScope(
      record,
      selected.map((item) => item.id),
    ),
  };
}
