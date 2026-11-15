/** Exercises source changes without relying on an adapter to remount the editor. */
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { GraphicArtwork } from "../src/features/graphic-editor/GraphicArtwork";
import {
  type GraphicWorkbenchRecord,
  GraphicWorkbenchSurface,
} from "../src/features/graphic-editor/GraphicWorkbenchSurface";
import { createGraphicDocument } from "../src/features/graphic-editor/graphic-document";
import { WorkHeaderTarget } from "../src/shell/work-context";
import "../src/style.css";

function Fixture() {
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  const [active, setActive] = useState("source");
  const [records, setRecords] = useState<GraphicWorkbenchRecord[]>([
    {
      id: "source",
      title: "원본 그래픽",
      variant: 0,
      document: createGraphicDocument("empty"),
      publications: [],
    },
  ]);
  const graphic = records.find((record) => record.id === active);
  if (!graphic) throw new Error("Missing fixture source");
  return (
    <>
      <div ref={setHeader} />
      <nav aria-label="검사 그래픽">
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
      <section aria-label="저장된 썸네일">
        {records.map((record) => (
          <div key={record.id} data-source-id={record.id}>
            {record.document && (
              <GraphicArtwork document={record.document} title={record.title} />
            )}
          </div>
        ))}
      </section>
      <WorkHeaderTarget.Provider value={header}>
        <GraphicWorkbenchSurface
          graphic={graphic}
          identity="copy-fixture"
          parents={[]}
          initialPreview="draft"
          initialMapping={false}
          canDesign
          grids={[]}
          imageAssets={[]}
          ImageDialog={() => null}
          mapping={null}
          motionEnabled={false}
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
          onSaveAs={(next) => {
            const id = crypto.randomUUID();
            setRecords((current) => [
              ...current,
              {
                ...structuredClone(graphic),
                ...structuredClone(next),
                id,
                publications: [],
              },
            ]);
            setActive(id);
          }}
          onPublish={() => {}}
        />
      </WorkHeaderTarget.Provider>
    </>
  );
}
const root = createRootRoute();
const editor = createRoute({
  getParentRoute: () => root,
  path: "/graphic-copy-fixture",
  component: Fixture,
});
const router = createRouter({
  routeTree: root.addChildren([editor]),
  history: createBrowserHistory(),
});
const host = document.getElementById("root");
if (!host) throw new Error("Missing graphic fixture root");
createRoot(host).render(<RouterProvider router={router} />);
