import {
  applyGraphicDraftEdit,
  canonicalJson,
  findElement,
  formatTextRange,
  type GraphicDraft,
  type GraphicUsage,
  graphicDataAssetsSchema,
  inspectGraphicDraft,
  isCuesheetGraphic,
  isCuesheetSection,
  materializeGraphicTrial,
  materializeGraphicUsage,
  parseCuesheetItem,
  parseGraphicDraft,
  parseGraphicPublication,
  parseGraphicUsage,
  prepareGraphicPublication,
  resolveSceneData,
  validateGraphicUsage,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { authoringFixture } from "./fixtures/authoring";

function freeze(value: unknown) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
}
function required<T>(value: T | null | undefined): T {
  if (value === undefined || value === null)
    throw new Error("missing fixture value");
  return value;
}
function title(draft: GraphicDraft) {
  const node = findElement(draft.scene.elements, "title");
  if (node?.type !== "text") throw new Error("missing title");
  return node;
}

describe("Authoring drafts and publication candidates", () => {
  it("preserves typed incomplete work but blocks compilation without inventing defaults", () => {
    const { draft } = authoringFixture();
    const field = draft.scene.fields[0];
    if (!field) throw new Error("missing field");
    delete field.default;
    title(draft).fieldId = "not-yet-connected";
    draft.form = [];
    const before = canonicalJson(draft);
    const stored = parseGraphicDraft(draft);
    expect(canonicalJson(stored)).toBe(before);
    expect(
      inspectGraphicDraft(stored).filter((item) => item.severity === "error")
        .length,
    ).toBeGreaterThan(1);
    expect(() => prepareGraphicPublication(stored, 1, 1)).toThrow();
    expect(canonicalJson(draft)).toBe(before);
  });

  it("preserves missing fonts/assets and invalid layout relationships for diagnosis, not rendering", () => {
    const { draft } = authoringFixture();
    draft.scene.fonts = [];
    draft.scene.assets = [];
    title(draft).layoutItem = {
      width: { mode: "fixed", min: 1, max: 1000 },
      height: { mode: "fixed", min: 1, max: 1000 },
    };
    expect(parseGraphicDraft(draft).scene.assets).toEqual([]);
    expect(
      inspectGraphicDraft(draft).some(
        (issue) => issue.code === "definition_invalid",
      ),
    ).toBe(true);
    expect(() => prepareGraphicPublication(draft, 1, 1)).toThrow();
  });

  it.each([
    (draft: GraphicDraft) => Object.assign(draft, { schemaVersion: 2 }),
    (draft: GraphicDraft) =>
      Object.assign(draft, { trialData: { name: "방송 원고" } }),
    (draft: GraphicDraft) => Object.assign(draft.scene, { schemaVersion: 4 }),
    (draft: GraphicDraft) => Object.assign(title(draft), { arbitrary: true }),
    (draft: GraphicDraft) => {
      title(draft).width = Number.NaN;
    },
    (draft: GraphicDraft) => {
      draft.scene.elements.push(required(draft.scene.elements[0]));
    },
    (draft: GraphicDraft) => {
      draft.scene.fields.push({ ...required(draft.scene.fields[0]) });
    },
    (draft: GraphicDraft) => {
      draft.form.push({ ...required(draft.form[0]) });
    },
    (draft: GraphicDraft) => {
      draft.metadata.programIds.push("weekend");
    },
    (draft: GraphicDraft) => {
      draft.basePublication = { id: "foreign", revision: 1 };
    },
  ])("rejects unsafe or ambiguous draft structure %#", (mutate) => {
    const { draft } = authoringFixture();
    mutate(draft);
    expect(() => parseGraphicDraft(draft)).toThrow();
  });

  it("rejects cycles, excessive depth and node limits before recursive parsing", () => {
    const { draft } = authoringFixture();
    const root = draft.scene.elements[0];
    if (root?.type !== "group") throw new Error("missing group");
    root.children.push(root);
    expect(() => parseGraphicDraft(draft)).toThrow(/순환/);
    root.children.pop();
    root.children = Array.from({ length: 1001 }, (_, i) => ({
      ...title(draft),
      id: `node-${i}`,
    }));
    expect(() => parseGraphicDraft(draft)).toThrow(/노드/);
    root.children = [];
    let parent = root;
    for (let index = 0; index < 20; index++) {
      const child = { ...root, id: `group-${index}`, children: [] };
      parent.children = [child];
      parent = child;
    }
    expect(() => parseGraphicDraft(draft)).toThrow(/깊이/);
  });

  it("keeps field identities and original snapshots across a conditional edit and publication", () => {
    const { draft } = authoringFixture();
    const before = canonicalJson(draft);
    const next = parseGraphicDraft(draft);
    next.metadata.title = "새 이름";
    next.form.reverse();
    required(next.scene.fields[0]).label = "출연자 이름";
    freeze(draft);
    const changed = applyGraphicDraftEdit(draft, next, 1);
    expect(changed.revision).toBe(2);
    expect(required(changed.scene.fields[0]).id).toBe(
      required(draft.scene.fields[0]).id,
    );
    const candidate = prepareGraphicPublication(changed, 2, 1);
    expect(candidate.sourceDraft).toEqual({ id: "draft-a", revision: 2 });
    expect(required(candidate.form[0]).fieldId).toBe("photo-field");
    candidate.definition.base.elements = [];
    expect(changed.scene.elements.length).toBeGreaterThan(0);
    expect(canonicalJson(draft)).toBe(before);
  });

  it("does not overwrite a stale draft, transfer its owner/baseline or overflow revisions", () => {
    const { draft } = authoringFixture();
    expect(() => applyGraphicDraftEdit(draft, draft, 0)).toThrow(
      /revision_conflict/,
    );
    expect(() =>
      applyGraphicDraftEdit(draft, { ...draft, workspaceId: "other" }, 1),
    ).toThrow(/identity/);
    expect(() =>
      applyGraphicDraftEdit(
        draft,
        { ...draft, basePublication: { id: draft.graphicId, revision: 1 } },
        1,
      ),
    ).toThrow(/baseline/);
    const full = { ...draft, revision: Number.MAX_SAFE_INTEGER };
    expect(() => applyGraphicDraftEdit(full, full, full.revision)).toThrow(
      /exhausted/,
    );
    expect(() => prepareGraphicPublication(draft, 0, 1)).toThrow(
      /revision_conflict/,
    );
    expect(() => prepareGraphicPublication(draft, 1, 0)).toThrow(
      /revision_conflict/,
    );
    draft.basePublication = { id: draft.graphicId, revision: 3 };
    expect(() => prepareGraphicPublication(draft, 1, 3)).toThrow(
      /revision_conflict/,
    );
  });

  it("rejects mismatched form/element/semantic metadata but diagnoses an unbound field as a warning", () => {
    const { draft } = authoringFixture();
    required(draft.form[0]).semanticId = "person-name";
    required(draft.elementMetadata[0]).nodeId = "missing";
    const diagnostics = inspectGraphicDraft(draft);
    expect(diagnostics.map((item) => item.code)).toEqual(
      expect.arrayContaining(["form_invalid", "element_metadata_invalid"]),
    );
    draft.metadata.purposeRef = { programId: "weekend", id: "person-intro" };
    required(draft.elementMetadata[0]).nodeId = "title";
    title(draft).fieldId = null;
    expect(
      inspectGraphicDraft(draft).some(
        (item) => item.code === "unbound_field" && item.severity === "warning",
      ),
    ).toBe(true);
    expect(
      required(prepareGraphicPublication(draft, 1, 1).form[0]).semanticId,
    ).toBe("person-name");
  });

  it("never publishes field-specific sample runs; fixed content runs remain valid", () => {
    const { draft } = authoringFixture();
    const node = title(draft);
    node.textFormatting = formatTextRange(node.text, null, 0, 2, {
      color: "#ff0000",
    });
    expect(parseGraphicDraft(draft).scene).toBeDefined();
    expect(() => prepareGraphicPublication(draft, 1, 1)).toThrow(
      /bound_formatting/,
    );
    node.fieldId = null;
    expect(
      findElement(
        prepareGraphicPublication(draft, 1, 1).definition.base.elements,
        "title",
      ),
    ).toMatchObject({ textFormatting: node.textFormatting });
    const { publication } = authoringFixture();
    const publishedText = findElement(
      publication.definition.base.elements,
      "title",
    );
    if (publishedText?.type !== "text") throw new Error("missing text");
    publishedText.textFormatting = node.textFormatting;
    expect(() => parseGraphicPublication(publication)).toThrow(/시험 사례/);
  });
});

