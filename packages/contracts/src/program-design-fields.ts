import type { GraphicPublication, GraphicUsage } from "./authoring";
import {
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  resolveHtmlCuesheetUsage,
} from "./html-cuesheet";
import type {
  ProgramDesignMapping,
  ProgramDesignRelease,
} from "./program-designs";
import type { ProgramSlotField } from "./programs";
import { walkElements } from "./scene";

export function programDesignFieldKey(
  mapping: ProgramDesignMapping | null,
  fieldId: string,
): string {
  return Object.hasOwn(mapping?.fieldBindings ?? {}, fieldId)
    ? (mapping?.fieldBindings?.[fieldId] as string)
    : fieldId;
}

function matches(item: GraphicUsage, mapping: ProgramDesignMapping) {
  return (
    mapping.kind !== "html" &&
    mapping.graphicId === item.instance.definitionRef.id &&
    mapping.revision === item.instance.definitionRef.revision &&
    (mapping.variantId ?? null) === item.instance.variantId
  );
}

/** No label, position or latest-publication inference. An explicit target role can
 * disambiguate several source roles sharing the same fixed publication. */
export function findProgramDesignSourceMapping(
  item: GraphicUsage,
  sourceDesign: ProgramDesignRelease | null,
  targetMapping: ProgramDesignMapping,
): ProgramDesignMapping | null {
  const candidates =
    sourceDesign?.mappings.filter((mapping) => matches(item, mapping)) ?? [];
  if (candidates.length < 2) return candidates[0] ?? null;
  const sameRole = candidates.filter(
    (mapping) => mapping.key === targetMapping.key,
  );
  if (sameRole.length === 1) return sameRole[0] as ProgramDesignMapping;
  throw new Error(
    "이전 디자인의 입력 대응이 모호합니다. 같은 대응 키를 선택하세요.",
  );
}

/** Includes implicit identity bindings so an explicit key cannot shadow another field. */
export function validateProgramDesignFieldBindings(
  mapping: ProgramDesignMapping,
  publication: GraphicPublication,
): void {
  if (
    mapping.kind === "html" ||
    mapping.htmlStep !== undefined ||
    mapping.graphicId !== publication.definition.id ||
    mapping.revision !== publication.definition.revision
  )
    throw new Error("입력 대응의 게시본이 일치하지 않습니다.");
  const fields = publication.definition.base.fields;
  const ids = new Set(fields.map((field) => field.id));
  for (const fieldId of Object.keys(mapping.fieldBindings ?? {})) {
    if (!ids.has(fieldId))
      throw new Error(`입력 대응의 필드가 없습니다: ${fieldId}`);
  }
  const keys = new Set<string>();
  for (const field of fields) {
    const key = programDesignFieldKey(mapping, field.id);
    if (typeof key !== "string" || !key.length || key.length > 160)
      throw new Error(`공통 입력 키가 올바르지 않습니다: ${field.id}`);
    if (keys.has(key)) throw new Error(`공통 입력 키가 중복되었습니다: ${key}`);
    keys.add(key);
  }
}

/** HTML retains typed stable IDs and explicit start-step choices; native and HTML
 * IDs inhabit different publication namespaces even when their strings coincide. */
