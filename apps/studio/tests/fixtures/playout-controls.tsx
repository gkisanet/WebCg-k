import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { PlayoutProject } from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "../../src/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../src/components/ui/dialog";
import { ExecutionControls } from "../../src/features/playout/ExecutionControls";
import {
  defaultLayout,
  type WorkspaceLayout,
} from "../../src/features/playout/layout";
import { PlayoutAlertBand } from "../../src/features/playout/PlayoutAlertBand";
import { usePlayoutExecution } from "../../src/features/playout/usePlayoutExecution";
import { ViewSettings } from "../../src/features/playout/ViewSettings";
import { type GraphicApi, RequestError } from "../../src/services/api";
import { WorkSettingsFrame } from "../../src/shell/WorkSettingsFrame";
import {
  useWorkSettingsSections,
  WorkSettingsTarget,
} from "../../src/shell/work-context";
import "../../src/style.css";
import "../../src/features/playout/playout-pro.css";
import "../../src/features/playout/playout.css";

declare global {
  interface Window {
    playoutControlProject: PlayoutProject;
    playoutControlExecution: ReturnType<typeof usePlayoutExecution>;
  }
}
const project = window.playoutControlProject;
const authority = {
  access: { workspaces: [{ id: project.workspaceId, canManage: false }] },
};
async function send(
  path: string,
  method = "GET",
  body?: unknown,
  key?: string,
  signal?: AbortSignal,
) {
  const response = await fetch(`/control-api${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      ...(key ? { "idempotency-key": key } : {}),
    },
    signal,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = await response.json();
  if (!response.ok) throw new RequestError(response.status, data.error.code);
  return data;
}
const api = {
  owner: "editor",
  workspace: project.workspaceId,
  allowed: () => true,
  // This fixture covers controls; authenticated event delivery has API coverage.
  watchPlayout: async () => {},
  session: { snapshot: () => authority, subscribe: () => () => {} },
  request: (path: string) => send(path),
  json: (
    path: string,
    method: string,
    body: unknown,
    key?: string,
    signal?: AbortSignal,
  ) => send(path, method, body, key, signal),
} as unknown as GraphicApi;
function Fixture() {
  const execution = usePlayoutExecution(api, project);
  window.playoutControlExecution = execution;
  const navigation = useWorkSettingsSections();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const [layout, setLayout] = useState(defaultLayout);
  const [saved, setSaved] = useState<
    Array<{ name: string; layout: WorkspaceLayout }>
  >([]);
  const [theme, setTheme] = useState<"light" | "dark">("dark");
  return (
    <WorkSettingsTarget.Provider value={{ ...navigation, target, open }}>
      <main className="playout-workspace" style={{ padding: 24 }}>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button variant="ghost">작업 설정</Button>
          </DialogTrigger>
          <DialogContent className="work-settings-dialog">
            <DialogHeader>
              <DialogTitle>작업 설정</DialogTitle>
              <DialogDescription>예시 화면 · 현재 작업 설정</DialogDescription>
            </DialogHeader>
            <WorkSettingsFrame
              {...navigation}
              onTarget={setTarget}
              theme={theme}
              setTheme={setTheme}
            />
          </DialogContent>
        </Dialog>
        <ViewSettings
          value={layout}
          change={setLayout}
          saved={saved}
          save={(name) =>
            setSaved((old) => [
              ...old,
              { name, layout: structuredClone(layout) },
            ])
          }
          notice=""
          openPanel={(id) =>
            setLayout((old) => ({
              ...old,
              panels: { ...old.panels, [id]: "right" },
            }))
          }
          refresh={() => {}}
          refreshDisabled={false}
        />
        <h1>청주 뉴스 9 · 예시 화면</h1>
        <header>
          <ExecutionControls
            execution={execution}
            project={project}
            hasDraft={false}
            section="header"
            sequenceId={project.sequences[0]?.id ?? "sequence-missing"}
            selectedBlockId={null}
          />
          <ExecutionControls
            execution={execution}
            project={project}
            hasDraft={false}
            section="dashboard"
            sequenceId={project.sequences[0]?.id ?? "sequence-missing"}
            selectedBlockId={null}
          />
        </header>
        <PlayoutAlertBand
          overlay={false}
          messages={[execution.error]}
          actions={
            <Button onClick={() => void execution.refresh()}>
              연결 다시 확인
            </Button>
          }
        />
        <p>타임라인 · 리허설과 본방에서 같은 방송 순서를 사용합니다.</p>
      </main>
    </WorkSettingsTarget.Provider>
  );
}
const routeTree = createRootRoute({ component: Fixture });
const router = createRouter({ routeTree });
const root = document.getElementById("root");
if (!root) throw Error("Fixture root missing");
createRoot(root).render(<RouterProvider router={router} />);
