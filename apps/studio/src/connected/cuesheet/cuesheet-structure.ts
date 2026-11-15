import {
  type CuesheetItem,
  cuesheetStructure,
  fieldVersions,
  isCuesheetGraphic,
  isCuesheetOutput,
  isCuesheetSection,
} from "@webcg/contracts";
import type { CueCommand } from "../../features/cuesheet/cue-work";
import type { CuesheetRecord } from "../../services/api";
import { canReviewText, type TextDraft } from "./cuesheet-text";

export type MoveCommand = Extract<
  CueCommand,
  {
    type:
      | "move-section"
      | "move-entry"
      | "indent-entry"
      | "outdent-entry"
      | "reorder"
      | "remove-entry"
      | "remove-section";
  }
>;
export type StructureDraft = { base: CuesheetRecord; command: MoveCommand };
export function isMoveCommand(command: CueCommand): command is MoveCommand {
  return [
    "move-section",
    "move-entry",
    "indent-entry",
    "outdent-entry",
    "reorder",
    "remove-entry",
    "remove-section",
  ].includes(command.type);
}
/** Work directly on persisted DTOs; section boundaries and branch order must survive. */
function scope(items: CuesheetItem[], id: string) {
  const start = items.findIndex((i) => i.id === id);
  const item = items[start];
  if (!item) return null;
  const ids = new Set([id]);
  let end = start + 1;
  while (end < items.length) {
    const next = items[end];
    if (
      !next ||
      isCuesheetSection(next) ||
      (!isCuesheetSection(item) && (!next.parentId || !ids.has(next.parentId)))
    )
      break;
    ids.add(next.id);
    end++;
  }
  return { start, end, item, ids };
}
function sectionOf(items: CuesheetItem[], id: string) {
  let section: string | null = null;
  for (const item of items) {
    if (isCuesheetSection(item)) section = item.id;
    if (item.id === id) return section;
  }
  return null;
}
function siblings(items: CuesheetItem[], item: CuesheetItem) {
  return items.filter((i) =>
    isCuesheetSection(item)
      ? isCuesheetSection(i)
      : isCuesheetOutput(i) &&
        i.parentId === item.parentId &&
        sectionOf(items, i.id) === sectionOf(items, item.id),
  );
}
/** Same three graphic levels as the reviewed UI. Also rejects cycles, split branches,
 * missing parents and crossing a section boundary with a parent reference. */
