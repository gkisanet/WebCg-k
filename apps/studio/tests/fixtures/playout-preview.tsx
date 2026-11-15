import {
  type HtmlGraphicPublication,
  isCuesheetHtml,
  type PlayoutBlock,
} from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MixedUsagePreview } from "../../src/components/MixedUsagePreview";
import { PlayoutPreview } from "../../src/features/playout/PlayoutPreview";
import type { GraphicApi } from "../../src/services/api";
import "../../src/style.css";
import "../../src/features/playout/playout.css";

declare global {
  interface Window {
    playoutPreviewData: {
      block: PlayoutBlock;
      publication: HtmlGraphicPublication;
    };
  }
}
const { block, publication } = window.playoutPreviewData;
const next = structuredClone(block);
next.id = "next-plane";
if (isCuesheetHtml(next.usage))
  next.usage.htmlInputs = { headline: "다음 그래픽" };
const authority = { phase: "ready" };
const api = {
  allowed: () => true,
  session: { snapshot: () => authority, subscribe: () => () => {} },
} as unknown as GraphicApi;
const publications = new Map<string, never>();
const htmlPublications = new Map([
  [`${publication.id}@${publication.revision}`, publication],
]);
function Fixture() {
  const [position, setPosition] = useState(0);
  const [extra, setExtra] = useState(false);
  const [directActive, setDirectActive] = useState(true);
  const [step, setStep] = useState(
    isCuesheetHtml(block.usage) ? block.usage.htmlStep : "",
  );
  const current = structuredClone(block);
  if (isCuesheetHtml(current.usage)) current.usage.htmlStep = step;
  return (
    <main style={{ width: 800, padding: 20 }}>
      <button type="button" onClick={() => setPosition(0)}>
        처음
      </button>
      <button type="button" onClick={() => setPosition(1)}>
        다음
      </button>
      <button type="button" onClick={() => setPosition(2)}>
        빈 위치
      </button>
      <button type="button" onClick={() => setExtra((value) => !value)}>
        추가 그래픽
      </button>
      <button type="button" onClick={() => setDirectActive((value) => !value)}>
        직접 미리보기 전환
      </button>
      {block.steps.map((item) => (
        <button
          type="button"
          key={item.id}
          onClick={() => {
            setStep(item.id);
            setPosition(0);
          }}
        >
          {item.label} 확인
        </button>
      ))}
      <div
        style={{
          width: 760,
          height: 428,
          position: "relative",
          display: "flex",
          flexDirection: "column",
        }}
        data-composite-preview
      >
        <PlayoutPreview
          api={api}
          blocks={
            position === 2
              ? []
              : [
                  ...(position === 0 ? [current] : [next]),
                  ...(extra && position === 0 ? [next] : []),
                ]
          }
          standbyBlocks={position === 0 && !extra ? [next] : []}
          publications={publications}
          htmlPublications={htmlPublications}
        />
      </div>
      <div
        style={{
          width: 380,
          height: 214,
          position: "relative",
          display: "flex",
        }}
        data-direct-preview
      >
        <MixedUsagePreview
          api={api}
          blocks={[block]}
          publications={publications}
          htmlPublications={htmlPublications}
          label="IN 표시 검사"
          active={directActive}
        />
      </div>
    </main>
  );
}
const root = document.getElementById("root");
if (!root) throw Error("Fixture root missing");
createRoot(root).render(<Fixture />);
