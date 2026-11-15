import { readFileSync } from "node:fs";
import {
  findElement,
  inputKey,
  MAX_SCENE_EFFECTS,
  parseRenderInput,
  type RenderInput,
  RUNTIME_VERSION,
  resolveSceneData,
  sceneDocumentSchema,
  upgradeSceneDocumentV2,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { group, nestedFixture } from "./fixtures/nested";
import { fixture, legacyFixture } from "./fixtures/scene";

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("fixture entry missing");
  return value;
}

function imageNode(input: RenderInput) {
  const node = findElement(input.document.elements, "pattern");
  if (node?.type !== "image") throw new Error("image fixture missing");
  return node;
}
function titleNode(input: RenderInput) {
  const node = findElement(input.document.elements, "title");
  if (node?.type !== "text") throw new Error("text fixture missing");
  return node;
}
function mediaInput() {
  const input = nestedFixture();
  input.document.assetFamilies.push({
    id: "photos",
    revision: 1,
    compositionId: "pattern",
    canonicalWidth: 600,
    canonicalHeight: 300,
    variants: [
      {
        id: "original",
        asset: { id: "test-pattern", revision: 1 },
        pixelWidth: 600,
        pixelHeight: 300,
        compositionId: "pattern",
        orientation: "normalized",
        sha256:
          "b0eb5bb92ddd2c2e3fdf47c1c8e0016e035e7b8d81c0ed186259a7088748788f",
      },
    ],
  });
  input.document.fields.push(
    { id: "name", label: "이름", type: "string", required: true },
    { id: "photo", label: "사진", type: "image", required: true },
  );
  titleNode(input).fieldId = "name";
  imageNode(input).fieldId = "photo";
  input.data.values.name = "홍길동";
  input.data.values.photo = {
    type: "family",
    family: { id: "photos", revision: 1 },
  };
  return input;
}

describe("schema 3 compatibility and executable example", () => {
  it("normalizes schema 1/2/3 to the same fields, document and input key", () => {
    const v1 = legacyFixture();
    const v2 = {
      ...v1,
      document: {
        ...v1.document,
        schemaVersion: 2,
        elements: v1.document.elements.map((node) => ({
          ...node,
          rotationDeg: 0,
          origin: { x: 0.5, y: 0.5 },
          clip: null,
        })),
      },
    };
    const normalized = parseRenderInput(v2);
    expect(normalized).toEqual(fixture());
    expect(upgradeSceneDocumentV2(v2.document)).toEqual(normalized.document);
    expect(normalized.document.fields).toEqual([
      { id: "subtitle", label: "subtitle", type: "string", required: true },
    ]);
    expect(imageNode(normalized).source).toEqual({
      type: "asset",
      asset: { id: "test-pattern", revision: 1 },
    });
    expect(inputKey(v1)).toBe(inputKey(v2));
    expect(inputKey(v2)).toBe(inputKey(normalized));
    expect(() => upgradeSceneDocumentV2(v1.document)).toThrow();
    Object.assign(v2.document.elements[0] ?? {}, { opacity: 1 });
    expect(() => parseRenderInput(v2)).toThrow();
  });
  it("upgrades repeated and nested legacy keys once, in code-unit order", () => {
    const input = legacyFixture();
    const title = input.document.elements[1];
    if (!title) throw new Error("fixture missing");
    Object.assign(title, { dataKey: "A" });
    input.document.elements.push({ ...title, id: "another" });
    const value = parseRenderInput({
      ...input,
      data: { revision: 1, values: { ...input.data.values, A: "동일" } },
    });
    expect(value.document.fields.map((field) => field.id)).toEqual([
      "A",
      "subtitle",
    ]);
    expect(resolveSceneData(value).text.get("title")).toBe("동일");
    expect(resolveSceneData(value).text.get("another")).toBe("동일");
  });
  it("accepts the full schema 3 JSON example in the implementation specification", () => {
    const doc = readFileSync(
      new URL("../../docs/v2/static-media-effects-spec.md", import.meta.url),
      "utf8",
    );
    const example = doc.match(/```json\s*\n([\s\S]*?)```/);
    if (!example?.[1]) throw new Error("JSON example missing");
    const input = parseRenderInput(JSON.parse(example[1]));
    expect(input.document.schemaVersion).toBe(5);
    expect(resolveSceneData(input).images.get("photo-node")).toEqual({
      type: "family",
      family: { id: "pattern-family", revision: 1 },
    });
  });
  it.each([
    "scene/0.1.0",
    "scene/0.2.0",
    "scene/0.3.0",
    "scene/0.4.0",
    "scene/0.5.0",
    "scene/0.6.0",
    "scene/999.0.0",
  ])("rejects runtime %s", (runtimeVersion) => {
    expect(() => parseRenderInput({ ...fixture(), runtimeVersion })).toThrow();
  });
  it("accepts the current runtime contract", () => {
    expect(
      parseRenderInput({ ...fixture(), runtimeVersion: RUNTIME_VERSION })
        .runtimeVersion,
    ).toBe(RUNTIME_VERSION);
  });
  it("requires new fields and explicit output quality without coercion", () => {
    for (const key of ["fields", "assetFamilies"]) {
      const input = fixture();
      Reflect.deleteProperty(input.document, key);
      expect(() => parseRenderInput(input)).toThrow();
    }
    for (const key of ["opacity", "blendMode", "mask", "effects"]) {
      const input = fixture();
      Reflect.deleteProperty(titleNode(input), key);
      expect(() => parseRenderInput(input)).toThrow();
    }
    const input = fixture();
    Reflect.deleteProperty(input.output, "imageQuality");
    expect(() => parseRenderInput(input)).toThrow();
  });
});

