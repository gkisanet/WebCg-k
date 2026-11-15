import type {
  PlayoutExecutionSession,
  PlayoutOutputPreparation,
  PlayoutOutputSnapshot,
} from "@webcg/contracts";
import { playoutOutputSnapshotKey } from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { LocalProgramMonitor } from "../../src/features/playout/LocalProgramMonitor";
import { LocalPgm } from "../../src/features/playout/local-pgm";
import type { GraphicApi } from "../../src/services/api";
import "../../src/style.css";
import "../../src/features/playout/playout.css";

declare global {
  interface Window {
    localPgmData: {
      preparation: PlayoutOutputPreparation;
      blank: PlayoutOutputSnapshot;
      snapshot: PlayoutOutputSnapshot;
    };
  }
}
const data = window.localPgmData;
const authority = {};
const api = {
  workspace: data.blank.workspaceId,
  allowed: () => true,
  session: {
    snapshot: () => authority,
    subscribe: () => () => {},
    accessToken: async () => null,
  },
} as unknown as GraphicApi;
const local = new LocalPgm();
const frame = {
  key: playoutOutputSnapshotKey(data.snapshot),
  snapshot: data.snapshot,
  sessionId: "session",
  epoch: 1,
  progress: 0,
};
// Controlled transport: no server completion is delivered until explicitly requested.
function Fixture() {
  const [session, setSession] = useState({
    identity: { sessionId: "session", profile: "hd" },
    progress: 0,
    sequence: 0,
    lease: { epoch: 1 },
    observed: { snapshot: data.blank },
  } as PlayoutExecutionSession);
  return (
    <main style={{ width: 800 }}>
      <button
        type="button"
        onClick={() => local.stage(session, data.preparation)}
      >
        준비
      </button>
      <button
        type="button"
        onClick={() =>
          local.start(local.snapshot().candidate ?? frame, "request")
        }
      >
        TAKE
      </button>
      <button type="button" onClick={() => local.result("request", false)}>
        응답 유실
      </button>
      <button type="button" onClick={() => local.result("request", true)}>
        거절
      </button>
      <button
        type="button"
        onClick={() => {
          const next = {
            ...session,
            progress: 1,
            observed: {
              ...session.observed,
              snapshot: local.snapshot().active?.snapshot ?? data.snapshot,
            },
          };
          local.observe(next);
          setSession(next);
        }}
      >
        완료
      </button>
      <div style={{ width: 800, height: 450 }}>
        <LocalProgramMonitor api={api} session={session} local={local} />
      </div>
    </main>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<Fixture />);
