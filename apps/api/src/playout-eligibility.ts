import { automaticPlayoutJobRoles } from "@webcg/contracts";

/** Trusted SQL aliases only; never interpolate request values here. */
export function playoutEligibilitySql(alias = "") {
  if (alias && !/^[a-z][a-z0-9_]*$/.test(alias))
    throw new Error("invalid_membership_alias");
  const prefix = alias ? `${alias}.` : "";
  const roles = automaticPlayoutJobRoles.map((role) => `'${role}'`).join(",");
  return `('draft.read'=ANY(${prefix}capabilities) AND ('playout.rehearse'=ANY(${prefix}capabilities) OR ${prefix}job_role IN (${roles})))`;
}

export function effectiveCapabilitiesSql(alias = "") {
  const eligible = playoutEligibilitySql(alias);
  const column = `${alias ? `${alias}.` : ""}capabilities`;
  const prefix = alias ? `${alias}.` : "";
  return `(CASE WHEN ${prefix}revoked_at IS NOT NULL OR NOT EXISTS(SELECT 1 FROM v2_authoring.workspaces access_workspace WHERE access_workspace.id=${prefix}workspace_id AND access_workspace.lifecycle_state='active') THEN '{}'::text[] WHEN ${eligible} AND NOT ('playout.rehearse'=ANY(${column})) THEN array_append(${column},'playout.rehearse') ELSE ${column} END)`;
}
