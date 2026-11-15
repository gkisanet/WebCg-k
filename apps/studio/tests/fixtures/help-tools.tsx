import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { Whiteboard, WhiteboardLive } from "@webcg/contracts";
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
import { CuesheetAiDraft } from "../../src/connected/cuesheet/CuesheetAiDraft";
import { CuesheetDataPage } from "../../src/connected/cuesheet/CuesheetExchange";
import { usageGuideFor } from "../../src/connected/shell/usage-guides";
import { WhiteboardPanel } from "../../src/features/whiteboards/WhiteboardPanel";
import type { GraphicApi } from "../../src/services/api";
import { WorkSettingsFrame } from "../../src/shell/WorkSettingsFrame";
import {
  useWorkSettingsSections,
  WorkHeaderTarget,
  WorkSettingsTarget,
} from "../../src/shell/work-context";
import "../../src/style.css";
import "../../src/shell/layouts.css";

const board: Whiteboard = {
  id: "10000000-0000-4000-8000-000000000001",
  workspaceId: "guide-fixture",
  revision: 1,
  content: {
    name: "주간 경제 해설",
    width: 1920,
    height: 1080,
    strokes: [
      {
        id: "10000000-0000-4000-8000-000000000002",
        tool: "pen",
        color: "#facc15",
        width: 9,
        points: [
          { x: 260, y: 780, pressure: 0.5 },
          { x: 680, y: 550, pressure: 0.5 },
          { x: 1080, y: 650, pressure: 0.5 },
          { x: 1580, y: 280, pressure: 0.5 },
        ],
      },
    ],
  },
};
let live: WhiteboardLive = {
  id: board.id,
  workspaceId: board.workspaceId,
  version: "fixture",
  storedRevision: 1,
  active: false,
  writer: null,
  generation: null,
  sequence: 0,
  expiresAtMs: 0,
  content: board.content,
};
const snapshot = {
  access: { workspaces: [{ id: board.workspaceId, canManage: true }] },
};
// In-memory only. Every unexpected call fails rather than reaching a server or AI.
const api = {
  owner: "guide-editor",
  workspace: board.workspaceId,
  allowed: () => true,
  session: {
    subscribe: () => () => {},
    snapshot: () => snapshot,
    accessToken: async () => null,
  },
  request: async (path: string) => {
    const resource = path.split("?")[0] ?? path;
    if (resource === "/whiteboards")
      return {
        items: [
          { id: board.id, name: board.content.name, revision: board.revision },
        ],
        nextCursor: null,
      };
    if (resource === `/whiteboards/${board.id}`) return structuredClone(board);
    if (resource === `/whiteboards/${board.id}/live`)
      return structuredClone(live);
    if (resource === "/ai/config")
      return {
        enabled: true,
        defaultModelId: "guide",
        models: [{ id: "guide", label: "로컬 예시", configured: true }],
      };
    if (["/programs", "/publications", "/html-publications"].includes(resource))
      return { items: [], nextCursor: null };
    throw Error(`Unexpected help fixture read: ${path}`);
  },
  json: async (path: string, method: string, body: Record<string, unknown>) => {
    if (path !== `/whiteboards/${board.id}/live` || method !== "PUT")
      throw Error(`Unexpected help fixture write: ${path}`);
    if (body.kind === "claim")
      live = {
        ...live,
        active: true,
        writer: { actorId: "guide-editor", editorId: String(body.editorId) },
        generation: String(body.generation),
        content: board.content,
        sequence: 1,
        expiresAtMs: Date.now() + 10000,
      };
    else if (body.kind === "release")
      live = { ...live, active: false, writer: null, generation: null };
    else if (body.kind !== "update")
      throw Error("Unexpected whiteboard operation");
    return structuredClone(live);
  },
} as unknown as GraphicApi;

function Fixture() {
  const page = new URLSearchParams(location.search).get("page") ?? "whiteboard";
  const path = page === "whiteboard" ? "/whiteboards" : `/tools/${page}s`;
  const guide = usageGuideFor(path);
  if (!guide) throw Error(`Missing guide: ${path}`);
  const [header, setHeader] = useState<HTMLDivElement | null>(null),
    [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false),
    [theme, setTheme] = useState<"light" | "dark">("dark");
  const navigation = useWorkSettingsSections();
  return (
    <WorkspaceApi.Provider value={api}>
      <TooltipProvider>
        <WorkHeaderTarget.Provider value={header}>
          <WorkSettingsTarget.Provider value={{ ...navigation, target, open }}>
            <div
              className="app-shell"
              data-layout={page === "ai-cuesheet" ? "work" : "management"}
              data-sidebar-hidden="true"
            >
              <div className="app-column">
                <header className="app-header">
                  <div ref={setHeader} style={{ display: "contents" }} />
                  <div className="header-tools">
                    <span className="mock-badge">예시 화면</span>
                    <Button variant="ghost" onClick={() => setOpen(true)}>
                      작업 설정
                    </Button>
                    <UsageGuideButton guide={guide} />
                  </div>
                </header>
                <main className="main-content">
                  {page === "whiteboard" ? (
                    <WhiteboardPanel api={api} list />
                  ) : page === "ai-cuesheet" ? (
                    <CuesheetAiDraft />
                  ) : (
                    <CuesheetDataPage />
                  )}
                </main>
              </div>
            </div>
            <Dialog open={open} onOpenChange={setOpen}>
              <DialogContent className="work-settings-dialog">
                <DialogHeader>
                  <DialogTitle>작업 설정</DialogTitle>
                  <DialogDescription>로컬 예시 설정</DialogDescription>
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
        </WorkHeaderTarget.Provider>
      </TooltipProvider>
    </WorkspaceApi.Provider>
  );
}
const rootRoute = createRootRoute({ component: Fixture });
const router = createRouter({ routeTree: rootRoute });
const root = document.getElementById("root");
if (root) createRoot(root).render(<RouterProvider router={router} />);