describe("semantic fields and independent resolved data", () => {
  it("preserves own prototype-named keys as ordinary data without changing the output prototype", () => {
    const input = fixture();
    input.document.fields.push({
      id: "__proto__",
      label: "명시적 키",
      type: "string",
      required: false,
      default: "기본값",
    });
    titleNode(input).fieldId = "__proto__";
    Object.defineProperty(input.data.values, "__proto__", {
      value: "명시 값",
      enumerable: true,
    });
    const parsed = parseRenderInput(input);
    expect(Object.hasOwn(parsed.data.values, "__proto__")).toBe(true);
    expect(Object.getPrototypeOf(parsed.data.values)).toBe(Object.prototype);
    expect(resolveSceneData(input).text.get("title")).toBe("명시 값");
    expect(inputKey(input)).toBe(inputKey(JSON.parse(JSON.stringify(input))));
  });
  it("resolves two data sets without mutating or aliasing the original document or data", () => {
    const first = mediaInput(),
      before = structuredClone(first);
    const second = structuredClone(first);
    second.data.values.name = "다른 기사";
    second.data.values.photo = {
      type: "asset",
      asset: { id: "test-pattern", revision: 1 },
    };
    const a = resolveSceneData(first),
      b = resolveSceneData(second);
    expect(a.text.get("title")).toBe("홍길동");
    expect(b.text.get("title")).toBe("다른 기사");
    expect(a.images.get("pattern")?.type).toBe("family");
    expect(b.images.get("pattern")?.type).toBe("asset");
    const resolvedImage = a.images.get("pattern");
    if (resolvedImage?.type === "family") resolvedImage.family.revision++;
    expect(first).toEqual(before);
    expect(second.document).toEqual(before.document);
  });
  it("uses explicit empty strings before optional defaults and never uses bound node text as fallback", () => {
    const input = mediaInput();
    const field = input.document.fields.find((field) => field.id === "name");
    if (field?.type !== "string") throw new Error("field missing");
    field.required = false;
    field.default = "기본 이름";
    delete input.data.values.name;
    expect(resolveSceneData(input).text.get("title")).toBe("기본 이름");
    expect(
      resolveSceneData(input).fields.find((field) => field.id === "name")
        ?.source,
    ).toBe("default");
    input.data.values.name = "";
    expect(resolveSceneData(input).text.get("title")).toBe("");
    expect(
      resolveSceneData(input).fields.find((field) => field.id === "name")
        ?.source,
    ).toBe("data");
    expect(titleNode(input).text).not.toBe("");
  });
  it("resolves an optional image default and preserves unused data keys", () => {
    const input = mediaInput();
    const field = input.document.fields.find((field) => field.id === "photo");
    if (field?.type !== "image") throw new Error("field missing");
    field.required = false;
    field.default = {
      type: "asset",
      asset: { id: "test-pattern", revision: 1 },
    };
    delete input.data.values.photo;
    input.data.values.unused = "보존";
    expect(resolveSceneData(input).images.get("pattern")).toEqual(
      field.default,
    );
    expect(parseRenderInput(input).data.values.unused).toBe("보존");
    expect(
      resolveSceneData(input).fields.some((field) => field.id === "unused"),
    ).toBe(false);
  });
  it("keeps bindings after labels, order and node IDs change", () => {
    const input = mediaInput();
    const field = input.document.fields.find((field) => field.id === "name");
    if (!field) throw new Error("field missing");
    field.label = "방송 이름";
    titleNode(input).id = "renamed-layer";
    input.document.elements.reverse();
    expect(resolveSceneData(input).text.get("renamed-layer")).toBe("홍길동");
    input.document.fields = input.document.fields.filter(
      (field) => field.id !== "name",
    );
    expect(() => parseRenderInput(input)).toThrow(/fieldId/);
  });
  it.each([0, false, null, undefined, {}, "https://example.com/photo.png"])(
    "rejects invalid image values without coercion: %j",
    (value) => {
      const input = mediaInput();
      Object.assign(input.data.values, { photo: value });
      expect(() => parseRenderInput(input)).toThrow();
    },
  );
  it("rejects missing, inherited, mistyped, and dangling field values", () => {
    const input = mediaInput();
    delete input.data.values.name;
    expect(() => parseRenderInput(input)).toThrow(/name/);
    input.data.values = Object.assign(
      Object.create({ name: "inherited" }),
      input.data.values,
    );
    expect(() => parseRenderInput(input)).toThrow(/name/);
    input.data.values = {
      ...input.data.values,
      name: { type: "asset", asset: { id: "test-pattern", revision: 1 } },
    };
    expect(() => parseRenderInput(input)).toThrow(/문자열/);
    input.data.values.name = "복구";
    input.data.values.photo = {
      type: "family",
      family: { id: "photos", revision: 99 },
    };
    expect(() => parseRenderInput(input)).toThrow(/revision/);
    imageNode(input).fieldId = "name";
    expect(() => parseRenderInput(input)).toThrow(/fieldId/);
  });
  it.each([
    {
      id: "test",
      label: "test",
      type: "string",
      required: true,
      default: "숨은 대체값",
    },
    {
      id: "test",
      label: "test",
      type: "string",
      required: true,
      default: undefined,
    },
    { id: "test", label: "test", type: "string", required: false },
    {
      id: "test",
      label: "test",
      type: "image",
      required: false,
      default: "URL",
    },
    { id: "test", label: "test", type: "number", required: true },
  ])("rejects invalid field definitions %j", (field) => {
    expect(() =>
      sceneDocumentSchema.parse({ ...fixture().document, fields: [field] }),
    ).toThrow();
  });
});

