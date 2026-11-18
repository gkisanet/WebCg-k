import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { WorkspaceApi } from "../../src/connected/context";
import { useCuesheetPreparation } from "../../src/connected/cuesheet/useCuesheetPreparation";
import { Cuesheets } from "../../src/connected/shell/Pages";
import {
  type CuesheetRecord,
  type GraphicApi,
  RequestError,
} from "../../src/services/api";
import type { SessionState } from "../../src/services/session";
import "../../src/style.css";

let authority = {
  phase: "ready",
  ownerId: "preparation-editor",
  access: {
    workspaces: [
      {
        id: "preparation-space",
        capabilities: ["draft.read"],
        canManage: false,
      },
    ],
  },
} as SessionState;
const listeners = new Set<() => void>();
const session = {
  snapshot: () => authority,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  refreshAccess: async () => {},
  accessToken: async () => null,
};
const requests: Array<{ id: string; at: number; aborted: boolean }> = [];
const api = {
  owner: "preparation-editor",
  workspace: "preparation-space",
  base: "/preparation-api",
  allowed: (cap = "draft.read") =>
    authority.phase === "ready" && cap === "draft.read",
  session,
  request: async (path: string, init: RequestInit = {}) => {
    const request = { id: path, at: performance.now(), aborted: false };
    requests.push(request);
    init.signal?.addEventListener(
      "abort",
      () => {
        request.aborted = true;
      },
      { once: true },
    );
    const response = await fetch(`/preparation-api${path}`, init);
    if (!response.ok) throw new RequestError(response.status, "fixture");
    return response.json();
  },
} as unknown as GraphicApi;
function Probe() {
  const [revision, setRevision] = useState(1);
  const [copy, setCopy] = useState(0);
  const draft: CuesheetRecord = {
    cuesheet: {
      schemaVersion: 1,
      workspaceId: api.workspace,
      id: "cue-00",
      revision,
      title: "probe",
      airDate: null,
      programId: null,
    },
    items: [],
  };
  const receipts = useCuesheetPreparation(api, [draft.cuesheet.id], draft);
  return (
    <>
      <button type="button" onClick={() => setCopy(copy + 1)}>
        동일 문서 다시 렌더 {copy}
      </button>
      <button type="button" onClick={() => setRevision(revision + 1)}>
        문서 수정
      </button>
      <button
        type="button"
        onClick={() => {
          authority = { ...authority, phase: "reauth" };
          for (const listener of listeners) listener();
        }}
      >
        권한 회수
      </button>
      {[...receipts].map(([id, r]) => (
        <output key={id} data-cue={id}>
          {r.status} · {r.total}
        </output>
      ))}
    </>
  );
}
const root = document.getElementById("root");
if (!root) throw Error("Missing preparation fixture root");
const app = createRoot(root);
function mountList() {
  const rootRoute = createRootRoute({
    component: () => (
      <WorkspaceApi.Provider value={api}>
        <TooltipProvider>
          <Outlet />
        </TooltipProvider>
      </WorkspaceApi.Provider>
    ),
  });
  const list = createRoute({
    getParentRoute: () => rootRoute,
    path: "/cuesheets/",
    component: Cuesheets,
  });
  const router = createRouter({ routeTree: rootRoute.addChildren([list]) });
  app.render(<RouterProvider router={router} />);
}
const harness = {
  requests,
  probe: () => {
    app.render(<Probe />);
  },
};
declare global {
  interface Window {
    preparationHarness: typeof harness;
  }
}
window.preparationHarness = harness;
if (new URLSearchParams(location.search).has("probe")) harness.probe();
else mountList();
