import type {
  PlayoutExecutionSession,
  PlayoutOutputPreparation,
  PlayoutProject,
} from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { ExecutionControls } from "../../src/features/playout/ExecutionControls";
import type { PlayoutExecution } from "../../src/features/playout/usePlayoutExecution";
import "../../src/style.css";
import "../../src/features/playout/playout.css";
import "../../src/features/playout/playout-pro.css";

declare global {
  interface Window {
    transportFixture: {
      project: PlayoutProject;
      session: PlayoutExecutionSession;
      preparation: PlayoutOutputPreparation;
    };
    transportCalls: Array<{ action: string; args: unknown[] }>;
    transportSetExecution: (patch: Partial<PlayoutExecution>) => void;
  }
}
function Fixture() {
  const data = window.transportFixture;
  const [main, setMain] = useState(true);
  const [draft, setDraft] = useState(false);
  const [patch, setPatch] = useState<Partial<PlayoutExecution>>({});
  window.transportSetExecution = (value) =>
    setPatch((old) => ({ ...old, ...value }));
  const record = (action: string, ...args: unknown[]) => {
    window.transportCalls.push({ action, args });
    return Promise.resolve();
  };
  const sequence = data.project.sequences[0];
  const block = sequence?.blocks[0];
  if (!sequence || !block) throw Error("Missing transport fixture");
  const execution = {
    session: data.session,
    role: main ? "main" : "backup",
    eligible: true,
    mode: "rehearsal",
    busy: false,
    uncertain: false,
    cutBusy: false,
    command: null,
    autoRunning: false,
    controllerId: "window",
    owner: "editor",
    resetState: "idle",
    resetRehearsal: () => record("reset"),
    openOutput: () => record("open"),
    copyOutputUrl: async (profile: string) => {
      await record("copy", profile);
      return true;
    },
    switchMode: async (mode: "rehearsal" | "live") => {
      await record("mode", mode);
      setPatch((old) => ({
        ...old,
        mode,
        session: {
          ...data.session,
          identity: { ...data.session.identity, kind: mode },
        },
      }));
    },
    presence: { status: "connected", participants: [] },
    lease: (...args: unknown[]) => record("lease", ...args),
    controllers: [],
    operators: [],
    canManage: false,
    loadOperators: async () => {},
    serverNow: () => data.session.createdAtMs,
    prepared: data.preparation,
    takePosition: (...args: unknown[]) => record("position", ...args),
    out: (...args: unknown[]) => record("out", ...args),
    cut: () => record("cut"),
    forceStop: () => record("force-stop"),
    warmAction: () => {},
    restoreWarmPosition: () => {},
    prepare: async (...args: unknown[]) => {
      await record("prepare", ...args);
      return data.preparation;
    },
    ...patch,
    commandPending: !!(patch.session ?? data.session).pendingCommandId,
  } as unknown as PlayoutExecution;
  return (
    <main className="playout-workspace" style={{ padding: 24 }}>
      <h1>출력 조작 검증 · 예시 화면</h1>
      <button type="button" onClick={() => setMain((value) => !value)}>
        조작권 전환
      </button>
      <button type="button" onClick={() => setDraft((value) => !value)}>
        미적용 입력 전환
      </button>
      <div style={{ width: "100%", maxWidth: 1200 }}>
        <header>
          <ExecutionControls
            section="header"
            execution={execution}
            project={data.project}
            sequenceId={sequence.id}
            selectedBlockId={block.id}
            hasDraft={draft}
          />
          <ExecutionControls
            section="dashboard"
            execution={execution}
            project={data.project}
            sequenceId={sequence.id}
            selectedBlockId={block.id}
            hasDraft={draft}
          />
        </header>
        <ExecutionControls
          section="transport"
          execution={execution}
          project={data.project}
          sequenceId={sequence.id}
          selectedBlockId={block.id}
          hasDraft={draft}
          playheadGu={block.startGu}
        />
      </div>
    </main>
  );
}
const root = document.getElementById("root");
if (!root) throw Error("Missing transport root");
createRoot(root).render(<Fixture />);
