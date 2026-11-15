import { editorTextFormattingSchema } from "@webcg/contracts";
import type { Person } from "../../model";
import type { Cue, Graphic, ProgramData } from "../program/program-data";
import {
  createGraphicDocument,
  type GraphicDocument,
  type GraphicField,
  type GraphicInputs,
  type GraphicProperty,
  graphicImages,
  graphicProperties,
} from "./graphic-document";
import { validEffect } from "./graphic-effects";
import { nodeIsLocked } from "./graphic-groups";
import { validImageAdjust, validImageCrop } from "./graphic-image";
import { resolveGraphic } from "./graphic-input";
import { validGradient } from "./graphic-paint";
import { textFitProperties } from "./graphic-text";
import { typographyProperties, validTypography } from "./graphic-typography";

export type UsageEntry = Cue["entries"][number];
export function publicationDocument(
  publication: Graphic["publications"][number],
) {
  return (
    publication.document ?? createGraphicDocument("person", publication.variant)
  );
}
export function usageBase(data: ProgramData, entry: UsageEntry) {
  if (entry.ref.kind === "html")
    throw new Error("HTML 그래픽은 방송 입력 패널에서 편집하세요.");
  const publication = data.graphics
    .find((g) => g.id === entry.ref.graphicId)
    ?.publications.find((p) => p.revision === entry.ref.revision);
  if (!publication) throw new Error("이 항목의 게시본을 찾을 수 없습니다.");
  return publicationDocument(publication);
}
export function inputValue(
  doc: GraphicDocument,
  entry: UsageEntry,
  field: GraphicField,
) {
  const node = doc.elements.find((n) => n.fieldId === field.id);
  if (field.id === "headline" && field.type === "text") return entry.headline;
  if (field.id === "image" && field.type === "image")
    return {
      name: entry.image,
      source: entry.imageSource ?? (entry.image ? (node?.source ?? "") : ""),
    };
  return (
    entry.inputs?.[field.id] ??
    (field.type === "text"
      ? (node?.text ?? "")
      : { name: "원본 사진", source: node?.source ?? "" })
  );
}
export function setUsageInput(
  entry: UsageEntry,
  field: GraphicField,
  value: GraphicInputs[string],
): UsageEntry {
  if (field.id === "headline" && typeof value === "string")
    return { ...entry, headline: value };
  if (field.id === "image" && typeof value !== "string")
    return { ...entry, image: value.name, imageSource: value.source };
  return { ...entry, inputs: { ...entry.inputs, [field.id]: value } };
}
export { resolveGraphic } from "./graphic-input";
export function usageDocument(data: ProgramData, entry: UsageEntry) {
  const base = usageBase(data, entry);
  return resolveGraphic(
    base,
    Object.fromEntries(
      (base.fields ?? []).map((field) => [
        field.id,
        inputValue(base, entry, field),
      ]),
    ),
    entry.adjustments,
  );
}
export const usageContent = (entry: UsageEntry) => ({
  headline: entry.headline,
  image: entry.image,
  imageSource: entry.imageSource,
  inputs: entry.inputs ?? {},
  adjustments: entry.adjustments ?? {},
  ...(entry.ref.kind === "html"
    ? { htmlInputs: entry.htmlInputs ?? {}, htmlStep: entry.htmlStep }
    : {}),
});
export const same = (a: unknown, b: unknown) =>
  JSON.stringify(a, sortedKeys) === JSON.stringify(b, sortedKeys);
function sortedKeys(_key: string, value: unknown): unknown {
  return value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => a.localeCompare(b)),
      )
    : value;
}
export function validUsageImageSource(source: unknown): source is string {
  return (
    typeof source === "string" &&
    source.length <= 12_000_000 &&
    (!source ||
      graphicImages.some((image) => image.source === source) ||
      /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(source))
  );
}
export const canDesignUsage = (person: Person) =>
  person.roles.some((r) => ["design", "admin"].includes(r));
export const canInputUsage = (person: Person) =>
  person.roles.some((r) =>
    ["production", "editorial", "design", "admin"].includes(r),
  );
