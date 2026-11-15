import {
  compileStaticEditor,
  prepareGraphicPublicationPreview,
} from "@webcg/contracts";
import { emptyStaticEditorDraft } from "../../../apps/studio/src/connected/graphic-editor/static-editor-save";
import { newGraphicElement } from "../../../apps/studio/src/features/graphic-editor/graphic-document";

/** Motion source and detached candidate for new disposable test workspaces. */
export function nativeMotionStepFixture(workspace: string) {
  const draft = emptyStaticEditorDraft(workspace, "모션 시작 단계 검증");
  const source = draft.editorSource;
  if (!source) throw Error("fixture source missing");
  source.document.background = "#00000000";
  source.document.elements = [
    {
      ...newGraphicElement("rect"),
      id: "shape",
      name: "이동 도형",
      x: 100,
      y: 100,
      width: 300,
      height: 200,
      color: "#ff0000",
    },
  ];
  source.document.fields = [
    { id: "headline", label: "방송 문구", type: "text", default: "원문" },
  ];
  source.document.motion = {
    steps: [
      {
        id: "intro",
        name: "등장",
        tracks: [
          {
            id: "move",
            nodeId: "shape",
            kind: "change",
            preset: "fade",
            easing: "linear",
            delayMs: 0,
            durationMs: 300,
            to: { x: 400, y: 0, scale: 1, rotation: 0, opacity: 1 },
          },
        ],
      },
      { id: "hold", name: "유지", tracks: [] },
      {
        id: "detail",
        name: "상세",
        tracks: [
          {
            id: "more",
            nodeId: "shape",
            kind: "change",
            preset: "fade",
            easing: "linear",
            delayMs: 0,
            durationMs: 300,
            to: { x: 800, y: 0, scale: 1, rotation: 0, opacity: 1 },
          },
        ],
      },
    ],
    out: { preset: "fade", easing: "linear", durationMs: 300 },
  };
  draft.scene = compileStaticEditor(source, draft.scene);
  draft.form = draft.scene.fields.map((field) => ({
    fieldId: field.id,
    help: "",
    semanticId: null,
  }));
  draft.elementMetadata = [
    { nodeId: "shape", label: "이동 도형", locked: false },
  ];
  return { draft, publication: prepareGraphicPublicationPreview(draft, 1, 1) };
}
