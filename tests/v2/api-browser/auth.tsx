import { useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { Login } from "../../../apps/studio/src/connected/auth/Login";
import {
  authConfig,
  createAuthClient,
} from "../../../apps/studio/src/services/client";
import { StudioSession } from "../../../apps/studio/src/services/session";

const config = authConfig(
  "https://auth.example.test",
  "sb_publishable_fixture_only",
);
if (!config) throw new Error("fixture config");
const auth = createAuthClient(config);
const session = new StudioSession(auth);
const harness = {
  session,
  refresh: () => auth.refreshSession(),
  stopAutoRefresh: () => auth.stopAutoRefresh(),
};
declare global {
  interface Window {
    sessionHarness: typeof harness;
  }
}
window.sessionHarness = harness;
const root = document.getElementById("root");
if (!root) throw new Error("missing fixture root");
/** Current product Login, with a plain verified-session probe instead of a retired workspace UI. */
function AuthProbe() {
  const state = useSyncExternalStore(session.subscribe, session.snapshot);
  return state.phase === "ready" && state.access ? (
    <main>
      <h2>워크스페이스 확인</h2>
      {state.access.workspaces.length ? (
        state.access.workspaces.map((space) => (
          <section key={space.id}>
            <p>{space.id}</p>
            <p>{space.capabilities.join(" · ")}</p>
          </section>
        ))
      ) : (
        <p>로그인은 완료되었지만 연결된 워크스페이스가 없습니다.</p>
      )}
      <button type="button" onClick={() => void session.retry()}>
        권한 새로 확인
      </button>
      <button type="button" onClick={() => void session.signOut()}>
        로그아웃
      </button>
    </main>
  ) : (
    <Login session={session} state={state} configError={false} />
  );
}
createRoot(root).render(
  <>
    <AuthProbe />
    <p>검증 전용: 제어된 인증 응답 · 합성 계정</p>
  </>,
);