export function validateHtmlProgramDesignFieldBindings(
  mapping: ProgramDesignMapping,
  publication: HtmlGraphicPublication,
) {
  if (
    mapping.kind !== "html" ||
    mapping.variantId !== undefined ||
    mapping.graphicId !== publication.id ||
    mapping.revision !== publication.revision
  )
    throw Error("HTML 입력 대응의 게시본이 일치하지 않습니다.");
  if (
    mapping.htmlStep !== undefined &&
    !publication.document.steps.some((s) => s.id === mapping.htmlStep)
  )
    throw Error("HTML 시작 단계를 찾을 수 없습니다.");
  const fields = publication.document.fields;
  if (
    Object.keys(mapping.fieldBindings ?? {}).some(
      (id) => !fields.some((f) => f.id === id),
    )
  )
    throw Error("HTML 입력 대응의 필드를 찾을 수 없습니다.");
  const keys = fields.map((f) => programDesignFieldKey(mapping, f.id));
  if (
    new Set(keys).size !== keys.length ||
    keys.some((k) => !k || k.length > 160)
  )
    throw Error("HTML 공통 입력 키가 중복되거나 올바르지 않습니다.");
}
export function findHtmlProgramDesignSourceMapping(
  item: HtmlCuesheetUsage,
  sourceDesign: ProgramDesignRelease | null,
  target: ProgramDesignMapping,
) {
  const matches =
    sourceDesign?.mappings.filter(
      (m) =>
        m.kind === "html" &&
        m.graphicId === item.ref.id &&
        m.revision === item.ref.revision,
    ) ?? [];
  if (matches.length < 2) return matches[0] ?? null;
  const same = matches.filter((m) => m.key === target.key);
  if (same.length === 1) return same[0] ?? null;
  throw Error("이전 HTML 입력 대응이 모호합니다. 같은 대응 키를 선택하세요.");
}
export function remapHtmlProgramDesignUsage(
  item: HtmlCuesheetUsage,
  source: HtmlGraphicPublication,
  target: HtmlGraphicPublication,
  sourceMapping: ProgramDesignMapping | null,
  targetMapping: ProgramDesignMapping,
): HtmlCuesheetUsage {
  resolveHtmlCuesheetUsage(source, item);
  const origin = sourceMapping ?? {
    key: targetMapping.key,
    title: targetMapping.title,
    kind: "html" as const,
    graphicId: item.ref.id,
    revision: item.ref.revision,
  };
  validateHtmlProgramDesignFieldBindings(origin, source);
  validateHtmlProgramDesignFieldBindings(targetMapping, target);
  const issues = programDesignInputIssues(
    source,
    target,
    origin,
    targetMapping,
  );
  if (issues.length) throw Error(issues.join(" / "));
  const targets = new Map(
    target.document.fields.map((f) => [
      programDesignFieldKey(targetMapping, f.id),
      f,
    ]),
  );
  const visibleInputs = Object.fromEntries(
    source.document.fields.flatMap((f) => {
      const value = Object.hasOwn(item.htmlInputs, f.id)
        ? item.htmlInputs[f.id]
        : source.document.values[f.key];
      return value === undefined ? [] : [[f.id, value] as const];
    }),
  );
  const inputs = Object.entries({ ...visibleInputs, ...item.htmlInputs }).map(
    ([id, value]) => {
      const field = source.document.fields.find((f) => f.id === id);
      if (!field) throw Error("원래 HTML 입력 필드를 찾을 수 없습니다.");
      const key = programDesignFieldKey(origin, id),
        next = targets.get(key);
      const text = (t: string) => t === "text" || t === "multiline";
      if (
        !next ||
        (field.type !== next.type && !(text(field.type) && text(next.type)))
      )
        throw Error(
          `HTML 값을 보존할 같은 종류의 대상 입력이 없습니다: ${key}`,
        );
      return [
        next.id,
        JSON.parse(JSON.stringify(value)) as typeof value,
      ] as const;
    },
  );
  const result = {
    ...item,
    ref: { id: target.id, revision: target.revision },
    htmlInputs: Object.fromEntries(inputs),
    htmlStep: targetMapping.htmlStep ?? item.htmlStep,
  };
  resolveHtmlCuesheetUsage(target, result);
  return result;
}

/** Move every visible value losslessly, including source-publication defaults,
 * and values are never coerced between text and image. No input object is changed. */
