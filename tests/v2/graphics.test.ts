import {
  exposableGraphicProperties,
  findElement,
  GraphicDefinitionRegistry,
  type GraphicRenderRequest,
  inputKey,
  materializeGraphicInstance,
  parseGraphicDefinition,
  parseGraphicInstance,
  rebindGraphicInstance,
  resolveSceneData,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { autoLayoutPair } from "./fixtures/auto-layout";
import { rect } from "./fixtures/compositing";
import { graphicFixture } from "./fixtures/graphics";

function freeze(value: unknown) {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
}

function title(request: GraphicRenderRequest, variant = false) {
  const document = variant
    ? request.definition.variants[0]?.document
    : request.definition.base;
  const node = document && findElement(document.elements, "title");
  if (node?.type !== "text") throw new Error("title missing");
  return node;
}

describe("Whole-graphic definition and instance boundary", () => {
  it("resolves two frozen instances with independent data and no source/result aliasing", () => {
    const first = graphicFixture();
    first.data.values["title-field"] = "첫 번째 이름";
    const second = structuredClone(first);
    second.instance.id = "instance-b";
    second.data.values["title-field"] = "두 번째 이름";
    second.data.values["photo-field"] = {
      type: "asset",
      asset: { id: "alpha-mask", revision: 1 },
    };
    const before = JSON.stringify([first, second]);
    freeze(first);
    freeze(second);
    const a = materializeGraphicInstance(first);
    const b = materializeGraphicInstance(second);
    expect(resolveSceneData(a.input).text.get("title")).toBe("첫 번째 이름");
    expect(resolveSceneData(b.input).text.get("title")).toBe("두 번째 이름");
    expect(resolveSceneData(a.input).images.get("photo")).not.toEqual(
      resolveSceneData(b.input).images.get("photo"),
    );
    expect(findElement(a.input.document.elements, "title")).toMatchObject({
      text: "작성 원본 제목",
    });
    a.input.document.elements.length = 0;
    a.input.data.values["title-field"] = "외부 변경";
    expect(b.input.document.elements).not.toHaveLength(0);
    expect(JSON.stringify([first, second])).toBe(before);
  });

  it("selects a variant explicitly, preserves zero, and removal restores that variant's value", () => {
    const request = graphicFixture();
    request.instance.variantId = "alternate";
    request.instance.overrides = { visibility: 0, "title-size": 64 };
    const changed = materializeGraphicInstance(request);
    expect(JSON.parse(changed.instanceKey).definition).toEqual(
      request.definition,
    );
    expect(
      findElement(changed.input.document.elements, "media-group")?.opacity,
    ).toBe(0);
    expect(findElement(changed.input.document.elements, "title")).toMatchObject(
      { x: 180, fontSize: 64 },
    );
    delete request.instance.overrides["title-size"];
    expect(
      findElement(
        materializeGraphicInstance(request).input.document.elements,
        "title",
      ),
    ).toMatchObject({ fontSize: 52 });
    request.output = { width: 3840, height: 2160, imageQuality: "strict" };
    expect(materializeGraphicInstance(request).provenance.variantId).toBe(
      "alternate",
    );
    request.instance.variantId = null;
    expect(
      findElement(
        materializeGraphicInstance(request).input.document.elements,
        "title",
      )?.x,
    ).toBe(0);
  });

  it("validates every exposed property using scene rules, including normalized crop sums", () => {
    const request = graphicFixture();
    request.definition.variants = [];
    request.definition.base.elements.push(
      rect("panel", 0, 0, 100, 80, "#ffffff"),
    );
    request.definition.exposedProperties.push({
      id: "panel-fill",
      nodeId: "panel",
      property: "fill",
    });
    request.instance.overrides = {
      visibility: 0.5,
      "title-color": "#12345678",
      "title-size": 42,
      "photo-fit": "contain",
      "photo-crop": { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
      "panel-fill": "#112233",
    };
    const result = materializeGraphicInstance(request);
    expect(findElement(result.input.document.elements, "title")).toMatchObject({
      color: "#12345678",
      fontSize: 42,
    });
    expect(findElement(result.input.document.elements, "photo")).toMatchObject({
      fit: "contain",
      crop: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    });
    expect(findElement(result.input.document.elements, "panel")).toMatchObject({
      fill: "#112233",
    });
  });

  it.each([
    ["visibility", -0.1],
    ["visibility", 1.01],
    ["visibility", "0"],
    ["title-size", 0],
    ["title-size", 1_000_001],
    ["title-color", "red"],
    ["title-color", ""],
    ["photo-fit", "crop"],
    ["visibility", null],
    ["photo-crop", { x: 0.8, y: 0, width: 0.3, height: 1 }],
    ["photo-crop", { x: 0, y: 0, width: 0, height: 1 }],
  ])(
    "rejects invalid %s override %# without changing the request",
    (key, value) => {
      const request = graphicFixture();
      Object.assign(request.instance.overrides, { [key as string]: value });
      const before = JSON.stringify(request);
      expect(() => materializeGraphicInstance(request)).toThrow();
      expect(JSON.stringify(request)).toBe(before);
    },
  );

  it.each([
    (r: GraphicRenderRequest) => {
      r.instance.definitionRef.revision++;
    },
    (r: GraphicRenderRequest) => {
      r.instance.definitionRef.id = "missing";
    },
    (r: GraphicRenderRequest) => {
      r.instance.variantId = "missing";
    },
    (r: GraphicRenderRequest) => {
      r.instance.overrides.source = "/unsafe.png";
    },
    (r: GraphicRenderRequest) => {
      Object.assign(r.definition, { schemaVersion: 2 });
    },
    (r: GraphicRenderRequest) => {
      Object.assign(r.definition.base, { schemaVersion: 2 });
    },
    (r: GraphicRenderRequest) => {
      Object.assign(r.instance, { unknown: true });
    },
    (r: GraphicRenderRequest) => {
      Object.assign(r, { runtimeVersion: "scene/future" });
    },
    (r: GraphicRenderRequest) => {
      Object.assign(r, { timeMs: 1 });
    },
  ])(
    "rejects unknown contracts, references and arbitrary patch paths %#",
    (mutate) => {
      const request = graphicFixture();
      mutate(request);
      expect(() => materializeGraphicInstance(request)).toThrow();
    },
  );

  it.each([
    (r: GraphicRenderRequest) => {
      title(r, true).fieldId = null;
    },
    (r: GraphicRenderRequest) => {
      title(r, true).id = "renamed";
    },
    (r: GraphicRenderRequest) => {
      const v = r.definition.variants[0];
      if (v) v.document.width++;
    },
    (r: GraphicRenderRequest) => {
      const v = r.definition.variants[0];
      if (v)
        v.document.fields[0] = {
          id: "title-field",
          label: "제목",
          type: "string",
          required: true,
        };
    },
    (r: GraphicRenderRequest) => {
      const f = r.definition.variants[0]?.document.fonts[0];
      if (f) f.url = "/other.woff2";
    },
    (r: GraphicRenderRequest) => {
      const a = r.definition.variants[0]?.document.assets[0];
      if (a) a.url = "/other.png";
    },
    (r: GraphicRenderRequest) => {
      const v = r.definition.variants[0];
      if (v) r.definition.variants.push(v);
    },
    (r: GraphicRenderRequest) => {
      r.definition.exposedProperties.push({
        id: "visibility",
        nodeId: "title",
        property: "opacity",
      });
    },
    (r: GraphicRenderRequest) => {
      r.definition.exposedProperties.push({
        id: "alias",
        nodeId: "media-group",
        property: "opacity",
      });
    },
    (r: GraphicRenderRequest) => {
      r.definition.exposedProperties.push({
        id: "bad",
        nodeId: "title",
        property: "crop",
      });
    },
    (r: GraphicRenderRequest) => {
      r.definition.exposedProperties.push({
        id: "bad",
        nodeId: "missing",
        property: "opacity",
      });
    },
  ])(
    "rejects variant role/catalog drift and invalid public targets %#",
    (mutate) => {
      const request = graphicFixture();
      mutate(request);
      expect(() => parseGraphicDefinition(request.definition)).toThrow();
    },
  );

  it("allows catalog and tree ordering changes while retaining stable roles", () => {
    const request = graphicFixture();
    const variant = request.definition.variants[0];
    if (!variant) throw new Error("variant missing");
    variant.document.fields.reverse();
    variant.document.assets.reverse();
    const group = variant.document.elements[0];
    if (group?.type !== "group") throw new Error("group missing");
    const child = group.children.pop();
    if (child) variant.document.elements.push(child);
    expect(parseGraphicDefinition(request.definition).variants).toHaveLength(1);
  });

  it("accepts exact variant/property/override bounds and rejects the next entry", () => {
    const request = graphicFixture();
    request.definition.variants = Array.from({ length: 8 }, (_, i) => ({
      id: `variant-${i}`,
      label: "변형",
      document: structuredClone(request.definition.base),
    }));
    expect(parseGraphicDefinition(request.definition).variants).toHaveLength(8);
    request.definition.variants.push({
      id: "too-many",
      label: "변형",
      document: structuredClone(request.definition.base),
    });
    expect(() => parseGraphicDefinition(request.definition)).toThrow();
    request.definition.variants = [];
    request.definition.base.elements = Array.from({ length: 65 }, (_, i) =>
      rect(`panel-${i}`, 0, 0, 10, 10, "#ffffff"),
    );
    request.definition.exposedProperties = Array.from(
      { length: 64 },
      (_, i) => ({
        id: `public-${i}`,
        nodeId: `panel-${i}`,
        property: "opacity" as const,
      }),
    );
    request.instance.overrides = Object.fromEntries(
      Array.from({ length: 64 }, (_, i) => [`public-${i}`, 0]),
    );
    expect(
      materializeGraphicInstance(request).input.document.elements[63]?.opacity,
    ).toBe(0);
    request.instance.overrides.extra = 0;
    expect(() => parseGraphicInstance(request.instance)).toThrow();
    request.definition.exposedProperties.push({
      id: "extra",
      nodeId: "panel-64",
      property: "opacity",
    });
    expect(() => parseGraphicDefinition(request.definition)).toThrow();
  });

  it("preserves __proto__ public and data own keys without prototype mutation", () => {
    const request = graphicFixture();
    request.definition.variants = [];
    request.definition.exposedProperties = [
      { id: "__proto__", nodeId: "title", property: "fontSize" },
    ];
    const field = request.definition.base.fields[0];
    if (!field) throw new Error("field missing");
    field.id = "__proto__";
    title(request).fieldId = "__proto__";
    request.instance.overrides = Object.fromEntries([["__proto__", 72]]);
    request.data.values = Object.fromEntries([["__proto__", "안전한 이름"]]);
    const parsed = parseGraphicInstance(
      JSON.parse(JSON.stringify(request.instance)),
    );
    expect(Object.hasOwn(parsed.overrides, "__proto__")).toBe(true);
    const result = materializeGraphicInstance(request);
    expect(findElement(result.input.document.elements, "title")).toMatchObject({
      fontSize: 72,
    });
    expect(resolveSceneData(result.input).text.get("title")).toBe(
      "안전한 이름",
    );
    expect(Object.getPrototypeOf(parsed.overrides)).toBe(Object.prototype);
  });

  it("keys content and provenance separately, including changes without revision bumps", () => {
    const request = graphicFixture();
    const initial = materializeGraphicInstance(request);
    expect(initial.inputKey).toBe(inputKey(initial.input));
    request.instance.id = "other-instance";
    const other = materializeGraphicInstance(request);
    expect(other.inputKey).toBe(initial.inputKey);
    expect(other.instanceKey).not.toBe(initial.instanceKey);
    title(request, true).fontSize++;
    const variantEdit = materializeGraphicInstance(request);
    expect(variantEdit.inputKey).toBe(other.inputKey);
    expect(variantEdit.instanceKey).not.toBe(other.instanceKey);
    title(request).fontSize++;
    expect(materializeGraphicInstance(request).inputKey).not.toBe(
      initial.inputKey,
    );
    const reordered = Object.fromEntries(Object.entries(request).reverse());
    expect(materializeGraphicInstance(reordered).instanceKey).toBe(
      materializeGraphicInstance(request).instanceKey,
    );
  });

  it("rejects missing or mistyped required data at materialization, not definition parsing", () => {
    const request = graphicFixture();
    request.definition.variants = [];
    request.definition.base.fields[0] = {
      id: "title-field",
      label: "제목",
      type: "string",
      required: true,
    };
    expect(() => parseGraphicDefinition(request.definition)).not.toThrow();
    expect(() => materializeGraphicInstance(request)).toThrow();
    request.data.values["title-field"] = {
      type: "asset",
      asset: { id: "alpha-mask", revision: 1 },
    };
    expect(() => materializeGraphicInstance(request)).toThrow();
    request.data.values["title-field"] = "";
    expect(
      resolveSceneData(materializeGraphicInstance(request).input).text.get(
        "title",
      ),
    ).toBe("");
  });
});

describe("Definition revision adoption and ownership", () => {
  it("keeps a repeated selection unchanged, including the maximum instance revision", () => {
    const request = graphicFixture();
    request.instance.revision = Number.MAX_SAFE_INTEGER;
    const result = rebindGraphicInstance(request, request.definition);
    expect(result.request).toEqual(request);
    expect(result.instanceKey).toBe(
      materializeGraphicInstance(request).instanceKey,
    );
  });

  it("enforces ID/revision and override-object boundaries before resolving a scene", () => {
    const instance = graphicFixture().instance;
    instance.id = "a".repeat(160);
    instance.revision = Number.MAX_SAFE_INTEGER;
    expect(parseGraphicInstance(instance).id).toHaveLength(160);
    expect(() =>
      parseGraphicInstance({ ...instance, id: "a".repeat(161) }),
    ).toThrow();
    expect(() =>
      parseGraphicInstance({
        ...instance,
        revision: Number.MAX_SAFE_INTEGER + 1,
      }),
    ).toThrow();
    for (const overrides of [
      null,
      [],
      0,
      { visibility: Number.NaN },
      { visibility: Infinity },
      { visibility: undefined },
    ])
      expect(() => parseGraphicInstance({ ...instance, overrides })).toThrow();
    expect(
      parseGraphicInstance({ ...instance, overrides: Object.create(null) })
        .overrides,
    ).toEqual({});
  });

  it("tracks data and output changes without changing authored definition or instance revisions", () => {
    const request = graphicFixture();
    const authored = JSON.stringify([request.definition, request.instance]);
    const first = materializeGraphicInstance(request);
    request.data.revision++;
    request.data.values["title-field"] = "새 이름";
    const dataChanged = materializeGraphicInstance(request);
    expect(dataChanged.instanceKey).not.toBe(first.instanceKey);
    expect(dataChanged.inputKey).not.toBe(first.inputKey);
    expect(dataChanged.provenance).toEqual(first.provenance);
    request.output.width = 3840;
    request.output.height = 2160;
    const outputChanged = materializeGraphicInstance(request);
    expect(outputChanged.inputKey).not.toBe(dataChanged.inputKey);
    expect(outputChanged.provenance).toEqual(first.provenance);
    expect(JSON.stringify([request.definition, request.instance])).toBe(
      authored,
    );
  });

  it("adopts a revision explicitly while preserving variant, override, data and old instance", () => {
    const request = graphicFixture();
    request.instance.variantId = "alternate";
    request.instance.overrides["title-color"] = "#abcdef";
    request.data.values["title-field"] = "그대로 유지";
    const next = structuredClone(request.definition);
    next.revision++;
    const before = JSON.stringify(request);
    freeze(request);
    const result = rebindGraphicInstance(request, next);
    expect(result.request.instance).toMatchObject({
      revision: 2,
      variantId: "alternate",
      definitionRef: { revision: 2 },
    });
    expect(result.request.data).toEqual(request.data);
    expect(result.request.instance.overrides).toEqual(
      request.instance.overrides,
    );
    expect(JSON.stringify(request)).toBe(before);
  });

  it.each([
    "field",
    "property",
    "variant",
    "conflict",
    "revision-overflow",
  ] as const)("rejects incompatible revision adoption: %s", (change) => {
    const request = graphicFixture();
    request.instance.variantId = "alternate";
    const next = structuredClone(request.definition);
    next.revision++;
    if (change === "field") {
      for (const doc of [next.base, ...next.variants.map((v) => v.document)]) {
        const field = doc.fields[0];
        if (field?.type === "string") field.default = "다른 기본값";
      }
    }
    if (change === "property") next.exposedProperties.pop();
    if (change === "variant") next.variants = [];
    if (change === "conflict") {
      next.revision--;
      next.base.background = "#ffffff";
    }
    if (change === "revision-overflow")
      request.instance.revision = Number.MAX_SAFE_INTEGER;
    const before = JSON.stringify(request);
    expect(() => rebindGraphicInstance(request, next)).toThrow();
    expect(JSON.stringify(request)).toBe(before);
  });

  it("rejects content conflicts while leased, copies each lease, and releases idempotently", () => {
    const definition = graphicFixture().definition;
    const registry = new GraphicDefinitionRegistry();
    const a = registry.acquire(definition);
    const b = registry.acquire(
      Object.fromEntries(Object.entries(definition).reverse()),
    );
    expect(registry.size).toBe(1);
    a.definition.base.elements.length = 0;
    expect(b.definition.base.elements).not.toHaveLength(0);
    const conflicting = structuredClone(definition);
    conflicting.base.background = "#ffffff";
    expect(() => registry.acquire(conflicting)).toThrow(
      /definition_revision_conflict/,
    );
    a.release();
    a.release();
    expect(registry.size).toBe(1);
    b.release();
    expect(registry.size).toBe(0);
    // This is a live registry, not permanent revision history.
    const fresh = registry.acquire(conflicting);
    expect(registry.size).toBe(1);
    a.release();
    expect(registry.size).toBe(1);
    fresh.release();
    expect(registry.size).toBe(0);
  });

  it("retains independent revisions and never retains an invalid definition", () => {
    const definition = graphicFixture().definition;
    const registry = new GraphicDefinitionRegistry();
    expect(() =>
      registry.acquire({ ...definition, schemaVersion: 99 }),
    ).toThrow();
    expect(registry.size).toBe(0);
    const original = registry.acquire(definition);
    definition.revision++;
    const next = registry.acquire(definition);
    expect(registry.size).toBe(2);
    expect(original.definition.revision).toBe(1);
    original.release();
    expect(registry.size).toBe(1);
    next.release();
    expect(registry.size).toBe(0);
  });

  it("exposes position only on a freely placed node, never on a layout child", () => {
    const request = graphicFixture();
    request.definition.variants = [];
    const title = findElement(request.definition.base.elements, "title");
    if (title?.type !== "text") throw new Error("title missing");
    expect(title.layoutItem).toBeNull();
    request.definition.exposedProperties.push(
      { id: "title-x", nodeId: "title", property: "x" },
      { id: "title-y", nodeId: "title", property: "y" },
      { id: "title-spacing", nodeId: "title", property: "letterSpacing" },
      { id: "title-wrap", nodeId: "title", property: "wrap" },
    );
    request.instance.overrides = {
      "title-x": 240,
      "title-y": 96,
      "title-spacing": -4.5,
      "title-wrap": "none",
    };
    const resolved = materializeGraphicInstance(request);
    expect(
      findElement(resolved.input.document.elements, "title"),
    ).toMatchObject({ x: 240, y: 96, letterSpacing: -4.5, wrap: "none" });
    // The definition is untouched by resolving an instance.
    expect(
      findElement(request.definition.base.elements, "title"),
    ).toMatchObject({ x: 0, letterSpacing: title.letterSpacing });
    // Values still pass through the scene rules.
    request.instance.overrides = { "title-spacing": 500 };
    expect(() => materializeGraphicInstance(request)).toThrow();
    request.instance.overrides = { "title-wrap": "sometimes" };
    expect(() => materializeGraphicInstance(request)).toThrow();
  });

  it("refuses to expose position on an automatic layout child", () => {
    const [request] = autoLayoutPair();
    const flow = [
      ...(function* walk(elements): Generator<{ id: string }> {
        for (const node of elements) {
          if (node.layoutItem !== null) yield node;
          if (node.type === "group") yield* walk(node.children);
        }
      })(request.definition.base.elements),
    ];
    expect(flow.length).toBeGreaterThan(0);
    const target = flow[0];
    if (!target) throw new Error("no flow item in the fixture");
    request.definition.exposedProperties = [
      { id: "flow-x", nodeId: target.id, property: "x" },
    ];
    // Rejected while saving the definition, not late at instance resolution.
    expect(() => parseGraphicDefinition(request.definition)).toThrow(
      /공개할 수 없는 속성/,
    );
    request.definition.exposedProperties = [
      { id: "flow-opacity", nodeId: target.id, property: "opacity" },
    ];
    expect(() => parseGraphicDefinition(request.definition)).not.toThrow();
  });

  it("treats a variant that changes placement mode as a different role", () => {
    const request = graphicFixture();
    request.definition.exposedProperties = [];
    const variant = request.definition.variants[0];
    if (!variant) throw new Error("variant missing");
    const parent = variant.document.elements[0];
    const title = findElement(variant.document.elements, "title");
    if (parent?.type !== "group" || title?.type !== "text")
      throw new Error("fixture shape changed");
    const axis = { mode: "fixed" as const, min: 1, max: 1_000_000 };
    // A free node in the base must not become a layout child in a variant, or an
    // exposed position checked against the base would be silently discarded.
    // A flow item needs its parent to lay out, so both are set together.
    parent.layout = {
      direction: "row",
      gap: 16,
      padding: { left: 0, right: 0, top: 0, bottom: 0 },
      align: "start",
    };
    for (const child of parent.children) {
      child.layoutItem = { width: axis, height: axis };
      child.x = 0;
      child.y = 0;
      child.rotationDeg = 0;
    }
    title.layoutText = { overflow: "error", maxLines: 2 };
    expect(() => parseGraphicDefinition(request.definition)).toThrow(
      /변형 노드 역할/,
    );
    // Returning the variant to free placement makes it a valid variant again.
    parent.layout = null;
    for (const child of parent.children) child.layoutItem = null;
    expect(() => parseGraphicDefinition(request.definition)).not.toThrow();
  });

  it("offers exactly the properties a definition would accept per node", () => {
    const request = graphicFixture();
    const text = title(request);
    expect(exposableGraphicProperties(text)).toEqual([
      "opacity",
      "color",
      "fontSize",
      "letterSpacing",
      "wrap",
      "x",
      "y",
    ]);
    const box = rect("box", 0, 0, 10, 10, "#ffffff");
    expect(exposableGraphicProperties(box)).toEqual([
      "opacity",
      "fill",
      "x",
      "y",
    ]);
    // Whatever is offered must survive definition validation, and nothing else may.
    for (const property of exposableGraphicProperties(text)) {
      request.definition.exposedProperties = [
        { id: `offered-${property}`, nodeId: text.id, property },
      ];
      expect(() => parseGraphicDefinition(request.definition)).not.toThrow();
    }
    const [flowRequest] = autoLayoutPair();
    const flow = [
      ...(function* walk(elements): Generator<{
        id: string;
        layoutItem: unknown;
      }> {
        for (const node of elements) {
          if (node.layoutItem !== null) yield node;
          if (node.type === "group") yield* walk(node.children);
        }
      })(flowRequest.definition.base.elements),
    ];
    const child = findElement(
      flowRequest.definition.base.elements,
      flow[0]?.id ?? "",
    );
    if (!child) throw new Error("no flow item in the fixture");
    expect(exposableGraphicProperties(child)).not.toContain("x");
    expect(exposableGraphicProperties(child)).not.toContain("y");
  });
});
