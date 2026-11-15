import type {
  GraphicPublication,
  HtmlGraphicPublication,
  PlayoutEdit,
  PlayoutSequence,
} from "@webcg/contracts";
import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import { PlayoutPreview } from "../../src/features/playout/PlayoutPreview";
import { Timeline } from "../../src/features/playout/Timeline";
import {
  nearestTimelineStop,
  previewTimelinePosition,
  timelineStops,
} from "../../src/features/playout/timeline-position";
import type { GraphicApi } from "../../src/services/api";
import "../../src/style.css";
import "../../src/features/playout/playout.css";
import "../../src/features/playout/playout-pro.css";

declare global {
  interface Window {
    timelineEvents: { operation: string; step: string }[];
    timelineFixture: {
      sequence: PlayoutSequence;
      publications: GraphicPublication[];
      htmlPublication: HtmlGraphicPublication;
      airedBlockIds?: string[];
      activeBlockIds?: string[];
      projectTitle?: string;
      editable?: boolean;
    };
    timelineEdits?: Array<
      Extract<PlayoutEdit["edit"], { kind: "block.transitions" }>
    >;
  }
}
const { sequence, publications, htmlPublication } = window.timelineFixture;
const graphicMap = new Map(
  publications.map((p) => [`${p.definition.id}@${p.definition.revision}`, p]),
);
const htmlMap = new Map([
  [`${htmlPublication.id}@${htmlPublication.revision}`, htmlPublication],
]);
const authority = { phase: "ready" };
const api = {
  workspace: htmlPublication.workspaceId,
  allowed: () => true,
  session: { snapshot: () => authority, subscribe: () => () => {} },
} as unknown as GraphicApi;
const noop = () => {};
function Fixture() {
  const [gu, setGu] = useState(0);
  const [selected, select] = useState<string | null>(null);
  const seek = (position: number) =>
    setGu(nearestTimelineStop(sequence, position));
  const blocks = useMemo(() => previewTimelinePosition(sequence, gu), [gu]);
  const next = timelineStops(sequence).find((stop) => stop > gu);
  const standby =
    next === undefined ? [] : previewTimelinePosition(sequence, next);
  return (
    <main style={{ padding: 20 }}>
      <h1>다중 트랙 재생 검증 · 예시 화면</h1>
      <output aria-label="플레이헤드 위치">{gu}</output>
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: 760,
          height: 428,
        }}
        data-timeline-preview
      >
        <PlayoutPreview
          api={api}
          blocks={blocks}
          standbyBlocks={standby}
          publications={graphicMap}
          htmlPublications={htmlMap}
        />
      </div>
      <div
        className="playout-workspace"
        style={{ height: 370, display: "flex", flexDirection: "column" }}
      >
        <Timeline
          airedBlockIds={window.timelineFixture.airedBlockIds}
          activeBlockIds={window.timelineFixture.activeBlockIds}
          sequence={sequence}
          projectTitle={window.timelineFixture.projectTitle}
          selected={selected}
          select={(id) => {
            select(id);
            const block = sequence.blocks.find((b) => b.id === id);
            if (block) seek(block.startGu);
          }}
          selectForEdit={select}
          htmlPublications={htmlMap}
          testTransition={noop}
          disabled={!window.timelineFixture.editable}
          place={noop}
          changeSequence={noop}
          transition={(edit) => window.timelineEdits?.push(edit)}
          stepBoundaries={noop}
          playheadGu={gu}
          seek={seek}
          batchPlace={noop}
          history={{ canUndo: false, canRedo: false, undo: noop, redo: noop }}
          structure={noop}
          structureDisabled
          trackChange={noop}
          trackDisabled
        />
      </div>
    </main>
  );
}
const root = document.getElementById("root");
if (!root) throw Error("Timeline root missing");
createRoot(root).render(<Fixture />);
