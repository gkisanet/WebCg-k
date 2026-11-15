import {
  deletePlayoutBlocks,
  type PlayoutEdit,
  type PlayoutProject,
  type PlayoutStructureChange,
  placePlayoutBlocks,
  playoutStructureChange,
  revertPlayoutStructure,
} from "@webcg/contracts";
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Timeline } from "../../src/features/playout/Timeline";
import { nearestTimelineStop } from "../../src/features/playout/timeline-position";
import { useTimelineHistory } from "../../src/features/playout/useTimelineHistory";
import "../../src/style.css";
import "../../src/features/playout/playout.css";
import "../../src/features/playout/playout-pro.css";

declare global {
  interface Window {
    rippleProject: PlayoutProject;
    rippleEdits: PlayoutEdit["edit"][];
  }
}
const noop = () => {};
/** Memory-only editing harness. Product API authorization is tested separately. */
function Fixture() {
  const [project, setProject] = useState(window.rippleProject);
  const [selected, select] = useState<string | null>(null);
  const [gu, setGu] = useState(0);
  const changes = useRef(new Map<string, PlayoutStructureChange>());
  const sequence = project.sequences[0];
  if (!sequence) throw Error("Missing ripple sequence");
  const apply = (edit: PlayoutEdit["edit"]) => {
    const key = crypto.randomUUID();
    let next = sequence;
    if (edit.kind === "blocks.delete")
      next = deletePlayoutBlocks(sequence, edit.blockIds);
    else if (edit.kind === "blocks.place")
      next = placePlayoutBlocks(sequence, edit.placements, edit.cutAdjacent);
    else if (edit.kind === "block.place")
      next = placePlayoutBlocks(sequence, [edit]);
    else if (edit.kind === "blocks.revert") {
      const change = changes.current.get(edit.operationKey);
      if (!change) throw Error("Missing recorded change");
      next = revertPlayoutStructure(sequence, change);
    } else throw Error(`Unsupported fixture edit: ${edit.kind}`);
    changes.current.set(key, playoutStructureChange(sequence, next));
    const after = {
      ...project,
      revision: project.revision + 1,
      sequences: [next],
    };
    history.accept(project, after, edit, key);
    window.rippleProject = after;
    window.rippleEdits.push(edit);
    setProject(after);
  };
  const history = useTimelineHistory(project, apply);
  return (
    <main style={{ padding: 20 }}>
      <h1>리플 편집 검증 · 예시 화면</h1>
      <output aria-label="플레이헤드 위치">{gu}</output>
      <div
        className="playout-workspace"
        style={{ height: 370, display: "flex", flexDirection: "column" }}
      >
        <Timeline
          sequence={sequence}
          selected={selected}
          select={(id) => {
            select(id);
            const block = sequence.blocks.find((b) => b.id === id);
            if (block) setGu(block.startGu);
          }}
          clearSelection={() => select(null)}
          selectForEdit={select}
          htmlPublications={new Map()}
          testTransition={noop}
          disabled={false}
          place={apply}
          changeSequence={noop}
          transition={noop}
          stepBoundaries={noop}
          playheadGu={gu}
          seek={(at) => setGu(nearestTimelineStop(sequence, at))}
          batchPlace={(placements, cutAdjacent) =>
            apply({
              kind: "blocks.place",
              sequenceId: sequence.id,
              placements,
              ...(cutAdjacent ? { cutAdjacent } : {}),
            })
          }
          history={history}
          structure={apply}
          structureDisabled={false}
          trackChange={noop}
          trackDisabled
        />
      </div>
    </main>
  );
}
const root = document.getElementById("root");
if (!root) throw Error("Missing ripple fixture root");
createRoot(root).render(<Fixture />);
