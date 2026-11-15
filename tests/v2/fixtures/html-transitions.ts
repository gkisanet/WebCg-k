import { createHash } from "node:crypto";
import {
  buildPlayoutOutputCandidate,
  createPlayoutOutputSnapshot,
  createPlayoutSequence,
  htmlCuesheetUsageSchema,
  htmlPublicationSchema,
  type PlayoutTransitions,
  parsePlayoutOutputPreparation,
  playoutLayoutSchema,
  playoutOutputPreparationPayload,
  takePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { createHtmlDocument } from "../../../apps/studio/src/features/html-editor/html-graphic-document";
import { nativeMotionSessionFixture } from "./native-motion-session";

export function htmlTransitionFixture(
  transitions: PlayoutTransitions = {
    in: { kind: "fade", durationMs: 120 },
    out: { kind: "fade", durationMs: 120 },
  },
  profile: "hd" | "uhd" = "hd",
) {
  const project = structuredClone(nativeMotionSessionFixture().project);
  const document = createHtmlDocument();
  document.html = '<h1 data-field="headline"></h1>';
  document.css =
    "h1 { color:white; background:#2855dd; margin:0; padding:40px; }";
  document.fields = [
    { id: "headline", key: "headline", type: "text", label: "제목" },
  ];
  document.values = { headline: "HTML 자체 모션" };
  document.steps = [
    { id: "first", label: "첫 단계" },
    { id: "second", label: "다음 단계" },
  ];
  document.playoutMotion = { in: true, out: true };
  document.js = `
    export default (graphic) => {
      const record = (operation, ctx) => parent.postMessage({fixture:"html-transition", operation, step:ctx.step}, "*");
      const animate = async (from, to) => {
        await Promise.all(graphic.targets.map(({root}) => root.querySelector("h1").animate([{opacity:from},{opacity:to}], {duration:160}).finished));
      };
      return {
        settle(ctx) { record("settle", ctx); },
        async show(ctx) { record("show", ctx); await animate(0, 1); },
        async out(ctx) { record("out", ctx); await animate(1, 0); },
        goto(ctx) { record("goto", ctx); },
        update(ctx) { record("update", ctx); },
      };
    };
  `;
  const publication = htmlPublicationSchema.parse({
    id: "transition-html",
    workspaceId: project.workspaceId,
    revision: 1,
    sourceVersion: 1,
    programId: null,
    title: "모션 검증",
    createdAt: project.createdAt,
    document,
  });
  const usage = htmlCuesheetUsageSchema.parse({
    schemaVersion: 1,
    kind: "html",
    workspaceId: project.workspaceId,
    cuesheetId: project.source.cuesheetId,
    id: "html-item",
    revision: 1,
    title: "HTML 자체 모션",
    parentId: null,
    ref: { id: publication.id, revision: 1 },
    htmlInputs: { headline: "HTML 자체 모션" },
    htmlStep: "first",
  });
  let n = 0;
  const sequence = createPlayoutSequence(
    [usage],
    playoutLayoutSchema.parse({}),
    () => `html-${++n}`,
    () => document.steps,
  );
  const block = sequence.blocks[0];
  if (!block) throw Error("fixture block missing");
  block.transitions = transitions;
  project.sequences = [sequence];
  project.source.items = [usage];
  const materials = {
    publications: [],
    htmlPublications: [publication],
    dataAssets: {
      schemaVersion: 1 as const,
      workspaceId: project.workspaceId,
      assets: [],
      assetFamilies: [],
    },
  };
  const request = {
    expectedRevision: project.revision,
    sequenceId: sequence.id,
    blockId: block.id,
    profile,
  };
  const candidate = buildPlayoutOutputCandidate(project, request, materials);
  const payload = { candidate, assets: [] };
  const preparation = parsePlayoutOutputPreparation({
    ...payload,
    id: "html-prepared",
    status: "candidate",
    createdAt: project.createdAt,
    digest: createHash("sha256")
      .update(playoutOutputPreparationPayload(payload))
      .digest("hex"),
  });
  const blank = createPlayoutOutputSnapshot({
    workspaceId: project.workspaceId,
    projectId: project.id,
    profile,
  });
  return {
    project,
    block,
    publication,
    materials,
    request,
    preparation,
    blank,
    snapshot: takePlayoutOutputSnapshot(blank, preparation),
  };
}
