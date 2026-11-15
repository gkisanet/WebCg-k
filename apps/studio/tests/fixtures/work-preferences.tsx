import {
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { WhiteboardContent } from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "../../src/components/ui/button";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { WorkspaceApi } from "../../src/connected/context";
import { ResourceTable } from "../../src/connected/library/ResourceTable";
import { usePreferencesState } from "../../src/connected/shell/personal-preferences";
import { WorkPreferencesPage } from "../../src/connected/shell/WorkPreferencesPage";
import { useCuePanels } from "../../src/features/cuesheet/CuePanels";
import { GraphicCanvasWorkspace } from "../../src/features/graphic-editor/GraphicCanvasWorkspace";
import { ProjectList } from "../../src/features/playout/ProjectList";
import { BoardCanvas } from "../../src/features/whiteboards/BoardCanvas";
import { GraphicApi, RequestError } from "../../src/services/api";
import {
  NavigationPageMap,
  NavigationPreferences,
} from "../../src/shell/NavigationPages";
import { pages } from "../../src/shell/navigation-catalog";
import "../../src/style.css";
import "../../src/shell/layouts.css";
import "../../src/features/graphic-editor/graphic-workbench.css";

const search = new URLSearchParams(location.search);
const owner = search.get("owner") ?? "prefs-editor",
  workspace = search.get("workspace") ?? "prefs-space";
const authority = {
  access: { workspaces: [{ id: workspace, canManage: false }] },
};
async function send(
  path: string,
  method = "GET",
  body?: unknown,
  key?: string,
  signal?: AbortSignal,
) {
  const response = await fetch(`/preferences-api${path}`, {
    method,
    signal,
    headers: {
      "content-type": "application/json",
      ...(key ? { "idempotency-key": key } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const result = await response.json();
  if (!response.ok) throw new RequestError(response.status, result.error.code);
  return result;
}
const api = {
  owner,
  workspace,
  base: `/api/v2/workspaces/${workspace}`,
  allowed: () => true,
  session: {
    snapshot: () => authority,
    subscribe: () => () => {},
    refreshAccess: async () => {},
    accessToken: async () => null,
  },
  request: (path: string, options?: { signal?: AbortSignal }) =>
    send(path, "GET", undefined, undefined, options?.signal),
  json: send,
  validAccess: GraphicApi.prototype.validAccess,
} as unknown as GraphicApi;
const rows = Array.from({ length: 26 }, (_, i) => ({
  id: String(i),
  title: `예시 ${i + 1}`,
}));
function Examples() {
  const cue = useCuePanels(`${owner}:${workspace}:fixture-cue`);
  const [board, setBoard] = useState<WhiteboardContent>({
    name: "예시 판서",
    width: 1920,
    height: 1080,
    strokes: [],
  });
  return (
    <div>
      <output aria-label="큐시트 개인 배치">
        {JSON.stringify(cue.layout)}
      </output>
      <ResourceTable
        rows={search.get("empty") === "1" ? [] : rows}
        columns={[{ id: "title", title: "이름", value: (row) => row.title }]}
        rowId={(row) => row.id}
        label="예시"
      />
      <div style={{ height: 440 }}>
        <GraphicCanvasWorkspace
          storageKey={`${owner}:${workspace}:fixture-graphic`}
          animation={<p>예시 애니메이션</p>}
        >
          <p>예시 캔버스</p>
        </GraphicCanvasWorkspace>
      </div>
      <BoardCanvas board={board} change={setBoard} />
      <output aria-label="판서 저장 내용">{JSON.stringify(board)}</output>
    </div>
  );
}
function Fixture() {
  const [view, setView] = useState(search.get("view") ?? "preferences");
  const preferences = usePreferencesState(owner, workspace);
  const navigation = {
    name: "예시 사용자",
    roleLabel: "디자이너",
    available: pages,
    defaultIds: ["cuesheets", "playout"],
    href: (path: string) => ({ to: path }),
    ...preferences,
  };
  return (
    <WorkspaceApi.Provider value={api}>
      <TooltipProvider>
        <div
          className="app-shell"
          data-layout="work"
          data-sidebar-hidden="true"
        >
          <div className="app-column">
            <main className="main-content">
              <nav aria-label="격리 검사 화면">
                {[
                  ["preferences", "개인설정 검사"],
                  ["projects", "프로젝트 생성 검사"],
                  ["examples", "편집 화면 검사"],
                  ["menus", "메뉴 검색 검사"],
                ].map(([id, label]) => (
                  <Button key={id} onClick={() => setView(id ?? "preferences")}>
                    {label}
                  </Button>
                ))}
              </nav>
              {view === "preferences" && (
                <WorkPreferencesPage
                  appearance={
                    <NavigationPreferences
                      {...navigation}
                      identity="#467aff"
                      embedded
                    />
                  }
                />
              )}
              {view === "projects" && <ProjectList api={api} />}
              {view === "examples" && <Examples />}
              {view === "menus" && <NavigationPageMap {...navigation} />}
            </main>
          </div>
        </div>
      </TooltipProvider>
    </WorkspaceApi.Provider>
  );
}
const rootRoute = createRootRoute();
const fixtureRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/work-preferences-fixture/",
  component: Fixture,
});
const router = createRouter({
  routeTree: rootRoute.addChildren([fixtureRoute]),
});
const root = document.getElementById("root");
if (!root) throw Error("Preferences fixture root missing");
createRoot(root).render(<RouterProvider router={router} />);
