/** Isolated product editor: no account or stored cuesheet writes. */
import type { GraphicUsage } from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { CuesheetItemEditor } from "../../src/connected/cuesheet/CuesheetItemEditor";
import type { ItemEditorSession } from "../../src/connected/cuesheet/cuesheet-item-session";
import type { CuesheetRecord, GraphicApi } from "../../src/services/api";
import "../../src/style.css";
import "../../src/connected/connected.css";
import "../../src/features/graphic-editor/graphic-workbench.css";
import "../../src/features/graphic-editor/graphic-workspace.css";
import "../../src/features/playout/playout.css";
import "../../src/connected/cuesheet/cuesheet-text.css";

const { publication, usage } = window.cuePreviewData;
const publications = new Map([[`${publication.definition.id}@1`, publication]]);
const authority = { phase: "ready", serial: 0 };
const api = {
  origin: location.origin,
  base: `/api/v2/workspaces/${usage.workspaceId}`,
  workspace: usage.workspaceId,
  allowed: () => true,
  session: {
    snapshot: () => authority,
    subscribe: () => () => {},
    accessToken: async () => "cue-format-fixture",
  },
  request: async () => ({ items: [], nextCursor: null }),
} as unknown as GraphicApi;

function Fixture() {
  const [item, setItem] = useState(usage);
  const [session, setSession] = useState<ItemEditorSession | null>(null);
  const [saved, setSaved] = useState("");
  const record: CuesheetRecord = {
    cuesheet: {
      schemaVersion: 1,
      id: item.cuesheetId,
      workspaceId: item.workspaceId,
      revision: 1,
      title: "부분 서식 검증",
      airDate: null,
      airTime: null,
      assigneeActorId: null,
      programId: null,
    },
    items: [item],
  };
  return (
    <main>
      <CuesheetItemEditor
        api={api}
        record={record}
        item={item}
        items={[item]}
        publications={publications}
        disabled={location.search === "?readonly"}
        session={session ?? undefined}
        onSession={setSession}
        apply={(edit) => {
          const value = edit.drafts[0];
          if (value) setItem(value);
          setSession(null);
        }}
      />
      <button type="button" onClick={() => setSaved(JSON.stringify(item))}>
        저장
      </button>
      <button
        type="button"
        disabled={!saved}
        onClick={() => {
          setItem(JSON.parse(saved) as GraphicUsage);
          setSession(null);
        }}
      >
        저장본 복원
      </button>
      <output aria-label="저장된 항목">{JSON.stringify(item)}</output>
    </main>
  );
}
const root = document.getElementById("root");
if (!root) throw Error("Missing fixture root");
createRoot(root).render(<Fixture />);
