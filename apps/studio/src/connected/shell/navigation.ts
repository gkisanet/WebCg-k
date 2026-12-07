import type { JobRole, SessionAccess } from "@webcg/contracts";
import { LayoutGrid } from "lucide-react";
import { tr } from "../../i18n";
import {
  type PageDef,
  pages,
  type Role,
  roleHomes,
} from "../../shell/navigation-catalog";

export type WorkspaceMembership = SessionAccess["workspaces"][number];
export function productRole(job?: JobRole): Role | null {
  switch (job) {
    case "reporter":
      return "editorial";
    case "producer":
      return "production";
    case "designer":
      return "design";
    case "operator":
      return "playout";
    case "engineer":
      return "technical";
    default:
      return null;
  }
}
export function productHome(job?: JobRole) {
  const role = productRole(job);
  return role
    ? roleHomes[role]
    : {
        title: "함께 방송을 준비합니다.",
        sub: "내 작업과 작업공간의 소식을 확인하세요.",
        primary: "all-pages",
        get label() {
          return tr("전체 메뉴 보기");
        },
        icon: LayoutGrid,
      };
}
const operational = new Set([
  "datasources",
  "ai-settings",
  "ai-models",
  "api-keys",
  "devices",
  "diagnostics",
  "installations",
  "mobile",
]);
export function canOpenPage(page: PageDef, membership?: WorkspaceMembership) {
  if (!membership?.capabilities.includes("draft.read")) return false;
  if (page.id === "archive")
    return membership.capabilities.some((c) =>
      [
        "draft.edit",
        "cuesheet.edit",
        "playout.edit",
        "asset.upload",
        "font.register",
      ].includes(c),
    );
  if (["ai-settings", "ai-models", "api-keys"].includes(page.id))
    return membership.canManage === true;
  if (page.id === "members") return membership.canManage === true;
  if (
    page.id === "devices" &&
    membership.capabilities.includes("playout.rehearse")
  )
    return true;
  if (["images", "fonts"].includes(page.id))
    return membership.capabilities.includes("asset.use");
  // These pages currently expose only their approved preparation state, not
  // operational data or controls. Job presets do not authorize operations.
  if (operational.has(page.id)) {
    const role = productRole(membership.jobRole);
    return role !== null && page.roles.includes(role);
  }
  return true;
}
export const availablePages = (membership?: WorkspaceMembership) =>
  pages.filter((page) => canOpenPage(page, membership));
export function defaultPageIds(membership?: WorkspaceMembership) {
  const role = productRole(membership?.jobRole);
  return availablePages(membership)
    .filter(
      (page) =>
        ["dashboard", "communication"].includes(page.id) ||
        (page.id === "members" && membership?.canManage) ||
        (role !== null && page.primary.includes(role)),
    )
    .map((page) => page.id);
}
export const connectedPageIds = new Set([
  "ai-settings",
  "ai-models",
  "api-keys",
  "archive",
  "dashboard",
  "communication",
  "cuesheets",
  "live-studio",
  "show-builder",
  "playout",
  "preferences",
  "workspaces",
  "all-pages",
  "devices",
]);
export { identityColor, identityColors } from "../../shell/role-theme";
