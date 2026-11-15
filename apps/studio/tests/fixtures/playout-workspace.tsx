import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { PlayoutProject } from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { UsageGuideButton } from "../../src/components/UsageGuide";
import { Button } from "../../src/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../src/components/ui/dialog";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { WorkspaceApi } from "../../src/connected/context";
import { usageGuideFor } from "../../src/connected/shell/usage-guides";
import { HtmlAssetSource } from "../../src/features/html-editor/HtmlAssetSource";
import { ProjectWorkspace } from "../../src/features/playout/ProjectWorkspace";
import { GraphicApi, RequestError } from "../../src/services/api";
import { WorkSettingsFrame } from "../../src/shell/WorkSettingsFrame";
import {
  useWorkSettingsSections,
  WorkHeaderTarget,
  WorkNotificationTarget,
  WorkSettingsTarget,
} from "../../src/shell/work-context";
import "../../src/style.css";
import "../../src/shell/layouts.css";
import "../../src/features/playout/playout.css";
import "../../src/features/playout/playout-pro.css";

declare global {
  interface Window {
    playoutWorkspaceFixture: {
      project: PlayoutProject;
      canEdit: boolean;
      eligible: boolean;
    };
  }
}
const { project, canEdit, eligible } = window.playoutWorkspaceFixture;
const guide = usageGuideFor(`/playout/${project.id}`);
if (!guide) throw Error("Missing playout guide");
const authority = {
  access: { workspaces: [{ id: project.workspaceId, canManage: false }] },
};
async function send(
  path: string,
  method = "GET",
  body?: unknown,
  key?: string,
  signal?: AbortSignal,
  read?: (response: Response) => Promise<unknown>,
) {
  const response = await fetch(`/workspace-api${path}`, {
    method,
    signal,
    headers: {
      "content-type": "application/json",
      ...(key ? { "idempotency-key": key } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (response.ok && read) return read(response);
  const data = await response.json();
  if (!response.ok) throw new RequestError(response.status, data.error.code);
  return data;
}
const api = {
  owner: "editor",
  base: `/api/v2/workspaces/${project.workspaceId}`,
  workspace: project.workspaceId,
  validAccess: GraphicApi.prototype.validAccess,
  asset: GraphicApi.prototype.asset,
  allowed: (capability?: string) =>
    capability === "playout.edit"
      ? canEdit
      : capability === "playout.rehearse"
        ? eligible
        : true,
  watchPlayout: async () => {},
  session: {
    snapshot: () => authority,
    subscribe: () => () => {},
    accessToken: async () => null,
  },
  request: (
    path: string,
    options?: { signal?: AbortSignal },
    read?: (response: Response) => Promise<unknown>,
  ) => send(path, "GET", undefined, undefined, options?.signal, read),
  json: send,
  playoutMonitorList: (outlet: string) =>
    send(`/playout-observations?outlet=${outlet}`),
  playoutMonitorDetail: (sessionId: string) =>
    send(`/playout-observations/${encodeURIComponent(sessionId)}`),
  playoutSourceReview: (id: string, sequenceId: string, signal?: AbortSignal) =>
    send(
      `/playout-projects/${id}/source-review?sequenceId=${sequenceId}`,
      "GET",
      undefined,
      undefined,
      signal,
    ),
} as unknown as GraphicApi;

function Fixture() {
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  const [notification, setNotification] = useState<HTMLDivElement | null>(null);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  const navigation = useWorkSettingsSections();
  return (
    <WorkHeaderTarget.Provider value={header}>
      <WorkNotificationTarget.Provider value={notification}>
        <WorkSettingsTarget.Provider value={{ ...navigation, target, open }}>
          <div
            className="app-shell"
            data-layout="work"
            data-sidebar-hidden="true"
          >
            <div className="app-column">
              <header className="app-header">
                <div ref={setHeader} style={{ display: "contents" }} />
                <Button variant="ghost" onClick={() => setOpen(true)}>
                  작업 설정
                </Button>
                {guide && <UsageGuideButton guide={guide} />}
                <div ref={setNotification} />
              </header>
              <main className="main-content">
                <WorkspaceApi.Provider value={api}>
                  <HtmlAssetSource api={api}>
                    <ProjectWorkspace api={api} id={project.id} />
                  </HtmlAssetSource>
                </WorkspaceApi.Provider>
              </main>
            </div>
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="work-settings-dialog">
              <DialogHeader>
                <DialogTitle>작업 설정</DialogTitle>
                <DialogDescription>
                  격리된 송출 작업 화면 검사
                </DialogDescription>
              </DialogHeader>
              <WorkSettingsFrame
                {...navigation}
                onTarget={setTarget}
                theme={theme}
                setTheme={setTheme}
              />
            </DialogContent>
          </Dialog>
        </WorkSettingsTarget.Provider>
      </WorkNotificationTarget.Provider>
    </WorkHeaderTarget.Provider>
  );
}
const routeTree = createRootRoute({ component: Fixture });
const router = createRouter({ routeTree });
const root = document.getElementById("root");
if (!root) throw Error("Workspace fixture root missing");
createRoot(root).render(
  <TooltipProvider>
    <RouterProvider router={router} />
  </TooltipProvider>,
);
