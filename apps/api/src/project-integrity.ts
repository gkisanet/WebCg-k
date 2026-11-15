import {
  projectResultSchema,
  storedPlayoutProjectSchema,
} from "@webcg/contracts";

export function checkedStoredProject(
  value: unknown,
  workspaceId: string,
  id: string,
  revision: number,
) {
  const parsed = storedPlayoutProjectSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.workspaceId !== workspaceId ||
    parsed.data.id !== id ||
    parsed.data.revision !== revision
  )
    throw Error("project_storage_integrity");
  return parsed.data;
}
export function checkedProjectResult<T>(
  value: T,
  workspaceId: string,
  id: string,
  revision: number,
) {
  const parsed = projectResultSchema.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.project.workspaceId !== workspaceId ||
    parsed.data.project.id !== id ||
    parsed.data.project.revision !== revision
  )
    throw Error("project_result_integrity");
  if (
    parsed.data.timelineChange &&
    !parsed.data.project.sequences.some(
      (s) => s.id === parsed.data.timelineChange?.sequenceId,
    )
  )
    throw Error("project_change_integrity");
  return value;
}
