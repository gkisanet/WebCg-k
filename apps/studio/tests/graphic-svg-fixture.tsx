import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { TooltipProvider } from "../src/components/ui/tooltip";
import {
  type GraphicWorkbenchRecord,
  GraphicWorkbenchSurface,
} from "../src/features/graphic-editor/GraphicWorkbenchSurface";
import { createGraphicDocument } from "../src/features/graphic-editor/graphic-document";
import {
  referenceSvgAi,
  type SvgAiTransport,
} from "../src/features/graphic-editor/graphic-svg";
import { createGrid } from "../src/features/grid/grid-model";
import { WorkHeaderTarget } from "../src/shell/work-context";
import "../src/style.css";
import "../src/features/graphic-editor/graphic-workbench.css";
import "../src/features/graphic-editor/graphic-workspace.css";

const options = new URLSearchParams(location.search);
const transport: SvgAiTransport = {
  ...referenceSvgAi,
  config: async (signal) =>
    options.has("disabled")
      ? { enabled: false, defaultModelId: "", models: [] }
      : referenceSvgAi.config(signal),
  generate: options.has("network")
    ? async (input, signal) => {
        const response = await fetch("/__svg_fixture/generate", {
          method: "POST",
          body: JSON.stringify(input),
          signal,
        });
        if (!response.ok)
          throw Error("검증용 생성 실패. 이전 시안은 유지됩니다.");
        return response.json();
      }
    : referenceSvgAi.generate,
};
function Fixture() {
  const [header, setHeader] = useState<HTMLDivElement | null>(null),
    [active, setActive] = useState("one");
  const [records, setRecords] = useState<GraphicWorkbenchRecord[]>(
    ["one", "two"].map((id, i) => ({
      id,
      title: i ? "두 번째 그래픽" : "첫 번째 그래픽",
      variant: 0,
      publications: [],
      document: createGraphicDocument("empty"),
    })),
  );
  const graphic = records.find((record) => record.id === active);
  if (!graphic) throw Error("Missing SVG fixture");
  return (
    <TooltipProvider>
      <div ref={setHeader} />
      <nav aria-label="검사 원본">
        {records.map((record) => (
          <button
            key={record.id}
            type="button"
            onClick={() => setActive(record.id)}
          >
            {record.title} 열기
          </button>
        ))}
      </nav>
      <output data-testid="saved-svg-document" style={{ display: "none" }}>
        {JSON.stringify(graphic.document)}
      </output>
      <WorkHeaderTarget.Provider value={header}>
        <GraphicWorkbenchSurface
          parents={[]}
          graphic={graphic}
          identity="svg-fixture"
          initialPreview="draft"
          initialMapping={false}
          canDesign={!options.has("readonly")}
          grids={[
            {
              id: "lower",
              title: "하단 자막 그리드",
              grid: createGrid("lower"),
            },
            { id: "four", title: "4분할 그리드", grid: createGrid("four") },
          ]}
          imageAssets={[]}
          ImageDialog={() => null}
          mapping={null}
          motionEnabled
          svgAi={transport}
          labels={{
            save: "저장",
            saved: "저장했습니다.",
            published: "게시했습니다.",
            footer: "검사",
            conflict: "다른 저장본",
          }}
          onSave={(next) =>
            setRecords((current) =>
              current.map((record) =>
                record.id === active
                  ? { ...record, ...structuredClone(next) }
                  : record,
              ),
            )
          }
          onPublish={() => {}}
        />
      </WorkHeaderTarget.Provider>
    </TooltipProvider>
  );
}
const root = createRootRoute();
const route = createRoute({
  getParentRoute: () => root,
  path: "/graphic-svg-fixture",
  component: Fixture,
});
const router = createRouter({
  routeTree: root.addChildren([route]),
  history: createBrowserHistory(),
});
const host = document.getElementById("root");
if (!host) throw Error("Missing root");
createRoot(host).render(<RouterProvider router={router} />);
