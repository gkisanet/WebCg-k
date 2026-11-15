import {
  type GraphicDraft,
  type GraphicUsage,
  parseGraphicDraft,
  prepareGraphicPublication,
  type SceneElement,
} from "@webcg/contracts";
import { graphicFixture } from "./graphics";

/** New authoring envelopes around existing synthetic, local media. No user data. */
export function authoringFixture() {
  const request = graphicFixture();
  const draft: GraphicDraft = {
    schemaVersion: 1,
    workspaceId: "workspace-a",
    id: "draft-a",
    revision: 1,
    graphicId: request.definition.id,
    basePublication: null,
    metadata: {
      title: "출연자 소개",
      programIds: ["weekend"],
      purposeRef: null,
    },
    scene: request.definition.base,
    form: request.definition.base.fields.map((field) => ({
      fieldId: field.id,
      help: "",
      semanticId: null,
    })),
    elementMetadata: [{ nodeId: "title", label: "출연자 이름", locked: false }],
    exposedProperties: request.definition.exposedProperties,
  };
  const publication = prepareGraphicPublication(draft, 1, 1);
  const usage: GraphicUsage = {
    schemaVersion: 1,
    workspaceId: "workspace-a",
    cuesheetId: "cue-a",
    id: "item-a",
    revision: 1,
    title: "첫 출연자",
    parentId: null,
    instance: request.instance,
    data: request.data,
  };
  const render = {
    schemaVersion: 1 as const,
    publication,
    usage,
    dataAssets: {
      schemaVersion: 1 as const,
      workspaceId: "workspace-a",
      assets: [],
      assetFamilies: [],
    },
    output: request.output,
    runtimeVersion: request.runtimeVersion,
    timeMs: request.timeMs,
  };
  return { draft, publication, usage, render };
}

/** Construct API fixture envelopes directly from the public contract. */
export function emptyAuthoringDraft(
  workspaceId: string,
  title: string,
): GraphicDraft {
  return parseGraphicDraft({
    schemaVersion: 1,
    workspaceId,
    id: crypto.randomUUID(),
    revision: 1,
    graphicId: crypto.randomUUID(),
    basePublication: null,
    metadata: { title, programIds: [], purposeRef: null },
    form: [],
    elementMetadata: [],
    exposedProperties: [],
    scene: {
      schemaVersion: 5,
      id: crypto.randomUUID(),
      revision: 1,
      width: 1920,
      height: 1080,
      background: "#00000000",
      fonts: [],
      assets: [],
      fields: [],
      assetFamilies: [],
      elements: [],
    },
  });
}
export function authoringRect(): Extract<SceneElement, { type: "rect" }> {
  return {
    id: crypto.randomUUID(),
    type: "rect",
    x: 160,
    y: 760,
    width: 960,
    height: 160,
    rotationDeg: 0,
    origin: { x: 0.5, y: 0.5 },
    opacity: 1,
    blendMode: "normal",
    clip: null,
    mask: null,
    effects: [],
    layoutItem: null,
    fill: "#28628c",
  };
}
