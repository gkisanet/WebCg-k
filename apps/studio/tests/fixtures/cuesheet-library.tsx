/** Product library with isolated API responses; no account or cuesheet writes. */
import {
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { type CSSProperties, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { CuesheetLibrary } from "../../src/connected/cuesheet/CuesheetLibrary";
import { CuePanelSeparator } from "../../src/features/cuesheet/CuePanels";
import {
  type CuesheetRecord,
  type GraphicApi,
  RequestError,
} from "../../src/services/api";
import "../../src/style.css";
import "../../src/shell/layouts.css";
import "../../src/connected/connected.css";
import "../../src/features/cuesheet/cue-compact.css";
import "../../src/features/cuesheet/cue-workspace.css";
import "../../src/connected/cuesheet/cuesheet-text.css";

declare global {
  interface Window {
    cuesheetLibraryFixture: { record: CuesheetRecord; readonly: boolean };
  }
}
const { record, readonly } = window.cuesheetLibraryFixture;
const authority = {
  access: {
    workspaces: [{ id: record.cuesheet.workspaceId, canManage: false }],
  },
};
const api = {
  owner: "library-editor",
  workspace: record.cuesheet.workspaceId,
  allowed: () => true,
  session: { snapshot: () => authority, subscribe: () => () => {} },
  request: async (path: string, options?: RequestInit) => {
    const response = await fetch(`/library-api${path}`, options);
    const data = await response.json();
    if (!response.ok) throw new RequestError(response.status, data.error.code);
    return data;
  },
} as unknown as GraphicApi;

function Fixture() {
  const group = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(240);
  const [target, setTarget] = useState<string | undefined>(
    "현장 연결 · 아주 긴 섹션 이름으로 말줄임 확인",
  );
  const [chosen, setChosen] = useState("");
  return (
    <div className="app-shell" data-layout="work" data-sidebar-hidden="true">
      <div className="app-column">
        <header className="app-header">
          큐시트 라이브러리 · 격리된 예시 화면
        </header>
        <main className="main-content">
          <div className="cue-workspace connected-cue-workspace cue-compact-workspace">
            <div
              className="cue-work-panels"
              ref={group}
              style={
                {
                  "--cue-columns": `${width}px 8px minmax(260px, 1fr) 8px 320px`,
                } as CSSProperties
              }
            >
              <CuesheetLibrary
                api={api}
                programId={record.cuesheet.programId}
                target={target}
                disabled={readonly}
                record={record}
                sectionId="section"
                insertBundle={async () => false}
                choose={(value) =>
                  setChosen(`원본:${value.graphicId}@${value.revision}`)
                }
                chooseHtml={(value) =>
                  setChosen(`HTML:${value.id}@${value.revision}`)
                }
              />
              <CuePanelSeparator
                side="library"
                group={group}
                value={width}
                onChange={setWidth}
              />
              <section className="panel cue-work-tree" aria-label="큐시트 구성">
                <header>
                  <h2>큐시트 구성</h2>
                </header>
                <div style={{ padding: 16, display: "grid", gap: 20 }}>
                  <label
                    style={{ display: "flex", gap: 8, alignItems: "center" }}
                  >
                    <input
                      type="checkbox"
                      checked={!!target}
                      onChange={(e) =>
                        setTarget(e.target.checked ? "현장 연결" : undefined)
                      }
                    />
                    대상 섹션 선택
                  </label>
                  <label style={{ display: "grid", gap: 8 }}>
                    미저장 문구
                    <textarea
                      aria-label="미저장 문구"
                      defaultValue="편집 중인 방송 문구"
                    />
                  </label>
                </div>
              </section>
              <div />
              <section
                className="panel cue-work-inspector"
                aria-label="선택 항목 상세"
              >
                <header>
                  <h2>선택 항목 상세</h2>
                </header>
                <output aria-label="미리보기 선택" style={{ padding: 16 }}>
                  {chosen || "라이브러리에서 미리보기·담기를 선택하세요."}
                </output>
              </section>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
const router = createRouter({
  routeTree: createRootRoute({ component: Fixture }),
});
const root = document.getElementById("root");
if (!root) throw Error("Missing library fixture root");
createRoot(root).render(
  <TooltipProvider>
    <RouterProvider router={router} />
  </TooltipProvider>,
);
