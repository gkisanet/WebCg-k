import {
  findProgramDesignSourceMapping,
  type ProgramDesignMapping,
  type ProgramDesignRelease,
  type ProgramSlotField,
  programDesignConnectionIssues,
  programDesignInputIssues,
  programDesignMappingSchema,
  programSlotSchemaIssues,
  programSlotsSchema,
  remapProgramDesignData,
  validateProgramDesignFieldBindings,
  walkElements,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";
import { authoringFixture } from "./fixtures/authoring";

function setup() {
  const { publication, usage } = authoringFixture();
  usage.data.values = {
    "title-field": "그대로 보존할 실제 문구",
    "photo-field": { type: "asset", asset: { id: "photo-a", revision: 7 } },
  };
  const source: ProgramDesignMapping = {
    key: "presenter",
    title: "출연자",
    graphicId: publication.definition.id,
    revision: publication.definition.revision,
    fieldBindings: {
      "title-field": "person-name",
      "photo-field": "person-photo",
    },
  };
  const targetPublication = structuredClone(publication);
  targetPublication.definition.revision++;
  for (const field of targetPublication.definition.base.fields) {
    if (field.id === "title-field") field.id = "new-title";
    if (field.id === "photo-field") field.id = "new-photo";
  }
  for (const { node } of walkElements(
    targetPublication.definition.base.elements,
  )) {
    if ("fieldId" in node && node.fieldId === "title-field")
      node.fieldId = "new-title";
    if ("fieldId" in node && node.fieldId === "photo-field")
      node.fieldId = "new-photo";
  }
  const target: ProgramDesignMapping = {
    ...source,
    revision: 2,
    fieldBindings: { "new-title": "person-name", "new-photo": "person-photo" },
  };
  const sourceDesign: ProgramDesignRelease = {
    id: "design-a",
    programId: "program",
    title: "기존",
    revision: 1,
    mappings: [source],
  };
  return {
    publication,
    usage,
    source,
    targetPublication,
    target,
    sourceDesign,
  };
}

describe("program design common input bindings", () => {
  it("preserves prototype-like and whitespace-bearing field IDs as own keys", () => {
    const f = setup();
    const fields = f.publication.definition.base.fields;
    const text = fields.find((field) => field.id === "title-field");
    if (!text) throw new Error("text fixture missing");
    for (const fieldId of ["__proto__", "constructor", " name "]) {
      const previousId = text.id;
      text.id = fieldId;
      for (const { node } of walkElements(
        f.publication.definition.base.elements,
      ))
        if ("fieldId" in node && node.fieldId === previousId)
          node.fieldId = fieldId;
      f.usage.data.values = Object.fromEntries([[fieldId, "원문"]]);
      const old = { ...f.source };
      old.fieldBindings = { "photo-field": "person-photo" };
      const parsed = programDesignMappingSchema.parse({
        ...old,
        fieldBindings: Object.fromEntries([
          [fieldId, "person-name"],
          ["photo-field", "person-photo"],
        ]),
      });
      expect(Object.hasOwn(parsed.fieldBindings ?? {}, fieldId)).toBe(true);
      expect(
        remapProgramDesignData(
          f.usage,
          f.publication,
          f.targetPublication,
          parsed,
          f.target,
        ).values,
      ).toMatchObject({ "new-title": "원문" });
      expect(
        remapProgramDesignData(f.usage, f.publication, f.publication, old, old)
          .values,
      ).toMatchObject(f.usage.data.values);
    }
  });
  it("moves renamed text and photo fields without changing their values or source", () => {
    const f = setup(),
      before = JSON.stringify(f);
    const result = remapProgramDesignData(
      f.usage,
      f.publication,
      f.targetPublication,
      f.source,
      f.target,
    );
    expect(result).toEqual({
      revision: f.usage.data.revision + 1,
      values: {
        "new-title": f.usage.data.values["title-field"],
        "new-photo": f.usage.data.values["photo-field"],
      },
    });
    expect(JSON.stringify(f)).toBe(before);
    expect(result.values["new-photo"]).not.toBe(
      f.usage.data.values["photo-field"],
    );
  });
  it("uses the previous published role bindings for a lossless reverse conversion", () => {
    const f = setup();
    const data = remapProgramDesignData(
      f.usage,
      f.publication,
      f.targetPublication,
      f.source,
      f.target,
    );
    const changed = {
      ...f.usage,
      data,
      instance: {
        ...f.usage.instance,
        definitionRef: { id: f.target.graphicId, revision: 2 },
      },
    };
    const back = remapProgramDesignData(
      changed,
      f.targetPublication,
      f.publication,
      f.target,
      f.source,
    );
    expect(back.values).toMatchObject(f.usage.data.values);
    expect(back.revision).toBe(f.usage.data.revision + 2);
  });
  it("supports old mappings and keeps the data revision when field IDs stay identical", () => {
    const f = setup();
    const old = { ...f.source };
    delete old.fieldBindings;
    expect(programDesignMappingSchema.parse(old)).toEqual(old);
    expect(
      remapProgramDesignData(f.usage, f.publication, f.publication, null, old),
    ).toEqual(f.usage.data);
  });
  it("preserves visible defaults as explicit data when switching themes", () => {
    const f = setup();
    f.usage.data.values = {};
    expect(
      remapProgramDesignData(
        f.usage,
        f.publication,
        f.targetPublication,
        f.source,
        f.target,
      ),
    ).toEqual({
      revision: f.usage.data.revision + 1,
      values: Object.fromEntries(
        f.publication.definition.base.fields.map((field) => [
          field.id === "title-field" ? "new-title" : "new-photo",
          field.default,
        ]),
      ),
    });
  });
  it("rejects both explicit duplicate keys and implicit identity collisions", () => {
    const f = setup();
    for (const fieldBindings of [
      { "title-field": "same", "photo-field": "same" },
      { "title-field": "photo-field" },
    ] as Record<string, string>[]) {
      expect(() =>
        validateProgramDesignFieldBindings(
          { ...f.source, fieldBindings },
          f.publication,
        ),
      ).toThrow("중복");
    }
  });
  it("rejects bindings for nonexistent fields, even with no explicit data", () => {
    const f = setup();
    f.usage.data.values = {};
    expect(() =>
      remapProgramDesignData(
        f.usage,
        f.publication,
        f.targetPublication,
        { ...f.source, fieldBindings: { missing: "name" } },
        f.target,
      ),
    ).toThrow("필드가 없습니다");
  });
  it("rejects a missing target or wrong field type without dropping data", () => {
    const f = setup();
    expect(() =>
      remapProgramDesignData(
        f.usage,
        f.publication,
        f.targetPublication,
        f.source,
        {
          ...f.target,
          fieldBindings: { "new-title": "other", "new-photo": "person-photo" },
        },
      ),
    ).toThrow("대상 입력");
    expect(() =>
      remapProgramDesignData(
        f.usage,
        f.publication,
        f.targetPublication,
        f.source,
        {
          ...f.target,
          fieldBindings: {
            "new-title": "person-photo",
            "new-photo": "person-name",
          },
        },
      ),
    ).toThrow("종류가 다릅니다");
  });
  it("rejects unknown source data and malformed source value types", () => {
    const f = setup();
    f.usage.data.values.missing = "보존";
    expect(() =>
      remapProgramDesignData(
        f.usage,
        f.publication,
        f.targetPublication,
        f.source,
        f.target,
      ),
    ).toThrow("원래 입력 필드");
    delete f.usage.data.values.missing;
    f.usage.data.values["photo-field"] = "사진으로 자동 변환하지 않음";
    expect(() =>
      remapProgramDesignData(
        f.usage,
        f.publication,
        f.targetPublication,
        f.source,
        f.target,
      ),
    ).toThrow("종류가 다릅니다");
  });
  it("guards revision overflow only when explicit data keys change", () => {
    const f = setup();
    f.usage.data.revision = Number.MAX_SAFE_INTEGER;
    expect(() =>
      remapProgramDesignData(
        f.usage,
        f.publication,
        f.targetPublication,
        f.source,
        f.target,
      ),
    ).toThrow("revision");
    expect(
      remapProgramDesignData(
        f.usage,
        f.publication,
        f.publication,
        f.source,
        f.source,
      ).revision,
    ).toBe(Number.MAX_SAFE_INTEGER);
  });
  it("resolves only exact source publications and explicit matching roles in an ambiguous design", () => {
    const f = setup();
    expect(
      findProgramDesignSourceMapping(f.usage, f.sourceDesign, f.target),
    ).toBe(f.source);
    f.sourceDesign.mappings.push({ ...f.source, key: "other" });
    expect(
      findProgramDesignSourceMapping(f.usage, f.sourceDesign, f.target),
    ).toBe(f.source);
    expect(() =>
      findProgramDesignSourceMapping(f.usage, f.sourceDesign, {
        ...f.target,
        key: "absent",
      }),
    ).toThrow("모호");
    f.sourceDesign.mappings = [f.target];
    expect(
      findProgramDesignSourceMapping(f.usage, f.sourceDesign, f.source),
    ).toBeNull();
  });
  it("rejects a source mapping or publication that does not match the fixed item", () => {
    const f = setup();
    expect(() =>
      remapProgramDesignData(
        f.usage,
        f.publication,
        f.targetPublication,
        f.target,
        f.target,
      ),
    ).toThrow("일치");
    expect(() =>
      remapProgramDesignData(
        f.usage,
        f.targetPublication,
        f.targetPublication,
        f.source,
        f.target,
      ),
    ).toThrow("일치");
  });
});

it("checks the entire form even when no values were entered, while allowing visual changes", () => {
  const f = setup();
  expect(
    programDesignInputIssues(
      f.publication,
      f.targetPublication,
      f.source,
      f.target,
    ),
  ).toEqual([]);
  for (const change of [
    "remove",
    "add",
    "label",
    "order",
    "required",
  ] as const) {
    const target = structuredClone(f.targetPublication);
    const fields = target.definition.base.fields;
    const first = fields[0];
    if (!first) throw Error("fixture field missing");
    if (change === "remove") fields.pop();
    if (change === "add") fields.push({ ...first, id: "extra", label: "추가" });
    if (change === "label") first.label = "다른 이름";
    if (change === "order") fields.reverse();
    if (change === "required") first.required = !first.required;
    expect(
      programDesignInputIssues(f.publication, target, f.source, f.target)
        .length,
      change,
    ).toBeGreaterThan(0);
    expect(() =>
      remapProgramDesignData(
        { ...f.usage, data: { ...f.usage.data, values: {} } },
        f.publication,
        target,
        f.source,
        f.target,
      ),
    ).toThrow();
  }
});
it("blocks disconnected inputs but permits extra decorative text", () => {
  const f = setup();
  expect(programDesignConnectionIssues(f.targetPublication, f.target)).toEqual(
    [],
  );
  for (const { node } of walkElements(
    f.targetPublication.definition.base.elements,
  ))
    if ("fieldId" in node) node.fieldId = null;
  expect(
    programDesignConnectionIssues(f.targetPublication, f.target),
  ).toHaveLength(2);
});

describe("program slot schema", () => {
  it("accepts optional canonical slot fields and rejects duplicate field keys", () => {
    const legacy = programSlotsSchema.parse([
      { id: "lower", name: "하단 자막" },
    ]);
    expect(legacy[0]?.fields).toBeUndefined();

    const withFields = programSlotsSchema.parse([
      {
        id: "presenter",
        name: "출연자",
        fields: [
          { key: "name", label: "이름", type: "text", required: true },
          { key: "photo", label: "사진", type: "image" },
        ],
      },
    ]);
    expect(withFields[0]?.fields).toHaveLength(2);

    expect(() =>
      programSlotsSchema.parse([
        {
          id: "presenter",
          name: "출연자",
          fields: [
            { key: "dup", label: "이름", type: "text" },
            { key: "dup", label: "직함", type: "text" },
          ],
        },
      ]),
    ).toThrow("중복");
  });

  it("validates publications against slot fields by key, type, label, and order", () => {
    const f = setup();
    const slotFields: ProgramSlotField[] = [
      { key: "person-name", label: "제목", type: "text", required: false },
      { key: "person-photo", label: "사진", type: "image", required: false },
    ];
    for (const field of f.publication.definition.base.fields) {
      if (field.id === "title-field") {
        field.label = "제목";
        field.required = false;
      }
      if (field.id === "photo-field") {
        field.label = "사진";
        field.required = false;
      }
    }
    expect(
      programSlotSchemaIssues(f.publication, f.source, slotFields),
    ).toEqual([]);

    const missing = programSlotSchemaIssues(f.publication, f.source, [
      ...slotFields,
      { key: "extra", label: "소속", type: "text" },
    ]);
    expect(
      missing.some((msg) => msg.includes("소속") && msg.includes("누락")),
    ).toBe(true);

    const wrongType = programSlotSchemaIssues(f.publication, f.source, [
      { key: "person-name", label: "제목", type: "image", required: false },
      { key: "person-photo", label: "사진", type: "image", required: false },
    ]);
    expect(wrongType.some((msg) => msg.includes("종류가 다릅니다"))).toBe(true);

    const extraField = programSlotSchemaIssues(f.publication, f.source, [
      slotFields[0] as ProgramSlotField,
    ]);
    expect(extraField.some((msg) => msg.includes("추가 입력"))).toBe(true);
  });
});
