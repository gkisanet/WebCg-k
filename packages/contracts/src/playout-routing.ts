/** Shared by the optional control service and development proxies. No API hop is added. */
export const PLAYOUT_CONTROL_PROXY_PATTERN =
  "^/api/v2/(?:program-output(?:/|\\?|$)|playout-renderer(?:/|\\?|$)|output-clients?(?:/|\\?|$)|workspaces/[^/]+/(?:playout-events(?:\\?|$)|playout-observations(?:/|\\?|$)|output-clients(?:/|\\?|$)|output-projects(?:/|\\?|$)|playout-session-operations(?:/|\\?|$)|playout-projects/[^/]+/(?:program-output|sessions|output-preparations|presence|html-card-states)(?:/|\\?|$)))";
const controlPath = new RegExp(PLAYOUT_CONTROL_PROXY_PATTERN);
export function isPlayoutControlPath(path: string) {
  return controlPath.test(path);
}
export type ApiServiceRole = "all" | "authoring" | "playout";
export function apiServiceRole(value: string | undefined): ApiServiceRole {
  if (value === undefined || value === "all") return "all";
  if (value === "authoring" || value === "playout") return value;
  throw new Error("Invalid API service role");
}
export function serviceAllowsPath(role: ApiServiceRole, path: string) {
  if (role === "all" || path === "/api/v2/session") return true;
  return isPlayoutControlPath(path) === (role === "playout");
}
