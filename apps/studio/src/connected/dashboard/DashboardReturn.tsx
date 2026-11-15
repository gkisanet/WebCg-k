import { Link, useLocation } from "@tanstack/react-router";
import { ArrowLeft } from "lucide-react";
import { tr, useLocale } from "../../i18n";
import { useWorkspaceApi } from "../context";

/** Carry the approved home return context through a resource's existing list link. */
export function useDashboardOrigin() {
  const search = useLocation({ select: (location) => location.searchStr });
  return new URLSearchParams(search).get("fromDashboard");
}
export function DashboardReturn() {
  useLocale();
  const api = useWorkspaceApi();
  const fromDashboard = useDashboardOrigin();
  return fromDashboard ? (
    <Link
      className="quiet-link"
      to="/dashboard/"
      search={{ workspace: api.workspace, item: fromDashboard }}
    >
      <ArrowLeft size={14} />
      {tr("대시보드로 돌아가기")}
    </Link>
  ) : null;
}
