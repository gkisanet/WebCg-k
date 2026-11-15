import {
  compileStaticEditor,
  graphicPublicationSchema,
  materializeNativeMotionUsage,
  nativeMotionProgramSchema,
  prepareGraphicPublication,
  RUNTIME_VERSION,
} from "@webcg/contracts";
import { authoringFixture } from "./authoring";
import { staticEditorFixture } from "./static-editor";

/** Synthetic fixed motion candidate for pure contracts and browser host checks. */
export function nativeMotionFixture(width = 1920) {
  const { source, draft } = staticEditorFixture();
  const photo = source.document.elements.find((n) => n.type === "image");
  const rect = source.document.elements.find((n) => n.type === "rect");
  const asset = draft.scene.assets[0];
  if (!photo || !rect || !asset) throw Error("motion_fixture_missing");
  source.document.fields = [];
  source.document.groups = [];
  source.document.background = "#00000000";
  source.fonts = [];
  const clean = {
    fieldId: undefined,
    groupId: undefined,
    hidden: false,
    locked: false,
    rotation: 0,
    opacity: 100,
    fill: null,
    stroke: null,
    shadow: null,
  };
  source.document.elements = [
    {
      ...photo,
      ...clean,
      id: "photo",
      x: 100,
      y: 100,
      width: 128,
      height: 64,
      source: "/motion-small.png",
      imageCrop: { x: 0, y: 0, width: 1, height: 1 },
      imageAdjust: { brightness: 0, contrast: 0, saturation: 0 },
    },
    {
      ...rect,
      ...clean,
      id: "band",
      x: 700,
      y: 100,
      width: 200,
      height: 100,
      color: "#ff0000",
      radius: 0,
    },
  ];
  draft.scene.assets = [{ ...asset, url: "/motion-small.png" }];
  draft.scene.assetFamilies = [];
  draft.scene.fonts = [];
  draft.editorSource = source;
  draft.scene = compileStaticEditor(source, draft.scene);
  draft.form = [];
  draft.elementMetadata = source.document.elements.map((n) => ({
    nodeId: n.id,
    label: n.name,
    locked: false,
  }));
  const publication = prepareGraphicPublication(draft, draft.revision, 1);
  const program = nativeMotionProgramSchema.parse({
    version: 1,
    elements: source.document.elements.map(({ id, hidden }) => ({
      id,
      hidden,
    })),
    motion: {
      steps: [
        {
          id: "intro",
          name: "등장",
          tracks: [
            {
              id: "zoom",
              nodeId: "photo",
              kind: "change",
              preset: "fade",
              easing: "linear",
              delayMs: 0,
              durationMs: 1000,
              to: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
              keyframes: { scale: [{ id: "peak", at: 0.5, value: 3 }] },
            },
          ],
        },
        { id: "hold", name: "유지", tracks: [] },
      ],
      out: { preset: "fade", easing: "linear", durationMs: 400 },
    },
  });
  if (!publication.definition.editorSource)
    throw Error("motion_source_missing");
  publication.definition.editorSource.document.motion = program.motion;
  graphicPublicationSchema.parse(publication);
  const usage = authoringFixture().usage;
  usage.instance = {
    id: "motion-instance",
    revision: 1,
    definitionRef: {
      id: publication.definition.id,
      revision: publication.definition.revision,
    },
    variantId: null,
    overrides: {},
  };
  usage.data = { revision: 1, values: {} };
  const request = {
    schemaVersion: 1,
    publication,
    usage,
    dataAssets: {
      schemaVersion: 1,
      workspaceId: draft.workspaceId,
      assets: [],
      assetFamilies: [],
    },
    output: { width, height: (width * 9) / 16, imageQuality: "strict" },
    runtimeVersion: RUNTIME_VERSION,
    timeMs: 0,
  };
  return { draft, request, input: materializeNativeMotionUsage(request).input };
}
