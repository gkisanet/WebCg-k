/** Controlled auth transport; real product router, session, editor and runtimes. */
import {
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { HtmlRuntimeClient } from "../../../../packages/scene/src/html-runtime";
import { ProductSession, useWorkspaceApi } from "../../src/connected/context";
import { CuesheetPlayoutStatus } from "../../src/connected/cuesheet/CuesheetPlayoutStatus";
import { useCuesheetPlayoutStatus } from "../../src/connected/cuesheet/useCuesheetPlayoutStatus";
import { routeTree } from "../../src/connected/routeTree.gen";
import {
  type HtmlPreviewControl,
  type HtmlPreviewStatus,
  HtmlRuntimePreview,
} from "../../src/features/html-editor/HtmlRuntimePreview";
import { createHtmlDocument } from "../../src/features/html-editor/html-graphic-document";
import { ProgramMonitor } from "../../src/features/playout/ProgramMonitor";
import type { PgmWatchFrame } from "../../src/features/playout/pgm-watch-model";
import { CompositionRenderer } from "../../src/services/CompositionRenderer";
import { type AuthSession, StudioSession } from "../../src/services/session";
import "../../src/style.css";
import "../../src/features/program/programs.css";
import "../../src/shell/layouts.css";
import "../../src/shell/work-settings.css";
import "../../src/features/playout/playout.css";
import "../../src/connected/connected.css";

let current: AuthSession | null = null;
let emit: (event: string, value: AuthSession | null) => void = () => {};
const auth = {
  onAuthStateChange(callback: typeof emit) {
    emit = callback;
    return { data: { subscription: { unsubscribe() {} } } };
  },
  async getSession() {
    return { data: { session: current }, error: null };
  },
  async signInWithPassword() {
    return { data: {}, error: null };
  },
  async signOut() {
    current = null;
    return { error: null };
  },
  async signUp() {
    return { data: { session: null }, error: null };
  },
  async verifyOtp() {
    return { data: {}, error: null };
  },
};
const root = document.getElementById("root");
if (!root) throw Error("Missing stability fixture root");
const session = new StudioSession(
  auth as unknown as ConstructorParameters<typeof StudioSession>[0],
);
const stats = { compositionDisposes: 0, htmlMounts: 0 };
const dispose = CompositionRenderer.prototype.dispose;
CompositionRenderer.prototype.dispose = function () {
  stats.compositionDisposes++;
  dispose.call(this);
};
const mount = HtmlRuntimeClient.prototype.mount;
HtmlRuntimeClient.prototype.mount = function (...args) {
  stats.htmlMounts++;
  return mount.apply(this, args);
};
const harness = {
  session,
  stats,
  frame: null as PgmWatchFrame | null,
  htmlStatus: null as HtmlPreviewStatus | null,
  landingMounts: 0,
  emit(event = "SIGNED_IN", serial = 1, actor = "stability-actor") {
    current = {
      access_token: `stability-token-${actor}-${serial}`,
      refresh_token: "fixture-refresh",
      token_type: "bearer",
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: actor, email: "stability@example.test" },
    } as AuthSession;
    emit(event, current);
  },
  navigate: async (_path: string, _search?: Record<string, string>) => {},
  renderAgain: () => {},
  changeData: () => {},
  changeCode: () => {},
};
declare global {
  interface Window {
    stabilityHarness: typeof harness;
  }
}
window.stabilityHarness = harness;
new MutationObserver((records) => {
  for (const record of records)
    for (const node of record.addedNodes)
      if (
        node instanceof Element &&
        (node.matches(".connected-login") ||
          node.querySelector(".connected-login"))
      )
        harness.landingMounts++;
}).observe(root, {
  childList: true,
  subtree: true,
});

function PreviewProbe() {
  const api = useWorkspaceApi();
  const [tick, setTick] = useState(0);
  const [doc, setDoc] = useState(() => ({
    ...createHtmlDocument(),
    html: '<div data-field="value"></div>',
    css: "div { color: white; }",
    fields: [{ id: "value", key: "value", label: "값", type: "text" as const }],
    values: { value: "initial" },
  }));
  const [data, setData] = useState({ value: "initial" });
  const control = useRef<HtmlPreviewControl | null>(null);
  harness.renderAgain = () => setTick((v) => v + 1);
  harness.changeData = () => setData({ value: "updated" });
  harness.changeCode = () =>
    setDoc((d) => ({ ...d, css: `${d.css}\ndiv { padding: 1px; }` }));
  return (
    <section className="page">
      <h1>미리보기 회귀 검사 {tick}</h1>
      <div
        style={{
          width: 640,
          height: 360,
          display: "flex",
          flexDirection: "column",
        }}
      >
        <ProgramMonitor
          api={api}
          frame={harness.frame}
          confirmed
          message="검증 자료 준비 중"
          composite={false}
          retryVersion={0}
        />
      </div>
      <HtmlRuntimePreview
        doc={doc}
        data={data}
        focused={false}
        guides={false}
        control={control}
        onStatus={(status) => {
          harness.htmlStatus = status;
        }}
      />
    </section>
  );
}
const probe = createRoute({
  getParentRoute: () => routeTree,
  path: "stability-preview",
  component: PreviewProbe,
});
function CuesheetProbe() {
  const api = useWorkspaceApi();
  const status = useCuesheetPlayoutStatus(api, "stability-cuesheet", true);
  return (
    <section className="page">
      <h1>큐시트 출력 조회 회귀 검사</h1>
      <CuesheetPlayoutStatus
        title="안정성 큐시트"
        workspace={api.workspace}
        status={status}
      />
    </section>
  );
}
const cuesheetProbe = createRoute({
  getParentRoute: () => routeTree,
  path: "stability-cuesheet",
  component: CuesheetProbe,
});
const tree = routeTree.addChildren([
  ...Object.values(routeTree.children ?? {}),
  probe,
  cuesheetProbe,
]);
const router = createRouter({ routeTree: tree, trailingSlash: "always" });
harness.navigate = (path, search = { workspace: "stability-workspace" }) =>
  router.navigate({ to: path, search });
createRoot(root).render(
  <ProductSession.Provider value={{ session, configError: false }}>
    <RouterProvider router={router} />
  </ProductSession.Provider>,
);
