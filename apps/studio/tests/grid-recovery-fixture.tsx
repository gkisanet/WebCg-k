/** Isolated browser fixture for the shared product grid surface. No API or
 * external account is used; source revisions and permissions are controlled. */
import {
  createBrowserHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { GridEditorSurface } from "../src/features/grid/GridEditorSurface";
import type { GridDraft } from "../src/features/grid/grid-draft-store";
import { createGrid } from "../src/features/grid/grid-model";
import { WorkHeaderTarget } from "../src/shell/work-context";
import "../src/style.css";

declare global {
  interface Window {
    gridFixture: {
      editable: (value: boolean) => void;
      actor: (value: string) => void;
      workspace: (value: string) => void;
      source: (title: string, revision: number) => void;
      blocked: (value: boolean) => void;
      saves: { draft: GridDraft; expected: number }[];
    };
  }
}

function Fixture() {
  const [editable, setEditable] = useState(
    () => new URLSearchParams(window.location.search).get("readonly") !== "1",
  );
  const [actor, setActor] = useState("fixture-actor");
  const [workspace, setWorkspace] = useState("fixture-workspace");
  const [blocked, setBlocked] = useState(false);
  const [source, setSource] = useState({
    title: "서버 그리드",
    grid: createGrid(),
    revision: 1,
  });
  const [saves] = useState<{ draft: GridDraft; expected: number }[]>([]);
  window.gridFixture = {
    editable: setEditable,
    actor: setActor,
    workspace: setWorkspace,
    source: (title, revision) =>
      setSource((previous) => ({ ...previous, title, revision })),
    blocked: setBlocked,
    saves,
  };
  return (
    <GridEditorSurface
      connected
      item={{
        id: "fixture-grid",
        ...source,
        owner: "",
        program: "",
        date: "",
        status: "",
        variant: 0,
        detail: "",
      }}
      draftKey={`${actor}:${workspace}:fixture-grid`}
      workspaceId={workspace}
      canDesign={editable}
      sourceRevision={source.revision}
      saveBlocked={blocked}
      onSave={async (draft) => {
        saves.push({
          draft: structuredClone(draft),
          expected: source.revision,
        });
        setSource({ ...draft, revision: source.revision + 1 });
        return source.revision + 1;
      }}
    />
  );
}

function FixtureShell() {
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  return (
    <>
      <div ref={setHeader} />
      <WorkHeaderTarget.Provider value={header}>
        <Outlet />
      </WorkHeaderTarget.Provider>
    </>
  );
}

const root = createRootRoute({ component: FixtureShell });
const editor = createRoute({
  getParentRoute: () => root,
  path: "/grid-recovery-fixture",
  component: Fixture,
});
const list = createRoute({
  getParentRoute: () => root,
  path: "/grids",
  component: () => <p>그리드 목록</p>,
});
const router = createRouter({
  routeTree: root.addChildren([editor, list]),
  history: createBrowserHistory(),
});
const host = document.getElementById("root");
if (!host) throw new Error("Missing grid fixture root");
createRoot(host).render(<RouterProvider router={router} />);