export function validStructure(items: CuesheetItem[]) {
  const ids = new Set<string>();
  let stack: string[] = [];
  for (const item of items) {
    if (ids.has(item.id)) return false;
    ids.add(item.id);
    if (isCuesheetSection(item)) {
      stack = [];
      continue;
    }
    if (!item.parentId) stack = [];
    else {
      const at = stack.indexOf(item.parentId);
      if (at < 0) return false;
      stack = stack.slice(0, at + 1);
    }
    stack.push(item.id);
    if (stack.length > 3) return false;
  }
  return true;
}
export function movedItems(
  items: CuesheetItem[],
  command: MoveCommand,
): CuesheetItem[] | null {
  const from = scope(items, command.id);
  if (!from || !validStructure(items)) return null;
  if (command.type === "remove-entry" || command.type === "remove-section") {
    if ((command.type === "remove-section") !== isCuesheetSection(from.item))
      return null;
    const next = items.filter((item) => !from.ids.has(item.id));
    return validStructure(next) ? next : null;
  }
  if (command.type !== "reorder") {
    const peers = siblings(items, from.item);
    let targetId: string | undefined;
    let placement: "before" | "after" | "inside";
    if (command.type === "move-entry" || command.type === "move-section") {
      if ((command.type === "move-section") !== isCuesheetSection(from.item))
        return null;
      targetId = peers[peers.indexOf(from.item) + command.offset]?.id;
      placement = command.offset < 0 ? "before" : "after";
    } else {
      if (isCuesheetSection(from.item)) return null;
      targetId =
        command.type === "outdent-entry"
          ? (from.item.parentId ?? undefined)
          : peers[peers.indexOf(from.item) - 1]?.id;
      placement = command.type === "outdent-entry" ? "after" : "inside";
    }
    return targetId
      ? movedItems(items, {
          type: "reorder",
          id: command.id,
          targetId,
          placement,
        })
      : null;
  }
  const target = scope(items, command.targetId);
  if (!target || from.ids.has(command.targetId)) return null;
  if (isCuesheetSection(from.item)) {
    if (!isCuesheetSection(target.item) || command.placement === "inside")
      return null;
  } else if (isCuesheetSection(target.item) && command.placement !== "inside")
    return null;
  const rest = items.filter((i) => !from.ids.has(i.id));
  const destination = scope(rest, command.targetId);
  if (!destination) return null;
  const at =
    command.placement === "before" ? destination.start : destination.end;
  const parentId = isCuesheetSection(target.item)
    ? null
    : command.placement === "inside"
      ? target.item.id
      : target.item.parentId;
  const branch = items
    .slice(from.start, from.end)
    .map((i) =>
      i.id === from.item.id && isCuesheetOutput(i) ? { ...i, parentId } : i,
    );
  const next = [...rest.slice(0, at), ...branch, ...rest.slice(at)];
  return validStructure(next) &&
    cuesheetStructure(next) !== cuesheetStructure(items)
    ? next
    : null;
}
export function canReviewStructure(
  edit: StructureDraft,
  remote: CuesheetRecord,
) {
  return (
    edit.base.cuesheet.id === remote.cuesheet.id &&
    edit.base.cuesheet.workspaceId === remote.cuesheet.workspaceId &&
    (edit.base.cuesheet.structureRevision ?? 1) ===
      (remote.cuesheet.structureRevision ?? 1) &&
    cuesheetStructure(edit.base.items) === cuesheetStructure(remote.items)
  );
}
export function structureSave(edit: StructureDraft, remote = edit.base) {
  if (!canReviewStructure(edit, remote)) return null;
  const items = movedItems(remote.items, edit.command);
  if (!items) return null;
  return {
    expectedRevision: remote.cuesheet.revision,
    title: remote.cuesheet.title,
    airDate: remote.cuesheet.airDate,
    programId: remote.cuesheet.programId,
    items,
  };
}
/** Advance only context changed by our own acknowledged move. Old data/override tokens
 * remain old: a concurrent writer must still conflict on the same field. */
export function preserveMovedDrafts(
  drafts: Record<string, TextDraft>,
  before: CuesheetRecord,
  after: CuesheetRecord,
) {
  return Object.fromEntries(
    Object.entries(drafts).map(([id, draft]) => {
      const next = after.items.find((i) => i.id === id);
      if (!next || !isCuesheetGraphic(next) || !canReviewText(draft, before))
        return [id, draft];
      const versions = fieldVersions(
        draft.base.cuesheet.fieldVersions,
        id,
        draft.item.revision,
      );
      const context = fieldVersions(
        after.cuesheet.fieldVersions,
        id,
        next.revision,
      ).context;
      return [
        id,
        {
          ...draft,
          item: { ...draft.item, parentId: next.parentId },
          base: {
            ...draft.base,
            cuesheet: {
              ...draft.base.cuesheet,
              structureRevision: after.cuesheet.structureRevision ?? 1,
              fieldVersions: {
                ...draft.base.cuesheet.fieldVersions,
                [id]: { ...versions, context },
              },
            },
          },
        },
      ];
    }),
  );
}
export function structureRows(items: CuesheetItem[]) {
  const depths = new Map<string, number>();
  return items.map((item) => {
    const depth = item.parentId ? (depths.get(item.parentId) ?? 0) + 1 : 0;
    depths.set(item.id, depth);
    return { item, depth };
  });
}