describe("media, effects and bounded schema input", () => {
  it("normalizes only floating-point crop edge residue and includes the result in the key", () => {
    const input = mediaInput();
    imageNode(input).crop = {
      x: 0.7,
      y: 0.2,
      width: 0.3000000000000002,
      height: 0.8000000000000002,
    };
    const parsed = parseRenderInput(input);
    expect(imageNode(parsed).crop).toEqual({
      x: 0.7,
      y: 0.2,
      width: 1 - 0.7,
      height: 1 - 0.2,
    });
    expect(inputKey(parsed)).toBe(inputKey(input));
    imageNode(input).crop.width = 0.3000001;
    expect(() => parseRenderInput(input)).toThrow(/crop/);
    imageNode(input).crop = { x: 1, y: 0, width: 1e-14, height: 1 };
    expect(() => parseRenderInput(input)).toThrow(/crop/);
    imageNode(input).crop = { x: 0, y: 0, width: 1e-14, height: 1 };
    expect(() => parseRenderInput(input)).not.toThrow();
  });
  it("validates all family/default/mask sources and declared composition metadata", () => {
    const mutations: ((input: RenderInput) => void)[] = [
      (i) => {
        must(i.document.assetFamilies[0]).variants = [];
      },
      (i) => {
        must(must(i.document.assetFamilies[0]).variants[0]).compositionId =
          "different";
      },
      (i) => {
        must(must(i.document.assetFamilies[0]).variants[0]).pixelHeight = 301;
      },
      (i) => {
        must(must(i.document.assetFamilies[0]).variants[0]).sha256 = "ABC";
      },
      (i) => {
        must(must(i.document.assetFamilies[0]).variants[0]).asset.revision++;
      },
      (i) => {
        imageNode(i).source = {
          type: "family",
          family: { id: "absent", revision: 1 },
        };
      },
      (i) => {
        titleNode(i).mask = {
          type: "alpha-image",
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          source: { type: "asset", asset: { id: "absent", revision: 1 } },
        };
      },
      (i) => {
        i.document.fields.push({
          id: "default",
          label: "default",
          type: "image",
          required: false,
          default: { type: "family", family: { id: "photos", revision: 2 } },
        });
      },
    ];
    for (const mutate of mutations) {
      const input = mediaInput();
      mutate(input);
      expect(() => parseRenderInput(input)).toThrow();
    }
  });
  it("preserves repeated effects, zero values and array order in normalized keys", () => {
    const input = mediaInput();
    titleNode(input).effects = [
      {
        id: "shadow-a",
        type: "dropShadow",
        enabled: true,
        offsetX: 0,
        offsetY: 0,
        sigma: 0,
        color: "#00000080",
      },
      {
        id: "shadow-b",
        type: "dropShadow",
        enabled: false,
        offsetX: 4,
        offsetY: -4,
        sigma: 5,
        color: "#ff0000",
      },
    ];
    const parsed = parseRenderInput(input),
      key = inputKey(input);
    expect(titleNode(parsed).effects).toEqual(titleNode(input).effects);
    titleNode(input).effects.reverse();
    expect(inputKey(input)).not.toBe(key);
    const nextKey = inputKey(input);
    must(titleNode(input).effects[0]).enabled = true;
    expect(inputKey(input)).not.toBe(nextKey);
    must(titleNode(input).effects[1]).id = must(titleNode(input).effects[0]).id;
    expect(() => parseRenderInput(input)).toThrow(/ID/);
  });
  it.each([
    { opacity: -0.1 },
    { opacity: 1.1 },
    { blendMode: "overlay" },
    { effects: [{ id: "bad", type: "blur", enabled: false, sigma: 65 }] },
    {
      effects: [{ id: "bad", type: "blur", enabled: true, sigma: Number.NaN }],
    },
    { effects: [{ id: "bad", type: "glow", enabled: false, sigma: 4 }] },
    { mask: { type: "rect", x: 0, y: 0, width: 10, height: 20, feather: 5.1 } },
    { mask: { type: "rect", x: 0, y: 0, width: 0, height: 20, feather: 0 } },
    { mask: { type: "luminance", source: "photo" } },
  ])("rejects unsupported/invalid composite definitions %j", (mutation) => {
    const input = mediaInput();
    Object.assign(titleNode(input), mutation);
    expect(() => parseRenderInput(input)).toThrow();
  });
  it("accepts mask/opacity/blend boundaries without treating them as default values", () => {
    const input = mediaInput();
    titleNode(input).mask = {
      type: "rect",
      x: -10,
      y: 0,
      width: 10,
      height: 20,
      feather: 5,
    };
    titleNode(input).opacity = 0;
    titleNode(input).blendMode = "screen";
    expect(titleNode(parseRenderInput(input)).opacity).toBe(0);
    imageNode(input).mask = {
      type: "alpha-image",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      source: { type: "family", family: { id: "photos", revision: 1 } },
    };
    expect(() => parseRenderInput(input)).not.toThrow();
  });
  it("bounds fields, families, variants and total effects, including disabled effects", () => {
    const input = mediaInput();
    const base = must(input.document.assetFamilies[0]);
    base.variants = Array.from({ length: 8 }, (_, n) => ({
      ...must(base.variants[0]),
      id: String(n),
    }));
    expect(() => parseRenderInput(input)).not.toThrow();
    base.variants.push({ ...must(base.variants[0]), id: "excess" });
    expect(() => parseRenderInput(input)).toThrow();
    base.variants.pop();
    input.document.assetFamilies = Array.from({ length: 128 }, (_, n) => ({
      ...base,
      id: n === 0 ? "photos" : String(n),
    }));
    expect(() => parseRenderInput(input)).not.toThrow();
    input.document.assetFamilies.push({ ...base, id: "excess" });
    expect(() => parseRenderInput(input)).toThrow();

    const doc = fixture().document;
    doc.fields = Array.from({ length: 1000 }, (_, n) => ({
      id: String(n),
      label: "필드",
      type: "string",
      required: false,
      default: "",
    }));
    doc.elements = [];
    expect(() => sceneDocumentSchema.parse(doc)).not.toThrow();
    doc.fields.push({
      id: "excess",
      label: "추가",
      type: "string",
      required: false,
      default: "",
    });
    expect(() => sceneDocumentSchema.parse(doc)).toThrow();
    doc.fields = [];
    doc.elements = Array.from({ length: MAX_SCENE_EFFECTS / 8 }, (_, n) =>
      group(String(n), [], {
        effects: Array.from({ length: 8 }, (_, j) => ({
          id: String(j),
          type: "blur",
          enabled: false,
          sigma: 0,
        })),
      }),
    );
    expect(() => sceneDocumentSchema.parse(doc)).not.toThrow();
    doc.elements.push(
      group("overflow", [], {
        effects: [{ id: "one", type: "blur", enabled: false, sigma: 0 }],
      }),
    );
    expect(() => sceneDocumentSchema.parse(doc)).toThrow(/256/);
    doc.elements = [
      group("too-many", [], {
        effects: Array.from({ length: 9 }, (_, n) => ({
          id: String(n),
          type: "blur",
          enabled: false,
          sigma: 0,
        })),
      }),
    ];
    expect(() => sceneDocumentSchema.parse(doc)).toThrow();
  });
  it("keys source/crop/mask/family/field/policy changes even without revision increments", () => {
    const changes: ((input: RenderInput) => void)[] = [
      (i) => {
        imageNode(i).crop.width = 0.5;
      },
      (i) => {
        titleNode(i).opacity = 0.5;
      },
      (i) => {
        titleNode(i).blendMode = "multiply";
      },
      (i) => {
        titleNode(i).mask = {
          type: "rect",
          x: 0,
          y: 0,
          width: 100,
          height: 50,
          feather: 5,
        };
      },
      (i) => {
        must(must(i.document.assetFamilies[0]).variants[0]).sha256 = "a".repeat(
          64,
        );
      },
      (i) => {
        must(i.document.fields[0]).label = "새 레이블";
      },
      (i) => {
        i.output.imageQuality = "strict";
      },
      (i) => {
        i.data.values.photo = {
          type: "asset",
          asset: { id: "test-pattern", revision: 1 },
        };
      },
    ];
    const input = mediaInput(),
      key = inputKey(input);
    for (const change of changes) {
      const next = structuredClone(input);
      change(next);
      expect(inputKey(next)).not.toBe(key);
    }
  });
});
