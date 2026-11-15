import {
  applyEditorOverrides,
  canonicalJson,
  compileStaticEditor,
  findElement,
  parseGraphicDraft,
  RUNTIME_VERSION,
  type StaticEditorSource,
  staticEditorFontFamilies,
  staticEditorFontFiles,
} from "@webcg/contracts";
import { imageGeometry, imageOutputScales } from "@webcg/scene";
import { PNG } from "pngjs";
import { describe, expect, it, vi } from "vitest";
import { staticEditorDocumentForDraft } from "../../apps/studio/src/connected/graphic-editor/static-editor-document";
import {
  boundedImagePixels,
  copyStaticEditorDraft,
  imagePreparationPixels,
  projectStaticEditorDraft,
  StaticEditorResources,
  staticEditorRequiredFaces,
} from "../../apps/studio/src/connected/graphic-editor/static-editor-save";
import {
  graphicInputValue,
  resolveGraphic,
} from "../../apps/studio/src/features/graphic-editor/graphic-input";
import {
  GraphicApi,
  type StoredAsset,
} from "../../apps/studio/src/services/api";
import type {
  SessionState,
  StudioSession,
} from "../../apps/studio/src/services/session";
import { staticEditorFixture } from "./fixtures/static-editor";

function present<T>(value: T | null | undefined): T {
  if (value == null) throw Error("missing fixture");
  return value;
}

