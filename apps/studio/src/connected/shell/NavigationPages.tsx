import { Link } from "@tanstack/react-router";
import { jobRoleLabels } from "@webcg/contracts";
import { useSyncExternalStore } from "react";
import { tr, useLocale } from "../../i18n";
import {
  NavigationPageMap,
  NavigationPreferences,
} from "../../shell/NavigationPages";
import { pages } from "../../shell/navigation-catalog";
import { Onboarding } from "../auth/Onboarding";
import { useWorkspaceApi } from "../context";
import { availablePages, defaultPageIds, identityColor } from "./navigation";
import { usePersonalPreferences } from "./personal-preferences";
import { WorkPreferencesPage } from "./WorkPreferencesPage";

function useNavigationProps() {
  const api = useWorkspaceApi();
  const state = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const membership = state.access?.workspaces.find(
    (w) => w.id === api.workspace,
  );
  return {
    name: state.accountLabel ?? api.owner,
    roleLabel: jobRoleLabels[membership?.jobRole ?? "other"],
    identity: identityColor(membership?.jobRole),
    available: availablePages(membership),
    defaultIds: defaultPageIds(membership),
    ...usePersonalPreferences(),
    href: (path: string) => ({
      to: path,
      search: { workspace: api.workspace },
    }),
  };
}
export function PreferencesPage() {
  useLocale();
  return (
    <WorkPreferencesPage
      appearance={<NavigationPreferences {...useNavigationProps()} embedded />}
    />
  );
}
export function PageMap() {
  useLocale();
  return <NavigationPageMap {...useNavigationProps()} />;
}
export function WorkspacePage() {
  useLocale();
  const api = useWorkspaceApi();
  const state = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <h1>{tr("작업공간 및 직종 설정")}</h1>
          <p>
            {tr(
              "작업공간을 전환하거나 내 직종, 팀 초대, 계정 상태를 관리합니다.",
            )}
          </p>
        </div>
      </div>
      <Onboarding
        variant="settings"
        activeWorkspaceId={api.workspace}
        session={api.session}
        owner={api.owner}
        access={state.access}
        accountLabel={state.accountLabel}
      />
    </section>
  );
}
export function PendingPage({ title }: { title: string }) {
  useLocale();
  const api = useWorkspaceApi();
  const group = pages.find((page) => page.title === title)?.group;
  return (
    <section className="page">
      <div className="page-heading">
        <div>
          {group && <div className="eyebrow">{tr(group)}</div>}
          <h1>{title}</h1>
        </div>
      </div>
      <section className="panel connected-empty" role="status">
        <p>
          {tr("{{value0}} 기능은 실제 서버 연결을 준비 중입니다.", {
            value0: title,
          })}
        </p>
        {title === "구성원·권한" && (
          <Link to="/workspaces/" search={{ workspace: api.workspace }}>
            {tr("공간·초대 관리")}
          </Link>
        )}
      </section>
    </section>
  );
}
