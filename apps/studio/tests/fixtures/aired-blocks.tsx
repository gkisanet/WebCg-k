import type { PlayoutExecutionSession } from "@webcg/contracts";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { broadcastBlockLabel } from "../../src/features/playout/aired-blocks";
import { useAiredBlocks } from "../../src/features/playout/useAiredBlocks";
import type { GraphicApi } from "../../src/services/api";

declare global {
  interface Window {
    airedFixture: { session: PlayoutExecutionSession; blockId: string };
  }
}
const api = {
  owner: "editor",
  workspace: window.airedFixture.session.identity.workspaceId,
  allowed: () => true,
  request: async (path: string, init: RequestInit) => {
    const response = await fetch(`/aired-api${path}`, init);
    if (!response.ok) throw new Error("history_unavailable");
    return response.json();
  },
} as unknown as GraphicApi;
function Fixture() {
  const [session, setSession] = useState(window.airedFixture.session);
  const readSession = useCallback(async () => {
    const response = await fetch("/aired-state");
    if (response.ok) setSession(await response.json());
  }, []);
  useEffect(() => {
    void readSession();
  }, [readSession]);
  const history = useAiredBlocks(api, session);
  return (
    <>
      <output aria-label="송출 상태">
        {broadcastBlockLabel(
          false,
          history.ids.has(window.airedFixture.blockId),
          history.known,
        )}
      </output>
      <button type="button" onClick={() => void readSession()}>
        서버 상태 다시 읽기
      </button>
      <button
        type="button"
        onClick={() => setSession((s) => ({ ...s, progress: s.progress + 1 }))}
      >
        다음 명령 완료
      </button>
      <button
        type="button"
        onClick={() =>
          setSession((s) => ({
            ...s,
            identity: {
              ...s.identity,
              sessionId: "other-session",
              kind: "live",
            },
            progress: 0,
          }))
        }
      >
        본방 전환
      </button>
    </>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("Missing fixture root");
createRoot(root).render(<Fixture />);