it("Save As gives a published graphic fresh identities without losing fields, assets or editable content", () => {
  const { draft } = staticEditorFixture();
  draft.basePublication = { id: draft.graphicId, revision: 4 };
  draft.revision = 7;
  const original = structuredClone(draft);
  const copy = copyStaticEditorDraft(draft);
  expect(copy.id).not.toBe(draft.id);
  expect(copy.graphicId).not.toBe(draft.graphicId);
  expect(copy.scene.id).toBe(copy.graphicId);
  expect(copy.revision).toBe(1);
  expect(copy.scene.revision).toBe(1);
  expect(copy.basePublication).toBeNull();
  expect(copy.editorSource).toEqual(draft.editorSource);
  expect(copy.form).toEqual(draft.form);
  expect(copy.exposedProperties).toEqual(draft.exposedProperties);
  expect(copy.scene.assets).toEqual(draft.scene.assets);
  expect(copy.scene.fonts).toEqual(draft.scene.fonts);
  copy.metadata.title = "독립 사본";
  copy.scene.elements.length = 0;
  expect(draft).toEqual(original);
});
const base = "/api/v2/workspaces/workspace-a";
const content = (id: string) => `${base}/assets/${id}/revisions/1/content`;
const access = {
  scope: "workspace" as const,
  ownerActorId: null,
  workspaceUsable: true,
};
function image(
  id: string,
  width: number,
  height: number,
): Extract<StoredAsset, { kind: "image" }> {
  return {
    id,
    revision: 1,
    name: id,
    workspaceId: "workspace-a",
    byteLength: 100,
    sha256: "a".repeat(64),
    access,
    kind: "image",
    width,
    height,
    descriptor: { id, revision: 1, url: content(id) },
  };
}
function font(
  family: StaticEditorSource["fonts"][number]["family"],
  weight: number,
): Extract<StoredAsset, { kind: "font" }> {
  const face = present(
    staticEditorFontFiles.find(([f, w]) => f === family && w === weight),
  );
  const id = `font-${family}-${weight}`;
  return {
    id,
    revision: 1,
    name: face[2],
    workspaceId: "workspace-a",
    byteLength: 100,
    sha256: face[3],
    access,
    kind: "font",
    registeredKey: `${family}-${weight}`,
    license: "OFL",
    source: "https://fonts.example.test",
    descriptor: {
      id,
      revision: 1,
      url: content(id),
      weight,
      style: "normal",
    },
  };
}
function fontFixture(
  family: StaticEditorSource["fonts"][number]["family"] = "suit",
  weight: StaticEditorSource["fonts"][number]["weight"] = 400,
) {
  const { draft, source, text } = fixture();
  const current = font(family, weight);
  text.fontFamily = family;
  text.fontWeight = weight;
  text.bold = false;
  text.exposed = [];
  delete text.groupId;
  delete text.fieldId;
  source.document.elements = [text];
  source.document.fields = [];
  source.document.groups = [];
  source.fonts = [{ family, weight, font: { id: current.id, revision: 1 } }];
  delete source.emptyImage;
  draft.scene = compileStaticEditor(source, {
    ...draft.scene,
    fonts: [current.descriptor],
    assets: [],
  });
  draft.editorSource = source;
  return { draft, source, text, current };
}
function fixture() {
  const { draft, source } = staticEditorFixture();
  for (const descriptor of draft.scene.assets) {
    const previous = descriptor.url;
    descriptor.url = content(descriptor.id);
    for (const node of source.document.elements)
      if (node.source === previous) node.source = descriptor.url;
  }
  const empty = image("empty", 1, 1);
  draft.scene.assets.push(empty.descriptor);
  source.emptyImage = { id: empty.id, revision: 1 };
  draft.scene = compileStaticEditor(source, draft.scene);
  draft.editorSource = source;
  const photo = present(
    source.document.elements.find((n) => n.type === "image"),
  );
  const text = present(
    source.document.elements.find((n) => n.type === "text" && n.fieldId),
  );
  const shape = present(
    source.document.elements.find((n) => n.type === "rect"),
  );
  const original = image(
    present(draft.scene.assets.find((a) => a.url === photo.source)).id,
    64,
    40,
  );
  return { draft, source, photo, text, shape, original, empty };
}
type DerivativeRequest = {
  sourceRegion: { x: number; y: number; width: number; height: number };
  pixels: { width: number; height: number };
};
function apiFixture(assets: StoredAsset[] = []) {
  let state: SessionState = {
    phase: "ready",
    ownerId: "actor-a",
    access: {
      actorId: "actor-a",
      nextCursor: null,
      workspaces: [
        {
          id: "workspace-a",
          capabilities: [
            "draft.read",
            "draft.edit",
            "asset.use",
            "asset.upload",
            "font.register",
          ],
        },
      ],
    },
  };
  const listeners = new Set<() => void>();
  const session = {
    snapshot: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    accessToken: vi.fn(async () => "synthetic-token"),
    lock: vi.fn(),
  } as unknown as StudioSession;
  const records = new Map(assets.map((a) => [a.id, a]));
  const uploads: {
    path: string;
    body: RequestInit["body"];
    key: string | undefined;
  }[] = [];
  let sequence = 0;
  const fetcher = vi.fn<typeof fetch>(async (path, init) => {
    const url = String(path);
    if (init?.method === "POST") {
      uploads.push({
        path: url,
        body: init.body,
        key: (init.headers as Record<string, string>)["Idempotency-Key"],
      });
      if (url.includes("/assets/images?"))
        return Response.json(image("empty", 1, 1));
      if (url.endsWith("/derivatives")) {
        const request: DerivativeRequest = JSON.parse(String(init.body));
        const id = present(url.match(/assets\/([^/]+)/)?.[1]);
        const original = records.get(id);
        if (original?.kind !== "image" || !original.original)
          throw Error("missing raw original");
        const size = original.original,
          region = request.sourceRegion;
        const left = Math.floor(region.x * size.width),
          top = Math.floor(region.y * size.height);
        const width =
          Math.min(
            size.width,
            Math.ceil((region.x + region.width) * size.width),
          ) - left;
        const height =
          Math.min(
            size.height,
            Math.ceil((region.y + region.height) * size.height),
          ) - top;
        const scale = Math.min(
          1,
          request.pixels.width / width,
          request.pixels.height / height,
          16384 / Math.max(width, height),
          Math.sqrt(16777216 / (width * height)),
        );
        const output = image(
          `output-${++sequence}`,
          Math.max(1, Math.floor(width * scale)),
          Math.max(1, Math.floor(height * scale)),
        );
        records.set(output.id, output);
        return Response.json({
          asset: output,
          sourceRegion: {
            x: left / size.width,
            y: top / size.height,
            width: width / size.width,
            height: height / size.height,
          },
          originalPixels: { width: size.width, height: size.height },
          pixels: { width: output.width, height: output.height },
        });
      }
    }
    if (url.includes("/assets?kind=font"))
      return Response.json({
        items: [...records.values()].filter((record) => record.kind === "font"),
        nextCursor: null,
      });
    const id = url.match(/assets\/([^/]+)\/revisions\/1$/)?.[1];
    const asset = id && records.get(id);
    return asset
      ? Response.json(asset)
      : Response.json({ error: { code: "not_found" } }, { status: 404 });
  });
  const api = new GraphicApi(session, "actor-a", "workspace-a", fetcher);
  const resources = new StaticEditorResources(
    api,
    "https://studio.example.test",
  );
  return {
    api,
    resources,
    records,
    uploads,
    fetcher,
    changeCapabilities: (
      capabilities: NonNullable<
        SessionState["access"]
      >["workspaces"][number]["capabilities"],
    ) => {
      state = {
        ...state,
        access: {
          actorId: "actor-a",
          nextCursor: null,
          workspaces: [{ id: "workspace-a", capabilities }],
        },
      };
      for (const listener of listeners) listener();
    },
  };
}
function raw(original: ReturnType<typeof image>) {
  original.original = {
    fileName: "original.jpg",
    mimeType: "image/jpeg",
    byteLength: 4000000,
    sha256: "b".repeat(64),
    width: 8000,
    height: 5000,
    url: `${content(original.id)}/original`,
  };
  return original;
}
function saveInput(source: StaticEditorSource) {
  return { title: "새 제목", document: structuredClone(source.document) };
}

