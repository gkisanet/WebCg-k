import {
  cuesheetHeadSchema,
  cuesheetRecordSchema,
  programReceiptResultSchema,
  programRecordSchema,
} from "@webcg/contracts";

export function checkedCueHead<T>(
  value: T,
  workspaceId: string,
  id: string,
  revision?: number,
): T {
  const p = cuesheetHeadSchema.safeParse(value);
  if (
    !p.success ||
    p.data.workspaceId !== workspaceId ||
    p.data.id !== id ||
    (revision !== undefined && p.data.revision !== revision)
  )
    throw Error("cuesheet_head_integrity");
  return value;
}
export function checkedCueRecord<T>(
  value: T,
  workspaceId: string,
  id: string,
  revision?: number,
): T {
  const p = cuesheetRecordSchema.safeParse(value);
  if (!p.success) throw Error("cuesheet_record_integrity");
  checkedCueHead(p.data.cuesheet, workspaceId, id, revision);
  const parents = new Map(p.data.items.map((item) => [item.id, item.parentId]));
  if (parents.size !== p.data.items.length)
    throw Error("cuesheet_item_identity");
  for (const item of p.data.items) {
    if (item.workspaceId !== workspaceId || item.cuesheetId !== id)
      throw Error("cuesheet_item_scope");
    const seen = new Set([item.id]);
    let parent = item.parentId;
    while (parent !== null) {
      if (seen.has(parent) || !parents.has(parent))
        throw Error("cuesheet_item_hierarchy");
      seen.add(parent);
      parent = parents.get(parent) ?? null;
    }
  }
  return value;
}
export function checkedProgram<T>(
  value: T,
  workspaceId: string,
  id?: string,
): T {
  const p = programRecordSchema.safeParse(value);
  if (
    !p.success ||
    p.data.workspaceId !== workspaceId ||
    (id !== undefined && p.data.id !== id)
  )
    throw Error("program_record_integrity");
  return value;
}
export function checkedProgramResult<T>(
  value: T,
  workspaceId: string,
  id: string,
  revision: number,
): T {
  const p = programReceiptResultSchema.safeParse(value);
  if (
    !p.success ||
    p.data.program.workspaceId !== workspaceId ||
    p.data.program.id !== id ||
    p.data.program.revision !== revision
  )
    throw Error("program_result_integrity");
  return value;
}
