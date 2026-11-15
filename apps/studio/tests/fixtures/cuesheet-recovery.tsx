import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { WorkspaceApi } from "../../src/connected/context";
import { CuesheetWorkspace } from "../../src/connected/cuesheet/CuesheetWorkspace";
import { GraphicApi, RequestError } from "../../src/services/api";
import "../../src/style.css";
import "../../src/features/cuesheet/cues.css";
import "../../src/features/cuesheet/cue-workspace.css";
import "../../src/features/cuesheet/cue-compact.css";

const authority = {
  phase: "ready",
  access: { workspaces: [{ id: "recovery-space", canManage: false }] },
};
async function send(path: string, options?: { signal?: AbortSignal }) {
  const response = await fetch(`/cue-recovery-api${path}`, {
    signal: options?.signal,
  });
  const data = await response.json();
  if (!response.ok) throw new RequestError(response.status, data.error.code);
  return data;
}
const api = {
  owner: "recovery-editor",
  workspace: "recovery-space",
  base: "/cue-recovery-api",
  allowed: () => true,
  validAccess: GraphicApi.prototype.validAccess,
  session: {
    snapshot: () => authority,
    subscribe: () => () => {},
    refreshAccess: async () => {},
    accessToken: async () => null,
  },
  request: send,
  cuesheetPlayoutStatus: (id: string) =>
    send(`/cuesheets/${id}/playout-status`),
} as unknown as GraphicApi;
const rootRoute = createRootRoute({
  component: () => (
    <WorkspaceApi.Provider value={api}>
      <TooltipProvider>
        <Outlet />
      </TooltipProvider>
    </WorkspaceApi.Provider>
  ),
});
const cue = createRoute({
  getParentRoute: () => rootRoute,
  path: "/cuesheets/$cueId",
  component: CuesheetWorkspace,
});
const router = createRouter({ routeTree: rootRoute.addChildren([cue]) });
const root = document.getElementById("root");
if (!root) throw Error("Missing recovery fixture root");
createRoot(root).render(<RouterProvider router={router} />);