describe("Typed usage and request-local asset resolution", () => {
  it("allows incomplete typed input to be saved but rejects missing/blank required data at rendering", () => {
    const { draft, usage, render } = authoringFixture();
    const field = required(draft.scene.fields[0]);
    field.required = true;
    delete field.default;
    render.publication = prepareGraphicPublication(draft, 1, 1);
    usage.data.values = {};
    expect(
      validateGraphicUsage(render.publication, usage).usage.data.values,
    ).toEqual({});
    expect(() => materializeGraphicUsage(render)).toThrow(/field_required/);
    usage.data.values["title-field"] = "　 \n";
    expect(() => materializeGraphicUsage(render)).toThrow(/field_required/);
    usage.data.values["title-field"] = "이바다";
    expect(
      resolveSceneData(materializeGraphicUsage(render).input).text.get("title"),
    ).toBe("이바다");
  });

  it("preserves explicit empty values instead of falling back, including own __proto__ field IDs", () => {
    const { draft, usage, render } = authoringFixture();
    required(draft.scene.fields[0]).id = "__proto__";
    required(draft.form[0]).fieldId = "__proto__";
    title(draft).fieldId = "__proto__";
    render.publication = prepareGraphicPublication(draft, 1, 1);
    usage.data.values = JSON.parse('{"__proto__":""}');
    const parsed = parseGraphicUsage(usage);
    expect(Object.hasOwn(parsed.data.values, "__proto__")).toBe(true);
    expect(
      resolveSceneData(materializeGraphicUsage(render).input).text.get("title"),
    ).toBe("");
  });

  it.each([
    (usage: GraphicUsage) => {
      usage.workspaceId = "other";
    },
    (usage: GraphicUsage) => {
      usage.instance.definitionRef.revision++;
    },
    (usage: GraphicUsage) => {
      usage.data.values.unknown = "unknown";
    },
    (usage: GraphicUsage) => {
      usage.data.values["photo-field"] = "url";
    },
    (usage: GraphicUsage) => {
      usage.instance.overrides.unknown = "#ffffff";
    },
    (usage: GraphicUsage) => {
      usage.instance.overrides["title-size"] = -1;
    },
    (usage: GraphicUsage) => {
      usage.instance.variantId = "missing";
    },
    (usage: GraphicUsage) => {
      usage.parentId = usage.id;
    },
    (usage: GraphicUsage) => {
      Object.assign(usage.data.values, { "photo-field": null });
    },
  ])(
    "rejects foreign, unknown, incorrectly typed or unsupported usage %#",
    (mutate) => {
      const { publication, usage } = authoringFixture();
      mutate(usage);
      expect(() => validateGraphicUsage(publication, usage)).toThrow();
    },
  );

  it("tells a section apart from a graphic item without weakening either", () => {
    const { usage } = authoringFixture();
    const divider = {
      schemaVersion: 1 as const,
      kind: "section" as const,
      workspaceId: usage.workspaceId,
      cuesheetId: usage.cuesheetId,
      id: "opening",
      revision: 1,
      title: "1부",
      parentId: null,
    };
    const parsedSection = parseCuesheetItem(divider);
    expect(isCuesheetSection(parsedSection)).toBe(true);
    expect(isCuesheetGraphic(parsedSection)).toBe(false);
    const parsedGraphic = parseCuesheetItem(usage);
    expect(isCuesheetSection(parsedGraphic)).toBe(false);
    expect(isCuesheetGraphic(parsedGraphic)).toBe(true);
    // A graphic item is unchanged by the union: it still carries no kind at all.
    expect(canonicalJson(parsedGraphic)).toBe(canonicalJson(usage));
    // Neither branch accepts a mixture, so a divider can never name a publication.
    expect(() =>
      parseCuesheetItem({ ...divider, instance: usage.instance }),
    ).toThrow();
    expect(() => parseCuesheetItem({ ...usage, kind: "section" })).toThrow();
    // A section groups by position, so it cannot be nested.
    expect(() =>
      parseCuesheetItem({ ...divider, parentId: "other" }),
    ).toThrow();
    // It carries no output of its own, so there is nothing to render from it.
    expect(() => parseGraphicUsage(divider)).toThrow();
  });

  it("adds a new photo only to the derived scene and keeps two frozen usages independent", () => {
    const { render } = authoringFixture();
    const request = {
      ...render,
      dataAssets: {
        ...render.dataAssets,
        assets: [
          { id: "new-photo", revision: 2, url: "/alpha-mask.png" },
          { id: "unused-photo", revision: 1, url: "/unused.png" },
        ],
      },
    };
    request.usage.data.values["photo-field"] = {
      type: "asset",
      asset: { id: "new-photo", revision: 2 },
    };
    const before = canonicalJson(request);
    freeze(request);
    const first = materializeGraphicUsage(request);
    expect(
      first.input.document.assets.some((asset) => asset.id === "new-photo"),
    ).toBe(true);
    expect(
      first.input.document.assets.some((asset) => asset.id === "unused-photo"),
    ).toBe(false);
    expect(first.provenance.definitionRef).toEqual(
      request.usage.instance.definitionRef,
    );
    const secondRequest = JSON.parse(before);
    secondRequest.usage.id = "item-b";
    secondRequest.usage.instance.id = "instance-b";
    secondRequest.usage.data.values["title-field"] = "다른 출연자";
    const second = materializeGraphicUsage(secondRequest);
    first.input.document.elements.length = 0;
    expect(second.input.document.elements.length).toBeGreaterThan(0);
    expect(first.authoringKey).not.toBe(second.authoringKey);
    expect(canonicalJson(request)).toBe(before);
    expect(
      request.publication.definition.base.assets.some(
        (asset) => asset.id === "new-photo",
      ),
    ).toBe(false);
  });

  it("validates manifest scope, source URL, duplicates, missing sources and conflicting revisions", () => {
    const { render } = authoringFixture();
    expect(() =>
      materializeGraphicUsage({
        ...render,
        dataAssets: { ...render.dataAssets, workspaceId: "other" },
      }),
    ).toThrow(/workspace/);
    expect(() =>
      graphicDataAssetsSchema.parse({
        ...render.dataAssets,
        assets: [{ id: "x", revision: 1, url: "javascript:alert(1)" }],
      }),
    ).toThrow();
    const asset = required(render.publication.definition.base.assets[0]);
    expect(() =>
      graphicDataAssetsSchema.parse({
        ...render.dataAssets,
        assets: [asset, asset],
      }),
    ).toThrow();
    render.usage.data.values["photo-field"] = {
      type: "asset",
      asset: { id: "missing", revision: 1 },
    };
    expect(() => materializeGraphicUsage(render)).toThrow(/asset_missing/);
    render.usage.data.values["photo-field"] = {
      type: "asset",
      asset: { id: asset.id, revision: asset.revision },
    };
    expect(() =>
      materializeGraphicUsage({
        ...render,
        dataAssets: {
          ...render.dataAssets,
          assets: [{ ...asset, url: "/changed.png" }],
        },
      }),
    ).toThrow(/catalog_conflict/);
    render.usage.data.values["photo-field"] = {
      type: "asset",
      asset: { id: asset.id, revision: asset.revision + 1 },
    };
    expect(() => materializeGraphicUsage(render)).toThrow(
      /conflicting_revision/,
    );
  });

  it("resolves a data image family and pins the complete referenced variant closure", () => {
    const { render } = authoringFixture();
    render.usage.data.values["photo-field"] = {
      type: "family",
      family: { id: "fresh-family", revision: 1 },
    };
    const family = {
      id: "fresh-family",
      revision: 1,
      compositionId: "portrait",
      canonicalWidth: 100,
      canonicalHeight: 100,
      variants: [
        {
          id: "hd",
          asset: { id: "fresh-photo", revision: 1 },
          pixelWidth: 100,
          pixelHeight: 100,
          sha256: "0".repeat(64),
          compositionId: "portrait",
          orientation: "normalized" as const,
        },
      ],
    };
    const dataAssets = {
      ...render.dataAssets,
      assets: [{ id: "fresh-photo", revision: 1, url: "/alpha-mask.png" }],
      assetFamilies: [family],
    };
    const input = materializeGraphicUsage({ ...render, dataAssets }).input;
    expect(input.document.assetFamilies.at(-1)).toEqual(family);
    expect(input.document.assets.at(-1)?.id).toBe("fresh-photo");
    expect(() =>
      materializeGraphicUsage({
        ...render,
        dataAssets: { ...dataAssets, assets: [] },
      }),
    ).toThrow(/asset_missing/);
  });

  it("rejects extra/legacy envelopes, and changes input identity with a new photo revision", () => {
    const { render } = authoringFixture();
    expect(() =>
      materializeGraphicUsage({ ...render, schemaVersion: 2 }),
    ).toThrow();
    expect(() =>
      materializeGraphicUsage({ ...render, userIsAdmin: true }),
    ).toThrow();
    expect(() => materializeGraphicUsage({ ...render, timeMs: 1 })).toThrow();
    const first = materializeGraphicUsage(render);
    const request = {
      ...render,
      dataAssets: {
        ...render.dataAssets,
        assets: [{ id: "new-photo", revision: 1, url: "/alpha-mask.png" }],
      },
    };
    request.usage.data.values["photo-field"] = {
      type: "asset",
      asset: { id: "new-photo", revision: 1 },
    };
    const second = materializeGraphicUsage(request);
    expect(second.inputKey).not.toBe(first.inputKey);
    required(request.dataAssets.assets[0]).revision++;
    request.usage.data.values["photo-field"].asset.revision++;
    expect(materializeGraphicUsage(request).inputKey).not.toBe(second.inputKey);
  });

  it("keeps trial-only runs out of publication and actual usage; stale source and wrong targets fail", () => {
    const { render } = authoringFixture();
    const before = canonicalJson(render);
    const text = "시험 이름";
    const formatting = required(
      formatTextRange(text, null, 0, 2, { color: "#ff0000" }),
    );
    const trial = {
      schemaVersion: 1,
      workspaceId: "workspace-a",
      graphicId: render.publication.definition.id,
      revision: 1,
      data: { revision: 1, values: { "title-field": text } },
      formatting: [{ nodeId: "title", formatting }],
    };
    const { usage: _, ...common } = render;
    const result = materializeGraphicTrial({ ...common, trial });
    expect(findElement(result.input.document.elements, "title")).toMatchObject({
      textFormatting: formatting,
    });
    expect(
      findElement(
        materializeGraphicUsage(render).input.document.elements,
        "title",
      ),
    ).toMatchObject({ textFormatting: null });
    expect(canonicalJson(render)).toBe(before);
    trial.data.values["title-field"] = "다른 이름";
    expect(() => materializeGraphicTrial({ ...common, trial })).toThrow(
      /서식 원문/,
    );
    trial.data.values["title-field"] = text;
    required(trial.formatting[0]).nodeId = "photo";
    expect(() => materializeGraphicTrial({ ...common, trial })).toThrow(
      /target_invalid/,
    );
    trial.workspaceId = "other";
    expect(() => materializeGraphicTrial({ ...common, trial })).toThrow(
      /target_mismatch/,
    );
  });
});
