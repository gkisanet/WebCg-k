import {
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { Dashboard } from "./features/dashboard/Dashboard";
import { HtmlEditorError } from "./features/html-editor/HtmlEditorError";
import { ProgramProvider } from "./features/program/program-data";
import { tr } from "./i18n";
import { pages } from "./model";
import { Destination, Missing } from "./shell/Pages";
import { ManagementLayout, Shell, WorkLayout } from "./shell/Shell";
import { MockProvider } from "./state";
import "./style.css";
import "./features/program/programs.css";
import "./features/cuesheet/cues.css";
import "./features/playout/playout-reference.css";
import "./features/grid/grid-editor.css";
import "./features/graphic-editor/graphic-workbench.css";
import "./features/cuesheet/cue-item-editor.css";
import "./features/html-editor/html-graphic-editor.css";
import "./shell/layouts.css";
import "./features/graphic-editor/graphic-workspace.css";

const HtmlGraphicEditor = lazy(() =>
  import("./features/html-editor/HtmlGraphicEditor").then((module) => ({
    default: module.HtmlGraphicEditor,
  })),
);

const AiCueDraft = lazy(() =>
  import("./features/ai/AiCueDraft").then((m) => ({ default: m.AiCueDraft })),
);
const ReferenceLiveStudio = lazy(() =>
  import("./features/live-studio/ReferenceLiveStudio").then((m) => ({
    default: m.ReferenceLiveStudio,
  })),
);
const ReferenceShowBuilder = lazy(() =>
  import("./features/show-builder/ReferenceShowBuilder").then((m) => ({
    default: m.ReferenceShowBuilder,
  })),
);

const ProgramDetail = lazy(() =>
  import("./features/program/ProgramDetail").then((module) => ({
    default: module.ProgramDetail,
  })),
);
const GraphicEditor = lazy(() =>
  import("./features/graphic-editor/GraphicEditor").then((module) => ({
    default: module.GraphicEditor,
  })),
);
const CueWorkspace = lazy(() =>
  import("./features/cuesheet/CueWorkspace").then((module) => ({
    default: module.CueWorkspace,
  })),
);
const WorkspacePreview = lazy(() =>
  import("./features/playout/workspace/WorkspacePreview").then((module) => ({
    default: module.WorkspacePreview,
  })),
);
const LiveStudioOutputPage = lazy(() =>
  import("./features/live-studio/LiveStudioOutputPage").then((module) => ({
    default: module.LiveStudioOutputPage,
  })),
);
const rootRoute = createRootRoute({
  component: Outlet,
  notFoundComponent: () => (
    <Shell>
      <Missing />
    </Shell>
  ),
});
const managementRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "management",
  component: ManagementLayout,
});
const workRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "work",
  component: WorkLayout,
});
const GridEditor = lazy(() =>
  import("./features/grid/GridEditor").then((module) => ({
    default: module.GridEditor,
  })),
);
const readSearch = (search: Record<string, unknown>) =>
  Object.fromEntries(
    [
      "create",
      "newItem",
      "program",
      "item",
      "project",
      "fromProject",
      "fromDashboard",
      "resourcePage",
      "resource",
      "tab",
      "theme",
      "slot",
      "cue",
      "revision",
      "selection",
      "fromCueWork",
      "request",
    ].flatMap((key) =>
      typeof search[key] === "string" ? [[key, search[key]]] : [],
    ),
  );
const programRoute = createRoute({
  getParentRoute: () => managementRoute,
  path: "/programs/$programId/",
  validateSearch: readSearch,
  component: () => (
    <Suspense
      fallback={
        <p className="page" role="status">
          {tr("프로그램을 여는 중입니다.")}
        </p>
      }
    >
      <ProgramDetail />
    </Suspense>
  ),
});
const editorRoute = createRoute({
  getParentRoute: () => workRoute,
  path: "/graphics/$graphicId/edit/",
  validateSearch: readSearch,
  component: () => (
    <Suspense
      fallback={
        <p className="page" role="status">
          {tr("그래픽을 여는 중입니다.")}
        </p>
      }
    >
      <GraphicEditor />
    </Suspense>
  ),
});
const routes = pages
  .filter(
    (page) =>
      page.id !== "ai-cuesheets" &&
      page.id !== "live-studio" &&
      page.id !== "show-builder",
  )
  .map((page) =>
    createRoute({
      getParentRoute: () => managementRoute,
      path: page.path,
      validateSearch: readSearch,
      component: () =>
        page.id === "dashboard" ? <Dashboard /> : <Destination page={page} />,
    }),
  );