function registeredFixture(
  assets: StoredAsset[],
  registered: Extract<StoredAsset, { kind: "font" }>[],
) {
  const fixture = apiFixture(assets);
  const normal = present(fixture.fetcher.getMockImplementation());
  fixture.fetcher.mockImplementation(async (...args) => {
    const path = String(args[0]);
    if (path.endsWith("/registered-fonts"))
      return Response.json({
        items: registered.map((asset) => ({
          key: asset.registeredKey,
          name: asset.name,
          weight: asset.descriptor.weight,
          style: asset.descriptor.style,
          license: asset.license,
          source: asset.source,
          sha256: asset.sha256,
        })),
      });
    if (path.endsWith("/assets/fonts")) {
      const { registeredKey } = JSON.parse(String(args[1]?.body));
      const asset = present(
        registered.find((asset) => asset.registeredKey === registeredKey),
      );
      fixture.records.set(asset.id, asset);
      return Response.json(asset);
    }
    return normal(...args);
  });
  return fixture;
}

const faceKeys = (source: StaticEditorSource) =>
  source.fonts.map(({ family, weight }) => `${family}:${weight}`).sort();

describe("actual static-editor save projection", () => {
  it("keeps native IDs and units while aliases stay checked without duplicate editor controls", () => {
    const { draft, source, text, shape, photo } = fixture();
    draft.exposedProperties = [
      { id: "native-tracking", nodeId: text.id, property: "letterSpacing" },
      { id: "native-fill", nodeId: shape.id, property: "fill" },
      { id: "native-crop", nodeId: photo.id, property: "crop" },
      { id: "native-wrap", nodeId: text.id, property: "wrap" },
    ];
    const original = canonicalJson(source);
    const document = staticEditorDocumentForDraft(draft, source);
    expect(
      present(document.elements.find((n) => n.id === text.id)).exposed,
    ).toEqual(expect.arrayContaining(["letterSpacing", "textFit"]));
    expect(canonicalJson(source)).toBe(original);
    source.document = document;
    const saved = projectStaticEditorDraft(
      draft,
      source,
      compileStaticEditor(source, draft.scene),
      " 새 제목 ",
    );
    expect(saved.metadata.title).toBe("새 제목");
    expect(saved.exposedProperties).toEqual(draft.exposedProperties);
    expect(
      saved.editorExposedProperties?.some(
        (p) => p.nodeId === photo.id && p.property === "imageCrop",
      ),
    ).toBe(false);
    expect(
      saved.editorExposedProperties?.some(
        (p) => p.nodeId === shape.id && p.property === "color",
      ),
    ).toBe(false);
    expect(
      saved.editorExposedProperties?.some(
        (p) =>
          p.nodeId === text.id &&
          ["letterSpacing", "textFit"].includes(p.property),
      ),
    ).toBe(false);
  });
  it("removes unchecked and deleted public properties, retains checked editor IDs and inherited locks", () => {
    const { draft, source, text, photo } = fixture();
    draft.exposedProperties = [
      { id: "tracking", nodeId: text.id, property: "letterSpacing" },
      { id: "crop", nodeId: photo.id, property: "crop" },
    ];
    source.document = staticEditorDocumentForDraft(draft, source);
    const node = present(
      source.document.elements.find((n) => n.id === text.id),
    );
    node.exposed = ["color"];
    const group = present(
      source.document.groups.find((g) => g.id === node.groupId),
    );
    group.locked = true;
    draft.editorExposedProperties = [
      { id: "existing-editor-color", nodeId: text.id, property: "color" },
    ];
    source.document.elements = source.document.elements.filter(
      (n) => n.id !== photo.id,
    );
    const saved = projectStaticEditorDraft(
      draft,
      source,
      compileStaticEditor(source, draft.scene),
      "제목",
    );
    expect(saved.exposedProperties).toEqual([]);
    expect(saved.editorExposedProperties).toContainEqual({
      id: "existing-editor-color",
      nodeId: text.id,
      property: "color",
    });
    expect(
      saved.elementMetadata.find((m) => m.nodeId === text.id)?.locked,
    ).toBe(true);
  });
  it("removes group corrections from newly saved originals without changing the previous catalog", () => {
    const { draft, source, text } = fixture();
    const group = present(
      source.document.groups.find((g) => g.id === text.groupId),
    );
    group.frame = {
      x: 0,
      y: 0,
      width: 1920,
      height: 1080,
      baseX: 0,
      baseY: 0,
      baseWidth: 1920,
      baseHeight: 1080,
      rotation: 0,
      opacity: 100,
      origin: { x: 0.5, y: 0.5 },
    };
    draft.exposedProperties = [
      { id: "group-opacity", nodeId: group.id, property: "opacity" },
    ];
    expect(
      projectStaticEditorDraft(
        draft,
        source,
        compileStaticEditor(source, draft.scene),
        "제목",
      ).exposedProperties,
    ).toEqual([]);
    expect(draft.exposedProperties).toHaveLength(1);
    source.document.groups = [];
    for (const node of source.document.elements) delete node.groupId;
    expect(
      projectStaticEditorDraft(
        draft,
        source,
        compileStaticEditor(source, draft.scene),
        "제목",
      ).exposedProperties,
    ).toEqual([]);
  });
  it("retains field defaults, required flags, unbound fields, help and semantic mapping", () => {
    const { draft, source, text } = fixture();
    const field = present(
      source.document.fields?.find((f) => f.id === text.fieldId),
    );
    field.required = false;
    field.default = "방송 기본값";
    text.contentDefault = "field";
    source.document.fields?.push({
      id: "future-field",
      label: "추가 입력",
      type: "text",
      required: true,
    });
    draft.form = [{ fieldId: field.id, help: "취재원 확인", semanticId: null }];
    const saved = projectStaticEditorDraft(
      draft,
      source,
      compileStaticEditor(source, draft.scene),
      "제목",
    );
    expect(saved.scene.fields.find((f) => f.id === field.id)).toMatchObject({
      required: false,
      default: "방송 기본값",
    });
    expect(saved.scene.fields).toContainEqual({
      id: "future-field",
      label: "추가 입력",
      type: "string",
      required: true,
    });
    expect(saved.form).toContainEqual(draft.form[0]);
    expect(saved.form).toContainEqual({
      fieldId: "future-field",
      help: "",
      semanticId: null,
    });
  });
  it("matches form and trial defaults without silently replacing the designer's seed", () => {
    const { source, text, photo } = fixture();
    const field = present(
      source.document.fields?.find((f) => f.id === text.fieldId),
    );
    field.default = "방송 기본 문구";
    text.contentDefault = "field";
    text.text = "새 디자인 문구";
    const picture = present(
      source.document.fields?.find((f) => f.id === photo.fieldId),
    );
    picture.defaultPreviewSource = content("field-default-photo");
    photo.contentDefault = "field";
    const before = canonicalJson(source.document);
    expect(graphicInputValue(source.document, field)).toBe("방송 기본 문구");
    expect(
      resolveGraphic(source.document).elements.find((n) => n.id === text.id)
        ?.text,
    ).toBe("방송 기본 문구");
    expect(
      resolveGraphic(source.document, {}, {}, { mode: "design" }).elements.find(
        (n) => n.id === text.id,
      )?.text,
    ).toBe("새 디자인 문구");
    expect(graphicInputValue(source.document, picture)).toMatchObject({
      source: content("field-default-photo"),
    });
    expect(
      resolveGraphic(source.document).elements.find((n) => n.id === photo.id)
        ?.source,
    ).toBe(content("field-default-photo"));
    expect(graphicInputValue(source.document, field, { [field.id]: "" })).toBe(
      "",
    );
    expect(
      graphicInputValue(source.document, picture, {
        [picture.id]: { name: "", source: "" },
      }),
    ).toEqual({ name: "", source: "" });
    expect(canonicalJson(source.document)).toBe(before);
  });
});