export function propertyAllowed(
  person: Person,
  doc: GraphicDocument,
  id: string,
  key: GraphicProperty,
) {
  const node = doc.elements.find((n) => n.id === id);
  if (
    node?.compound &&
    (key === "radius" ||
      ((key === "width" || key === "height") &&
        !(node.exposed?.includes("width") && node.exposed.includes("height"))))
  )
    return false;
  return (
    !!node &&
    !nodeIsLocked(doc, node) &&
    (canDesignUsage(person) || canInputUsage(person)) &&
    (!!node.exposed?.includes(key) ||
      (key === "color" && !!node.exposed?.includes("fill")) ||
      (key === "fontWeight" && !!node.exposed?.includes("bold")))
  );
}
function validProperty(key: GraphicProperty, value: unknown) {
  if (key === "textFormatting")
    return (
      value === null || editorTextFormattingSchema.safeParse(value).success
    );
  if (
    key === "fontFamily" ||
    key === "fontWeight" ||
    key === "letterSpacing" ||
    key === "lineHeight"
  )
    return validTypography(key, value);
  if (key === "imageCrop") return validImageCrop(value);
  if (key === "imageAdjust") return validImageAdjust(value);
  if (key === "stroke" || key === "shadow") return validEffect(key, value);
  if (key === "fill") return validGradient(value);
  if (key === "color")
    return (
      typeof value === "string" && /^#[\da-f]{6}([\da-f]{2})?$/i.test(value)
    );
  if (key === "bold") return typeof value === "boolean";
  if (key === "align")
    return ["left", "center", "right"].includes(String(value));
  if (key === "fit") return ["cover", "contain"].includes(String(value));
  if (key === "textFit")
    return (
      typeof value === "string" && ["none", "shrink", "wrap"].includes(value)
    );
  if (key === "maxLines")
    return (
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 1 &&
      value <= 10
    );
  if (typeof value !== "number" || !Number.isFinite(value)) return false;
  const ranges: Record<string, [number, number]> = {
    width: [1, 7680],
    height: [1, 7680],
    opacity: [0, 100],
    rotation: [-360, 360],
    fontSize: [8, 500],
    minFontSize: [8, 500],
    radius: [0, 500],
  };
  const [min, max] = ranges[key] ?? [-7680, 7680];
  return value >= min && value <= max;
}
export function validateUsage(base: GraphicDocument, entry: UsageEntry) {
  if (
    typeof entry.headline !== "string" ||
    entry.headline.length > 500 ||
    typeof entry.image !== "string" ||
    entry.image.length > 160
  )
    throw new Error("방송 문구 또는 자료 이름의 길이를 확인하세요.");
  if (
    entry.imageSource !== undefined &&
    !validUsageImageSource(entry.imageSource)
  )
    throw new Error(
      "지원하지 않는 사진입니다. PNG·JPEG·WebP·GIF를 선택하세요.",
    );
  for (const [id, value] of Object.entries(entry.inputs ?? {})) {
    const field = base.fields?.find((f) => f.id === id);
    if (
      !field ||
      (field.type === "text"
        ? typeof value !== "string" || value.length > 4000
        : !value ||
          typeof value !== "object" ||
          typeof value.name !== "string" ||
          value.name.length > 160 ||
          !validUsageImageSource(value.source))
    )
      throw new Error(
        "입력 필드와 값이 맞지 않습니다. 디자인 연결을 확인하세요.",
      );
  }
  for (const [id, patch] of Object.entries(entry.adjustments ?? {})) {
    const node = base.elements.find((n) => n.id === id);
    if (!node) throw new Error("보정할 요소가 게시본에 없습니다.");
    for (const [key, value] of Object.entries(patch)) {
      if (
        !graphicProperties.includes(key as GraphicProperty) ||
        !validProperty(key as GraphicProperty, value) ||
        node.locked ||
        ((key === "textFormatting" ||
          key === "fontSize" ||
          key === "bold" ||
          key === "align" ||
          typographyProperties.some((property) => property === key) ||
          textFitProperties.some((property) => property === key)) &&
          node.type !== "text") ||
        ((key === "fit" || key === "imageCrop" || key === "imageAdjust") &&
          node.type !== "image") ||
        ((key === "fill" || key === "stroke") && node.type === "image")
      )
        throw new Error("허용되지 않은 디자인 보정입니다.");
    }
    const resolved = { ...node, ...patch };
    if (
      node.compound &&
      (patch.radius !== undefined ||
        Math.abs(
          resolved.width / node.compound.width -
            resolved.height / node.compound.height,
        ) > 0.00001)
    )
      throw new Error("결합 도형의 크기는 비율을 유지해야 합니다.");
    if (
      resolved.type === "text" &&
      resolved.textFit &&
      resolved.textFit !== "none" &&
      (resolved.minFontSize ?? Math.min(24, resolved.fontSize)) >
        resolved.fontSize
    )
      throw new Error("최소 글자 크기는 기본 글자 크기 이하로 지정하세요.");
  }
}
export function adjustUsage(
  base: GraphicDocument,
  entry: UsageEntry,
  next: GraphicDocument,
  person: Person,
) {
  const inputs = Object.fromEntries(
    (base.fields ?? []).map((field) => [
      field.id,
      inputValue(base, entry, field),
    ]),
  );
  const current = resolveGraphic(base, inputs, entry.adjustments);
  // All metadata, element order, bindings, dimensions and groups must remain unchanged.
  const structure = (doc: GraphicDocument) => ({
    ...doc,
    elements: doc.elements.map((node) =>
      Object.fromEntries(
        Object.entries(node).filter(
          ([key]) => !graphicProperties.includes(key as GraphicProperty),
        ),
      ),
    ),
  });
  if (!same(structure(current), structure(next)))
    throw new Error(
      "이번만 편집에서는 요소 구조와 입력 연결을 바꿀 수 없습니다.",
    );
  const adjustments = structuredClone(entry.adjustments ?? {});
  for (const node of next.elements) {
    const before = current.elements.find((n) => n.id === node.id);
    const original = base.elements.find((n) => n.id === node.id);
    if (!before || !original) throw new Error("원본 요소를 확인하세요.");
    for (const key of graphicProperties) {
      if (same(node[key], before[key])) continue;
      if (!propertyAllowed(person, base, node.id, key))
        throw new Error("이 속성을 수정할 권한이 없습니다.");
      const patch = adjustments[node.id] ?? {};
      if (same(node[key], original[key])) delete patch[key];
      else Object.assign(patch, { [key]: node[key] });
      if (Object.keys(patch).length) adjustments[node.id] = patch;
      else delete adjustments[node.id];
    }
  }
  const result = { ...entry, adjustments };
  validateUsage(base, result);
  return result;
}
export function resetUsage(
  base: GraphicDocument,
  entry: UsageEntry,
  person: Person,
) {
  const adjustments = structuredClone(entry.adjustments ?? {});
  for (const [id, patch] of Object.entries(adjustments)) {
    for (const key of Object.keys(patch) as GraphicProperty[])
      if (propertyAllowed(person, base, id, key)) delete patch[key];
    if (!Object.keys(patch).length) delete adjustments[id];
  }
  return { ...entry, adjustments };
}
export type UsageSession = {
  cueId: string;
  sectionId?: string;
  theme: Cue["theme"];
  baseline: UsageEntry[];
  drafts: UsageEntry[];
};
/** Resume design work with current inputs while retaining the original conflict baseline. */
export function resumeUsageDesign(
  cue: Cue,
  session: UsageSession,
): UsageSession {
  const resumed = structuredClone(session);
  resumed.drafts = resumed.drafts.map((draft) => {
    const now = cue.entries.find((entry) => entry.id === draft.id);
    return now && same(now.ref, draft.ref) && now.sectionId === draft.sectionId
      ? {
          ...draft,
          ...structuredClone(usageContent(now)),
          adjustments: draft.adjustments,
        }
      : draft;
  });
  return resumed;
}
export function createUsageSession(cue: Cue, id: string): UsageSession {
  const entry = cue.entries.find((e) => e.id === id);
  if (!entry) throw new Error("항목을 찾을 수 없습니다.");
  if (entry.ref.kind === "html")
    throw new Error("HTML 그래픽은 방송 입력 패널에서 편집하세요.");
  const baseline = structuredClone(
    cue.entries.filter(
      (e) => e.sectionId === entry.sectionId && e.ref.kind !== "html",
    ),
  );
  return {
    cueId: cue.id,
    sectionId: entry.sectionId,
    theme: structuredClone(cue.theme),
    baseline,
    drafts: structuredClone(baseline),
  };
}
export const changedUsages = (session: UsageSession) =>
  session.drafts.filter(
    (entry) =>
      !same(
        usageContent(entry),
        usageContent(session.baseline.find((e) => e.id === entry.id) ?? entry),
      ),
  );