const liveStudioRoute = createRoute({
  getParentRoute: () => workRoute,
  path: "/live-studio/",
  validateSearch: readSearch,
  component: () => (
    <Suspense
      fallback={
        <p className="page" role="status">
          {tr("라이브 퀵 스튜디오를 여는 중입니다.")}
        </p>
      }
    >
      <ReferenceLiveStudio />
    </Suspense>
  ),
});
const showBuilderRoute = createRoute({
  getParentRoute: () => workRoute,
  path: "/show-builder/",
  validateSearch: readSearch,
  component: () => (
    <Suspense
      fallback={
        <p className="page" role="status">
          {tr("AI 쇼 빌더를 여는 중입니다.")}
        </p>
      }
    >
      <ReferenceShowBuilder />
    </Suspense>
  ),
});
const aiCueRoute = createRoute({
  getParentRoute: () => workRoute,
  path: "/tools/ai-cuesheets/",
  validateSearch: readSearch,
  component: () => (
    <Suspense
      fallback={
        <p className="page" role="status">
          {tr("큐시트 초안을 여는 중입니다.")}
        </p>
      }
    >
      <AiCueDraft />
    </Suspense>
  ),
});
const cueRoute = createRoute({
  getParentRoute: () => workRoute,
  path: "/cuesheets/$cueId/",
  validateSearch: readSearch,
  component: () => (
    <Suspense
      fallback={
        <p className="page" role="status">
          {tr("큐시트를 여는 중입니다.")}
        </p>
      }
    >
      <CueWorkspace />
    </Suspense>
  ),
});
const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: () => <Navigate to="/dashboard/" replace />,
});
const gridEditorRoute = createRoute({
  getParentRoute: () => workRoute,
  path: "/grids/$gridId/edit/",
  validateSearch: readSearch,
  component: () => (
    <Suspense
      fallback={
        <p className="page" role="status">
          {tr("그리드를 여는 중입니다.")}
        </p>
      }
    >
      <GridEditor />
    </Suspense>
  ),
});
const htmlEditorRoute = createRoute({
  getParentRoute: () => workRoute,
  path: "/html-graphics/$htmlId/edit/",
  validateSearch: readSearch,
  errorComponent: HtmlEditorError,
  component: () => (
    <Suspense
      fallback={
        <p className="page" role="status">
          {tr("HTML 그래픽을 여는 중입니다.")}
        </p>
      }
    >
      <HtmlGraphicEditor />
    </Suspense>
  ),
});
const workspacePreviewRoute = createRoute({
  getParentRoute: () => workRoute,
  path: "/playout/workspace-preview/",
  component: () => (
    <Suspense
      fallback={
        <p className="page" role="status">
          {tr("워크스페이스 목업을 여는 중입니다.")}
        </p>
      }
    >
      <WorkspacePreview />
    </Suspense>
  ),
});
const liveOutputRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/live-output/",
  component: () => (
    <Suspense fallback={null}>
      <LiveStudioOutputPage />
    </Suspense>
  ),
});
const router = createRouter({
  trailingSlash: "always",
  routeTree: rootRoute.addChildren([
    indexRoute,
    liveOutputRoute,
    managementRoute.addChildren([...routes, programRoute]),
    workRoute.addChildren([
      editorRoute,
      gridEditorRoute,
      cueRoute,
      aiCueRoute,
      liveStudioRoute,
      showBuilderRoute,
      htmlEditorRoute,
      workspacePreviewRoute,
    ]),
  ]),
  defaultPreload: "intent",
});
const root = document.getElementById("root");
if (!root) throw new Error("Missing application root");
createRoot(root).render(
  <StrictMode>
    <MockProvider>
      <ProgramProvider>
        <RouterProvider router={router} />
      </ProgramProvider>
    </MockProvider>
  </StrictMode>,
);
