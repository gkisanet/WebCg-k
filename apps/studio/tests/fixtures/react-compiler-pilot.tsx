import {
  createPlayoutSequence,
  type HtmlCuesheetUsage,
  type PlayoutProject,
  playoutLayoutSchema,
} from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { CuesheetStructureDialog } from "../../src/connected/cuesheet/CuesheetStructure";
import {
  PlayoutActivityList,
  type PlayoutActivityState,
} from "../../src/features/playout/PlayoutActivity";
import { setLocale } from "../../src/i18n";
import type { CuesheetRecord } from "../../src/services/api";
import { newSection } from "../../src/services/usage";

const graphic = (
  id: string,
  title: string,
  parentId: string | null = null,
): HtmlCuesheetUsage => ({
  schemaVersion: 1,
  kind: "html",
  workspaceId: "compiler-pilot",
  cuesheetId: "pilot-cue",
  id,
  revision: 1,
  title,
  parentId,
  ref: { id: "synthetic-design", revision: 1 },
  htmlInputs: {},
  htmlStep: "show",
});
const initialRecord: CuesheetRecord = {
  cuesheet: {
    schemaVersion: 1,
    id: "pilot-cue",
    workspaceId: "compiler-pilot",
    title: "파일럿 큐시트",
    airDate: null,
    programId: null,
    revision: 1,
    structureRevision: 1,
  },
  items: [
    newSection("pilot-cue", "compiler-pilot", "section", "뉴스 섹션"),
    graphic("parent", "부모 그래픽"),
    graphic("child", "하위 그래픽", "parent"),
    graphic("other", "다른 그래픽"),
  ],
};
let serial = 0;
const initialProject: PlayoutProject = {
  schemaVersion: 2,
  id: "pilot-project",
  workspaceId: "compiler-pilot",
  title: "파일럿 프로젝트",
  programId: null,
  airDate: null,
  outlet: "1TV",
  status: "preparing",
  revision: 1,
  createdAt: "2026-11-15T00:00:00.000Z",
  updatedAt: "2026-11-15T00:00:00.000Z",
  source: {
    cuesheetId: "pilot-cue",
    title: "파일럿 큐시트",
    revision: 1,
    capturedAt: "2026-11-15T00:00:00.000Z",
    items: initialRecord.items,
  },
  sequences: [
    createPlayoutSequence(
      initialRecord.items,
      playoutLayoutSchema.parse({}),
      () => `pilot-${++serial}`,
      () => [{ id: "show", label: "Show" }],
    ),
  ],
};
const initialData: NonNullable<PlayoutActivityState["data"]> = {
  items: [
    {
      id: "1",
      action: "block.text",
      actorId: "current-actor",
      at: "2026-11-15T00:00:00.000Z",
      targetIds: [initialProject.sequences[0]?.blocks[0]?.id ?? "missing"],
      beforeRevision: 1,
      afterRevision: 2,
      fieldIds: ["headline"],
    },
    {
      id: "2",
      action: "sequence.rename",
      actorId: "other-actor",
      actorLabel: "검토 담당자",
      at: "2026-11-15T00:01:00.000Z",
    },
  ],
};
const fieldLabels = new Map([["headline", "제목 입력"]]);

function Fixture() {
  const [record, setRecord] = useState(initialRecord);
  const [selected, setSelected] = useState("parent");
  const [data, setData] = useState(initialData);
  const [refreshes, setRefreshes] = useState(0);
  const language = (
    <button type="button" onClick={() => void setLocale("en", false)}>
      Switch to English
    </button>
  );
  if (new URLSearchParams(location.search).get("view") === "structure") {
    return (
      <CuesheetStructureDialog
        edit={{
          base: record,
          command: {
            type: "move-entry",
            id: selected,
            offset: selected === "parent" ? 1 : -1,
          },
        }}
        remote={null}
        active
        disabled={false}
        pending={false}
        save={() => {}}
        close={() => {}}
        recovery={
          <>
            {language}
            <button type="button" onClick={() => setSelected("other")}>
              Select other
            </button>
            <button
              type="button"
              onClick={() =>
                setRecord((current) => ({
                  ...current,
                  items: current.items.map((item) =>
                    item.id === "child"
                      ? { ...item, title: "수정된 하위 그래픽" }
                      : item,
                  ),
                }))
              }
            >
              Update title
            </button>
          </>
        }
      />
    );
  }
  return (
    <>
      {language}
      <button type="button" onClick={() => setData({ items: [] })}>
        Clear history
      </button>
      <output aria-label="refresh count">{refreshes}</output>
      <PlayoutActivityList
        project={initialProject}
        activity={{
          data,
          loading: false,
          error: "",
          refresh: () => setRefreshes((value) => value + 1),
        }}
        fieldLabels={fieldLabels}
        currentActorId="current-actor"
      />
    </>
  );
}

await setLocale("ko", false);
const host = document.getElementById("root");
if (!host) throw new Error("compiler pilot fixture root missing");
createRoot(host).render(<Fixture />);