describe("actual resource preparation", () => {
  it("uploads a valid transparent bitmap and keeps the identical key after a lost response", async () => {
    const { draft, source, original, empty } = fixture();
    delete source.emptyImage;
    const f = apiFixture([
      original,
      empty,
      ...staticEditorFontFiles.map(([family, weight]) => font(family, weight)),
    ]);
    const normal = f.fetcher.getMockImplementation();
    let dropped = false;
    f.fetcher.mockImplementation(async (...args) => {
      const response = await present(normal)(...args);
      if (String(args[0]).includes("/assets/images?") && !dropped) {
        dropped = true;
        throw Error("response lost");
      }
      return response;
    });
    await expect(
      f.resources.prepare(draft, saveInput(source), "workspace"),
    ).rejects.toThrow("response lost");
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    const uploads = f.uploads.filter((u) => u.path.includes("/assets/images?"));
    expect(uploads).toHaveLength(2);
    expect(uploads[0]?.key).toBe(uploads[1]?.key);
    const decoded = PNG.sync.read(
      Buffer.from(present(uploads[0]?.body) as Uint8Array),
    );
    expect([decoded.width, decoded.height]).toEqual([1, 1]);
    expect([...decoded.data]).toEqual([0, 0, 0, 0]);
    expect(saved.editorSource?.emptyImage).toEqual({
      id: "empty",
      revision: 1,
    });
  });
  it("prepares the actual whole-pixel ROI without altering the saved original photo or crop", async () => {
    const { draft, source, photo, original, empty } = fixture();
    raw(original);
    photo.width = 420;
    photo.height = 210;
    photo.imageCrop = { x: 0.1001, y: 0.2002, width: 0.2498, height: 0.1995 };
    const f = apiFixture([
      original,
      empty,
      ...staticEditorFontFiles.map(([family, weight]) => font(family, weight)),
    ]);
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    const input = present(
      f.uploads.find((u) => u.path.endsWith("/derivatives")),
    );
    expect(JSON.parse(String(input.body)).sourceRegion).toEqual(
      photo.imageCrop,
    );
    const binding = present(saved.editorSource?.imageOutputs?.[0]);
    expect(binding).toMatchObject({
      source: { id: original.id, revision: 1 },
      sourceRegion: { x: 0.1, y: 0.2002, width: 0.25, height: 0.1996 },
      originalPixels: { width: 8000, height: 5000 },
    });
    const reopened = parseGraphicDraft(JSON.parse(canonicalJson(saved)));
    expect(
      reopened.editorSource?.document.elements.find((n) => n.id === photo.id),
    ).toMatchObject({ source: photo.source, imageCrop: photo.imageCrop });
    expect(saved.scene.schemaVersion).toBe(8);
    const node = present(findElement(saved.scene.elements, photo.id));
    if (node.type !== "image") throw Error("image");
    const output = present(f.records.get(binding.output.id));
    if (output.kind !== "image") throw Error("output");
    const scale = imageOutputScales({
      document: saved.scene,
      data: { revision: 1, values: {} },
      output: { width: 3840, height: 2160, imageQuality: "strict" },
      runtimeVersion: RUNTIME_VERSION,
      timeMs: 0,
    }).get(photo.id);
    const logicalSize = {
      width: 8000 * photo.imageCrop.width,
      height: 5000 * photo.imageCrop.height,
    };
    expect(
      imageGeometry(output, node, present(scale), "crop", logicalSize)
        .sufficient,
    ).toBe(true);
  });
  it("re-prepares a cached output that misses a fractional required pixel instead of rounding readiness down", async () => {
    const { draft, source, photo, original, empty } = fixture();
    raw(original);
    photo.width = 400.2;
    photo.height = 250.3;
    photo.fit = "cover";
    photo.imageCrop = { x: 0, y: 0, width: 1, height: 1 };
    const old = image("old-output", 800, 500);
    draft.scene.assets.push(old.descriptor);
    source.imageOutputs = [
      {
        nodeId: photo.id,
        source: { id: original.id, revision: 1 },
        output: { id: old.id, revision: 1 },
        sourceRegion: photo.imageCrop,
        originalPixels: { width: 8000, height: 5000 },
      },
    ];
    draft.scene = compileStaticEditor(source, draft.scene);
    const f = apiFixture([
      original,
      empty,
      old,
      ...staticEditorFontFiles.map(([family, weight]) => font(family, weight)),
    ]);
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    expect(
      f.uploads.filter((u) => u.path.endsWith("/derivatives")),
    ).toHaveLength(1);
    expect(saved.editorSource?.imageOutputs?.[0]?.output.id).not.toBe(old.id);
  });
  it("preserves an undersized original honestly instead of treating preparation as native readiness", async () => {
    const { draft, source, photo, original, empty } = fixture();
    raw(original);
    photo.width = 1800;
    photo.height = 1000;
    photo.imageCrop = { x: 0.2, y: 0.2, width: 0.01, height: 0.01 };
    const f = apiFixture([
      original,
      empty,
      ...staticEditorFontFiles.map(([family, weight]) => font(family, weight)),
    ]);
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    const binding = present(saved.editorSource?.imageOutputs?.[0]);
    const node = present(findElement(saved.scene.elements, photo.id));
    const output = present(f.records.get(binding.output.id));
    if (node.type !== "image" || output.kind !== "image") throw Error("image");
    expect(
      imageGeometry(output, node, 2, "crop", { width: 80, height: 50 })
        .sufficient,
    ).toBe(false);
    expect(output.width).toBeLessThanOrEqual(
      Math.round(binding.sourceRegion.width * 8000),
    );
    expect(output.height).toBeLessThanOrEqual(
      Math.round(binding.sourceRegion.height * 5000),
    );
    expect(
      saved.editorSource?.document.elements.find((n) => n.id === photo.id)
        ?.imageCrop,
    ).toEqual(photo.imageCrop);
  });
  it("reuses sufficient immutable outputs and keeps native PNG identity free of a fake derivative binding", async () => {
    const { draft, source, photo, original, empty } = fixture();
    raw(original);
    photo.width = 400;
    photo.height = 250;
    photo.fit = "cover";
    photo.imageCrop = { x: 0, y: 0, width: 1, height: 1 };
    original.width = 8000;
    original.height = 5000;
    const f = apiFixture([
      original,
      empty,
      ...staticEditorFontFiles.map(([family, weight]) => font(family, weight)),
    ]);
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    expect(f.uploads).toEqual([]);
    expect(saved.editorSource?.imageOutputs).toBeUndefined();
    const output = image("existing-output", 1000, 625);
    f.records.set(output.id, output);
    draft.scene.assets.push(output.descriptor);
    source.imageOutputs = [
      {
        nodeId: photo.id,
        source: { id: original.id, revision: 1 },
        output: { id: output.id, revision: 1 },
        sourceRegion: photo.imageCrop,
        originalPixels: { width: 8000, height: 5000 },
      },
    ];
    draft.scene = compileStaticEditor(source, draft.scene);
    await f.resources.prepare(draft, saveInput(source), "workspace");
    expect(f.uploads).toEqual([]);
  });
  it("keeps the identical derivative preparation key after response loss and removes deleted-node bindings", async () => {
    const { draft, source, photo, original, empty } = fixture();
    raw(original);
    const f = apiFixture([
      original,
      empty,
      ...staticEditorFontFiles.map(([family, weight]) => font(family, weight)),
    ]);
    const normal = f.fetcher.getMockImplementation();
    let dropped = false;
    f.fetcher.mockImplementation(async (...args) => {
      const response = await present(normal)(...args);
      if (String(args[0]).endsWith("/derivatives") && !dropped) {
        dropped = true;
        throw Error("response lost");
      }
      return response;
    });
    await expect(
      f.resources.prepare(draft, saveInput(source), "workspace"),
    ).rejects.toThrow("response lost");
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    expect(f.uploads[0]?.key).toBe(f.uploads[1]?.key);
    const changed = saveInput(present(saved.editorSource));
    changed.document.elements = changed.document.elements.filter(
      (n) => n.id !== photo.id,
    );
    const removed = await f.resources.prepare(saved, changed, "workspace");
    expect(removed.editorSource?.imageOutputs).toEqual([]);
  });
  it("does not treat a wrong-reference response as a reusable cached asset", async () => {
    const wrong = image("wrong", 1, 1),
      expected = image("expected", 1, 1);
    const f = apiFixture([wrong, expected]);
    f.fetcher.mockResolvedValueOnce(Response.json(wrong));
    await expect(
      f.resources.asset({ id: expected.id, revision: 1 }),
    ).rejects.toThrow("asset_identity_mismatch");
    await f.resources.asset({ id: wrong.id, revision: 1 });
    expect(f.fetcher).toHaveBeenCalledTimes(2);
    await f.resources.asset({ id: wrong.id, revision: 1 });
    expect(f.fetcher).toHaveBeenCalledTimes(2);
  });
  it("rejects cross-workspace and another actor's private resource metadata before caching", async () => {
    const foreign = image("foreign", 1, 1);
    foreign.workspaceId = "workspace-other";
    const f = apiFixture([foreign]);
    await expect(
      f.resources.asset({ id: foreign.id, revision: 1 }),
    ).rejects.toThrow("invalid_response");
    foreign.workspaceId = "workspace-a";
    foreign.access = {
      scope: "private",
      ownerActorId: "actor-other",
      workspaceUsable: false,
    };
    await expect(
      f.resources.asset({ id: foreign.id, revision: 1 }),
    ).rejects.toThrow("invalid_response");
    foreign.access = {
      scope: "private",
      ownerActorId: "actor-a",
      workspaceUsable: false,
    };
    await expect(
      f.resources.asset({ id: foreign.id, revision: 1 }),
    ).resolves.toMatchObject({ id: foreign.id });
    expect(f.fetcher).toHaveBeenCalledTimes(3);
    f.changeCapabilities(["draft.read", "draft.edit"]);
    await expect(
      f.resources.asset({ id: foreign.id, revision: 1 }),
    ).rejects.toMatchObject({ status: 403, code: "forbidden" });
    expect(f.fetcher).toHaveBeenCalledTimes(3);
  });
  it("blocks team output with an unshared private picture and blocks preparation after draft-edit permission loss", async () => {
    const { draft, source, original, empty } = fixture();
    original.access = {
      scope: "private",
      ownerActorId: "actor-a",
      workspaceUsable: false,
    };
    const f = apiFixture([
      original,
      empty,
      ...staticEditorFontFiles.map(([family, weight]) => font(family, weight)),
    ]);
    await expect(
      f.resources.prepare(draft, saveInput(source), "workspace"),
    ).rejects.toThrow("공유 범위");
    const normal = f.fetcher.getMockImplementation();
    f.fetcher.mockImplementation(async (...args) => {
      const response = await present(normal)(...args);
      f.changeCapabilities(["draft.read", "asset.use"]);
      return response;
    });
    const separate = new StaticEditorResources(
      f.api,
      "https://studio.example.test",
    );
    await expect(
      separate.prepare(draft, saveInput(source), "private"),
    ).rejects.toMatchObject({ status: 403, code: "forbidden" });
  });
  it("registers a partial-text face by exact trusted bytes and rejects a mismatched registration", async () => {
    const { draft, source, text, original, empty } = fixture();
    for (const node of source.document.elements)
      if (node.type === "text") delete node.fieldId;
    text.textFormatting = {
      sourceText: text.text ?? "",
      runs: [
        { start: 0, end: 1, style: { font: { family: "black", weight: 400 } } },
      ],
    };
    const face = present(
      staticEditorFontFiles.find(([family]) => family === "black"),
    );
    const descriptor = {
      id: "black-font",
      revision: 1,
      url: "/black.woff2",
      weight: 400,
      style: "normal" as const,
    };
    const asset: StoredAsset = {
      id: descriptor.id,
      revision: 1,
      name: "검증 서체",
      workspaceId: "workspace-a",
      access,
      byteLength: 100,
      sha256: face[3],
      kind: "font",
      registeredKey: "black-key",
      license: "OFL",
      source: "fixture",
      descriptor,
    };
    const f = apiFixture([original, empty]);
    const normal = f.fetcher.getMockImplementation();
    f.fetcher.mockImplementation(async (...args) => {
      const path = String(args[0]);
      if (path.endsWith("/registered-fonts"))
        return Response.json({
          items: [
            {
              key: "black-key",
              name: "검증 서체",
              weight: 400,
              style: "normal",
              license: "OFL",
              source: "fixture",
              sha256: face[3],
            },
          ],
        });
      if (path.endsWith("/assets/fonts")) return Response.json(asset);
      return present(normal)(...args);
    });
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    expect(saved.editorSource?.fonts).toContainEqual({
      family: "black",
      weight: 400,
      font: { id: asset.id, revision: 1 },
    });
    expect(saved.scene.fonts).toContainEqual(descriptor);
    const other = apiFixture([original, empty]);
    const normalOther = other.fetcher.getMockImplementation();
    other.fetcher.mockImplementation(async (...args) => {
      const path = String(args[0]);
      if (path.endsWith("/registered-fonts"))
        return Response.json({
          items: [
            { key: "black-key", weight: 400, style: "normal", sha256: face[3] },
          ],
        });
      if (path.endsWith("/assets/fonts"))
        return Response.json({ ...asset, sha256: "a".repeat(64) });
      return present(normalOther)(...args);
    });
    await expect(
      other.resources.prepare(draft, saveInput(source), "workspace"),
    ).rejects.toThrow("font_face_mismatch");
  });
  it("accounts for integer ROI margins and API aspect flooring while enforcing the decoded bitmap budget", () => {
    const crop = { x: 0.1001, y: 0.2002, width: 0.2498, height: 0.1995 },
      original = { width: 8000, height: 5000 },
      required = { width: 1200.25, height: 599.8 };
    const wanted = imagePreparationPixels(crop, original, required);
    const roi = { width: 2000, height: 998 };
    const scale = Math.min(
      1,
      wanted.width / roi.width,
      wanted.height / roi.height,
    );
    expect(
      (Math.floor(roi.width * scale) * crop.width) /
        (roi.width / original.width),
    ).toBeGreaterThanOrEqual(required.width);
    expect(
      (Math.floor(roi.height * scale) * crop.height) /
        (roi.height / original.height),
    ).toBeGreaterThanOrEqual(required.height);
    const bounded = boundedImagePixels({ width: 40000, height: 20000 });
    expect(bounded.width * bounded.height).toBeLessThanOrEqual(16777216);
    expect(Math.max(bounded.width, bounded.height)).toBeLessThanOrEqual(16384);
  });
});