export function remapProgramDesignData(
  item: GraphicUsage,
  sourcePublication: GraphicPublication,
  targetPublication: GraphicPublication,
  sourceMapping: ProgramDesignMapping | null,
  targetMapping: ProgramDesignMapping,
): GraphicUsage["data"] {
  const source = sourceMapping ?? {
    key: targetMapping.key,
    title: targetMapping.title,
    graphicId: item.instance.definitionRef.id,
    revision: item.instance.definitionRef.revision,
    ...(item.instance.variantId ? { variantId: item.instance.variantId } : {}),
  };
  if (!matches(item, source))
    throw new Error("원래 항목과 입력 대응이 일치하지 않습니다.");
  validateProgramDesignFieldBindings(source, sourcePublication);
  validateProgramDesignFieldBindings(targetMapping, targetPublication);
  const issues = [
    ...programDesignInputIssues(
      sourcePublication,
      targetPublication,
      source,
      targetMapping,
    ),
    ...programDesignConnectionIssues(targetPublication, targetMapping),
  ];
  if (issues.length) throw Error(issues.join(" / "));
  const sourceFields = new Map(
    sourcePublication.definition.base.fields.map((field) => [field.id, field]),
  );
  const targetFields = new Map(
    targetPublication.definition.base.fields.map((field) => [
      programDesignFieldKey(targetMapping, field.id),
      field,
    ]),
  );
  const entries: [string, GraphicUsage["data"]["values"][string]][] = [];
  let changed = false;
  const visibleValues = Object.fromEntries(
    sourcePublication.definition.base.fields.flatMap((f) => {
      const value = Object.hasOwn(item.data.values, f.id)
        ? item.data.values[f.id]
        : f.default;
      return value === undefined ? [] : [[f.id, value] as const];
    }),
  );
  for (const [fieldId, value] of Object.entries({
    ...visibleValues,
    ...item.data.values,
  })) {
    const field = sourceFields.get(fieldId);
    if (!field) throw new Error(`원래 입력 필드가 없습니다: ${fieldId}`);
    const key = programDesignFieldKey(source, fieldId);
    const target = targetFields.get(key);
    if (!target) throw new Error(`값을 보존할 대상 입력이 없습니다: ${key}`);
    if (
      field.type !== target.type ||
      (field.type === "string") !== (typeof value === "string")
    )
      throw new Error(`입력 종류가 다릅니다: ${key}`);
    entries.push([target.id, value]);
    changed ||=
      target.id !== fieldId || !Object.hasOwn(item.data.values, fieldId);
  }
  if (changed && item.data.revision === Number.MAX_SAFE_INTEGER)
    throw new Error("입력 revision 한도를 초과했습니다.");
  // JSON values only; clone also avoids aliasing nested photo references at call sites.
  return JSON.parse(
    JSON.stringify({
      ...item.data,
      revision: item.data.revision + (changed ? 1 : 0),
      values: Object.fromEntries(entries),
    }),
  ) as GraphicUsage["data"];
}

/** Compare the complete editorial form, including empty inputs. Layout is free. */
export function programDesignInputIssues(
  source: GraphicPublication | HtmlGraphicPublication,
  target: GraphicPublication | HtmlGraphicPublication,
  origin: ProgramDesignMapping | null,
  destination: ProgramDesignMapping,
): string[] {
  const a =
    "definition" in source
      ? source.definition.base.fields
      : source.document.fields;
  const b =
    "definition" in target
      ? target.definition.base.fields
      : target.document.fields;
  const issues: string[] = [];
  const keys = a.map((f) => programDesignFieldKey(origin, f.id));
  const nextKeys = b.map((f) => programDesignFieldKey(destination, f.id));
  for (const [index, field] of a.entries()) {
    const key = keys[index];
    const nextIndex = nextKeys.indexOf(key as string);
    const next = b[nextIndex];
    if (!next) {
      issues.push(
        `${field.label}: 대상 입력이 누락되었습니다. 같은 입력을 연결하세요.`,
      );
      continue;
    }
    if (field.type !== next.type)
      issues.push(`${field.label}: 입력 종류가 다릅니다.`);
    if (
      ("required" in field && !!field.required) !==
      ("required" in next && !!next.required)
    )
      issues.push(`${field.label}: 필수 여부가 다릅니다.`);
    if (
      JSON.stringify("options" in field ? field.options : null) !==
      JSON.stringify("options" in next ? next.options : null)
    )
      issues.push(`${field.label}: 선택 항목이 다릅니다.`);
    if (field.label !== next.label)
      issues.push(`${field.label}: 입력 이름을 동일하게 맞춰 주세요.`);
    if (index !== nextIndex)
      issues.push(`${field.label}: 입력 순서를 동일하게 맞춰 주세요.`);
  }
  for (const [index, field] of b.entries())
    if (!keys.includes(nextKeys[index] as string))
      issues.push(
        `${field.label}: 추가된 입력입니다. 다른 용도라면 별도로 연결하세요.`,
      );
  return issues;
}

