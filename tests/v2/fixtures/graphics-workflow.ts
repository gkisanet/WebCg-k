import { randomUUID } from "node:crypto";
import { graphicsWorkflowInput } from "../../../apps/mcp/src/workflow-input";

export function graphicsWorkflowFixture(
  workspaceId = "allowed",
  workflowId = randomUUID(),
) {
  return graphicsWorkflowInput.parse({
    workspaceId,
    workflowId,
    title: "데이터 기반 자동화",
    grid: { id: "grid", revision: 1, selectedIds: ["row-1-column-1"] },
    graphic: {
      html: '<main><h1 data-field="headline"></h1><section data-step="intro"><p>첫 단계</p></section><section data-step="detail"><p data-field="value"></p></section></main>',
      css: "*{box-sizing:border-box}html,body{margin:0;width:100%;height:100%;background:transparent}main{width:100%;height:100%;background:#15344e;color:white;padding:30px;font-family:inherit}h1{font-size:60px}p{font-size:48px}",
      js: "",
      fields: [
        { id: "headline-id", key: "headline", label: "제목", type: "text" },
        { id: "value-id", key: "value", label: "값", type: "number" },
      ],
      values: { headline: "기본 문구", value: 0 },
      steps: [
        { id: "intro", label: "소개" },
        { id: "detail", label: "상세" },
      ],
    },
    items: [
      { title: "첫 자료", values: { headline: "첫 번째 자료", value: 17 } },
      { title: "둘째 자료", values: { headline: "두 번째 자료", value: 29 } },
    ],
    playback: { repeatCount: 2, stepSeconds: 0.5, rendererWaitSeconds: 30 },
  });
}