describe("connected-input correction preparation", () => {
  function connect(source: StaticEditorSource) {
    const text = present(source.document.elements[0]);
    text.fieldId = "headline";
    source.document.fields = [{ id: "headline", label: "이름", type: "text" }];
    return text;
  }
  const allFonts = () =>
    staticEditorFontFiles.map(([family, weight]) => font(family, weight));

  it("keeps unconnected text fixed and only prepares its current and partial-text faces", async () => {
    const { draft, source, text, current } = fontFixture();
    const partial = font("black", 400);
    text.textFormatting = {
      sourceText: text.text,
      runs: [
        { start: 0, end: 1, style: { font: { family: "black", weight: 400 } } },
      ],
    };
    source.fonts.push({
      family: "black",
      weight: 400,
      font: { id: partial.id, revision: 1 },
    });
    draft.scene = compileStaticEditor(source, {
      ...draft.scene,
      fonts: [current.descriptor, partial.descriptor],
      assets: [],
    });
    text.exposed = ["fontSize"];
    draft.exposedProperties = [
      { id: "native-size", nodeId: text.id, property: "fontSize" },
    ];
    const before = canonicalJson(draft);
    const f = apiFixture([]);
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    expect(faceKeys(present(saved.editorSource))).toEqual([
      "black:400",
      "suit:400",
    ]);
    expect(saved.exposedProperties).toEqual([]);
    expect(saved.editorExposedProperties).toEqual([]);
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(canonicalJson(draft)).toBe(before);
  });

  it("connects text without checkboxes, freezes every reachable font and preserves IDs on another save", async () => {
    const { draft, source, text, current } = fontFixture();
    connect(source);
    expect(text.exposed).toEqual([]);
    const f = registeredFixture([current], allFonts());
    const before = canonicalJson(draft);
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    const frozen = present(saved.editorSource),
      exposed = present(saved.editorExposedProperties);
    expect(faceKeys(frozen)).toHaveLength(42);
    expect(exposed.map((p) => p.property)).toEqual(
      expect.arrayContaining([
        "x",
        "width",
        "fontFamily",
        "fontWeight",
        "fill",
        "stroke",
        "textFit",
      ]),
    );
    expect(
      exposed.some((p) => ["bold", "radius", "fit"].includes(p.property)),
    ).toBe(false);
    const familyId = present(
      exposed.find((p) => p.property === "fontFamily"),
    ).id;
    const weightId = present(
      exposed.find((p) => p.property === "fontWeight"),
    ).id;
    for (const family of staticEditorFontFamilies)
      for (const weight of [400, 500, 700]) {
        const changed = applyEditorOverrides(frozen, exposed, {
          [familyId]: family,
          [weightId]: weight,
        });
        const expected = present(
          staticEditorRequiredFaces(changed.document)[0],
        );
        expect(
          findElement(
            compileStaticEditor(changed, saved.scene).elements,
            text.id,
          ),
        ).toMatchObject({
          font: {
            id: `font-${expected.family}-${expected.weight}`,
            revision: 1,
          },
        });
      }
    const reopened = parseGraphicDraft(JSON.parse(canonicalJson(saved)));
    const again = await f.resources.prepare(
      reopened,
      saveInput(present(reopened.editorSource)),
      "workspace",
    );
    expect(again.editorExposedProperties).toEqual(exposed);
    expect(canonicalJson(draft)).toBe(before);
  });

  it("disconnects both legacy and editor corrections while leaving the previous saved source intact", async () => {
    const { draft, source, text } = fontFixture();
    connect(source);
    text.exposed = ["fontSize"];
    draft.exposedProperties = [
      { id: "native-size", nodeId: text.id, property: "fontSize" },
    ];
    const f = apiFixture(allFonts());
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    expect(saved.exposedProperties).toEqual(draft.exposedProperties);
    const before = canonicalJson(saved);
    const next = structuredClone(present(saved.editorSource));
    delete present(next.document.elements[0]).fieldId;
    const disconnected = await f.resources.prepare(
      saved,
      saveInput(next),
      "workspace",
    );
    expect(disconnected.exposedProperties).toEqual([]);
    expect(disconnected.editorExposedProperties).toEqual([]);
    expect(canonicalJson(saved)).toBe(before);
    const x = present(
      saved.editorExposedProperties?.find((p) => p.property === "x"),
    );
    expect(() =>
      applyEditorOverrides(
        present(disconnected.editorSource),
        disconnected.editorExposedProperties ?? [],
        { [x.id]: 200 },
      ),
    ).toThrow("editor_override_unknown");
  });

  it("does not prepare additional faces or allow corrections through an inherited lock", async () => {
    const { draft, source, text } = fontFixture();
    connect(source);
    source.document.groups = [
      { id: "parent", name: "잠금", locked: true },
      { id: "child", name: "하위", groupId: "parent" },
    ];
    text.groupId = "child";
    const f = apiFixture([]);
    const saved = await f.resources.prepare(
      draft,
      saveInput(source),
      "workspace",
    );
    expect(faceKeys(present(saved.editorSource))).toEqual(["suit:400"]);
    expect(f.fetcher).not.toHaveBeenCalled();
    const x = present(
      saved.editorExposedProperties?.find((p) => p.property === "x"),
    );
    expect(() =>
      applyEditorOverrides(
        present(saved.editorSource),
        saved.editorExposedProperties ?? [],
        { [x.id]: 200 },
      ),
    ).toThrow("editor_override_locked");
  });

  it("keeps legacy family/boolean font preparation available for frozen publications", () => {
    const { source, text } = fontFixture();
    text.fontWeight = 500;
    text.exposed = ["fontFamily", "bold"];
    expect(
      staticEditorRequiredFaces(source.document)
        .map(({ family, weight }) => `${family}:${weight}`)
        .sort(),
    ).toEqual(
      allFonts()
        .map((f) => present(f.registeredKey).replace("-", ":"))
        .sort(),
    );
  });

  it("fails on unavailable registered faces without mutating the previous source", async () => {
    const { draft, source, current } = fontFixture();
    connect(source);
    const f = registeredFixture([current], [current]);
    const before = canonicalJson(draft);
    await expect(
      f.resources.prepare(draft, saveInput(source), "workspace"),
    ).rejects.toThrow("서버에 등록된 서체를 찾을 수 없습니다");
    expect(canonicalJson(draft)).toBe(before);
  });

  it("rejects wrong font bytes and missing registration permission for automatically allowed typography", async () => {
    const { draft, source, current } = fontFixture();
    connect(source);
    const impostor = font("suit", 700);
    impostor.sha256 = "b".repeat(64);
    const unavailable = registeredFixture([current], [impostor]);
    await expect(
      unavailable.resources.prepare(draft, saveInput(source), "workspace"),
    ).rejects.toThrow("서버에 등록된 서체를 찾을 수 없습니다");
    expect(
      unavailable.fetcher.mock.calls.some(([path]) =>
        String(path).endsWith("/assets/fonts"),
      ),
    ).toBe(false);
    const unauthorized = registeredFixture([current], allFonts());
    unauthorized.changeCapabilities(["draft.read", "draft.edit", "asset.use"]);
    await expect(
      unauthorized.resources.prepare(draft, saveInput(source), "workspace"),
    ).rejects.toThrow("선택한 서체를 등록할 권한이 없습니다");
    expect(
      unauthorized.fetcher.mock.calls.some(([path]) =>
        String(path).endsWith("/assets/fonts"),
      ),
    ).toBe(false);
  });
});