export function programDesignConnectionIssues(
  publication: GraphicPublication | HtmlGraphicPublication,
  mapping: ProgramDesignMapping,
): string[] {
  if (!("definition" in publication)) return []; // HTML execution is checked by its publication validator and runtime preparation.
  const scene = mapping.variantId
    ? publication.definition.variants.find((v) => v.id === mapping.variantId)
        ?.document
    : publication.definition.base;
  if (!scene) return ["선택한 그래픽 구도를 찾을 수 없습니다."];
  const connected = new Set(
    [...walkElements(scene.elements)].flatMap(({ node }) =>
      "fieldId" in node && node.fieldId ? [node.fieldId] : [],
    ),
  );
  return scene.fields
    .filter((f) => !connected.has(f.id))
    .map(
      (f) =>
        `${f.label}: 화면 요소에 연결되지 않았습니다. 에디터에서 입력을 연결하세요.`,
    );
}

/** Validate a publication's form against a program slot's canonical field schema. */
export function programSlotSchemaIssues(
  publication: GraphicPublication | HtmlGraphicPublication,
  mapping: ProgramDesignMapping,
  slotFields?: readonly ProgramSlotField[],
): string[] {
  if (!slotFields?.length) return [];
  const fields =
    "definition" in publication
      ? publication.definition.base.fields
      : publication.document.fields;
  const issues: string[] = [];
  const keys = fields.map((f) => programDesignFieldKey(mapping, f.id));
  const matchesType = (expected: ProgramSlotField["type"], actual: string) =>
    expected === "text"
      ? actual === "string" || actual === "text" || actual === "multiline"
      : actual === "image";

  // 1. Verify every expected slot field exists in the publication with matching type/label/order.
  for (const [index, expected] of slotFields.entries()) {
    const actualIndex = keys.indexOf(expected.key);
    const actual = fields[actualIndex];
    if (!actual) {
      issues.push(
        `${expected.label}: 용도 입력 규격이 누락되었습니다. 에디터에서 '${expected.label}' 슬롯을 연결하세요.`,
      );
      continue;
    }
    if (!matchesType(expected.type, actual.type))
      issues.push(`${expected.label}: 용도 입력 종류가 다릅니다.`);
    if (!!expected.required !== ("required" in actual && !!actual.required))
      issues.push(`${expected.label}: 용도 입력 필수 여부가 다릅니다.`);
    if (expected.label !== actual.label)
      issues.push(`${expected.label}: 용도 입력 이름을 동일하게 맞춰 주세요.`);
    if (index !== actualIndex)
      issues.push(`${expected.label}: 용도 입력 순서를 동일하게 맞춰 주세요.`);
  }

  // 2. Reject unmapped extra fields so themes stay interchangeable without data loss.
  const expectedKeys = new Set(slotFields.map((f) => f.key));
  for (const [index, field] of fields.entries())
    if (!expectedKeys.has(keys[index] as string))
      issues.push(`${field.label}: 용도 입력 규격에 없는 추가 입력입니다.`);
  return issues;
}
