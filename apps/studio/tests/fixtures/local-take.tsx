// The real ProjectWorkspace and GraphicApi, with disposable fixture authentication.
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { authoringCapabilities } from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { WorkspaceApi } from "../../src/connected/context";
import { HtmlAssetSource } from "../../src/features/html-editor/HtmlAssetSource";
import { ProjectWorkspace } from "../../src/features/playout/ProjectWorkspace";
import { GraphicApi } from "../../src/services/api";
import type { StudioSession } from "../../src/services/session";
import { WorkHeaderTarget } from "../../src/shell/work-context";
import "../../src/style.css";
import "../../src/shell/layouts.css";
import "../../src/features/playout/playout-pro.css";
import "../../src/features/playout/playout.css";

const params = new URLSearchParams(location.search);
const workspace = params.get("workspace") ?? "";
const projectId = params.get("project") ?? "";
const state = {
  phase: "ready",
  ownerId: "editor",
  access: {
    workspaces: [
      {
        id: workspace,
        canManage: true,
        jobRole: "designer",
        capabilities: [
          ...authoringCapabilities,
          "playout.rehearse",
          "playout.edit",
        ],
      },
    ],
  },
};
const session = {
  snapshot: () => state,
  subscribe: () => () => {},
  accessToken: async () => "fixture-editor",
  accessTokenNow: () => "fixture-editor",
  refreshAccess: async () => {},
} as unknown as StudioSession;
const api = new GraphicApi(session, "editor", workspace);
function Fixture() {
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  return (
    <WorkHeaderTarget.Provider value={header}>
      <div className="app-shell" data-layout="work" data-sidebar-hidden="true">
        <div className="app-column">
          <header className="app-header">
            <div ref={setHeader} style={{ display: "contents" }} />
          </header>
          <main className="main-content">
            <WorkspaceApi.Provider value={api}>
              <HtmlAssetSource api={api}>
                <ProjectWorkspace api={api} id={projectId} />
              </HtmlAssetSource>
            </WorkspaceApi.Provider>
          </main>
        </div>
      </div>
    </WorkHeaderTarget.Provider>
  );
}
const routeTree = createRootRoute({ component: Fixture });
const router = createRouter({ routeTree });
const root = document.getElementById("root");
if (!root) throw Error("missing fixture root");
createRoot(root).render(
  <TooltipProvider>
    <RouterProvider router={router} />
  </TooltipProvider>,
);