export function applyUsageSession(
  data: ProgramData,
  cue: Cue,
  session: UsageSession,
  person: Person,
): UsageEntry[] {
  if (
    cue.archivedAt ||
    cue.id !== session.cueId ||
    !same(cue.theme, session.theme) ||
    (!canDesignUsage(person) && !canInputUsage(person))
  )
    throw new Error(
      "권한 또는 큐시트 디자인이 바뀌었습니다. 초안은 유지했습니다.",
    );
  const current = cue.entries.filter(
    (e) => e.sectionId === session.sectionId && e.ref.kind !== "html",
  );
  if (
    !same(
      current.map((e) => e.id),
      session.baseline.map((e) => e.id),
    ) ||
    !same(
      session.drafts.map((e) => e.id),
      session.baseline.map((e) => e.id),
    )
  )
    throw new Error("섹션 구성이 바뀌었습니다. 초안은 유지했습니다.");
  const changes = changedUsages(session);
  for (const next of changes) {
    const before = session.baseline.find((e) => e.id === next.id);
    const now = current.find((e) => e.id === next.id);
    if (!before || !now || !same(before, now))
      throw new Error(
        "다른 화면에서 항목이 수정되었습니다. 초안은 유지했습니다.",
      );
    const identity = (e: UsageEntry) => ({ ...e, ...usageContent(before) });
    if (!same(identity(next), identity(before)))
      throw new Error("원본 참조나 항목 구조는 바꿀 수 없습니다.");
    const base = usageBase(data, next);
    validateUsage(base, next);
    if (
      !canInputUsage(person) &&
      !same(
        { ...usageContent(next), adjustments: {} },
        { ...usageContent(before), adjustments: {} },
      )
    )
      throw new Error("방송 내용을 수정할 권한이 없습니다.");
    adjustUsage(
      base,
      before,
      resolveGraphic(
        base,
        Object.fromEntries(
          (base.fields ?? []).map((field) => [
            field.id,
            inputValue(base, before, field),
          ]),
        ),
        next.adjustments,
      ),
      person,
    );
  }
  const time = new Date().toISOString();
  return cue.entries.map((entry) => {
    const next = changes.find((e) => e.id === entry.id);
    return next
      ? {
          ...entry,
          ...structuredClone(usageContent(next)),
          modifiedAt: time,
          modifiedBy: person.name,
        }
      : entry;
  });
}
