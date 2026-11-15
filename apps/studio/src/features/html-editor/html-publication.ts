import { isHtmlImageValue } from "@webcg/contracts";
import type { Cue, GraphicRef, ProgramData } from "../program/program-data";
import {
  type HtmlGraphic,
  type HtmlPublication,
  htmlTestData,
  validHtmlDocument,
  validHtmlPublications,
  validHtmlValue,
} from "./html-graphic-document";

export function prepareHtmlPublication(graphic: HtmlGraphic): HtmlPublication {
  if (
    !validHtmlDocument(graphic.document) ||
    !graphic.document.html.trim() ||
    !validHtmlPublications(graphic.publications)
  )
    throw new Error("저장본의 코드·입력·단계를 확인하세요.");
  const last = graphic.publications?.at(-1);
  if (last?.document.revision === graphic.document.revision)
    throw new Error("현재 저장본은 이미 게시했습니다.");
  return {
    revision: (last?.revision ?? 0) + 1,
    sourceVersion: graphic.version,
    document: structuredClone(graphic.document),
    createdAt: new Date().toISOString(),
  };
}

export function appendHtmlPublication(
  graphic: HtmlGraphic,
  publication: HtmlPublication,
) {
  if (
    graphic.version !== publication.sourceVersion ||
    JSON.stringify(graphic.document) !== JSON.stringify(publication.document) ||
    publication.revision !== (graphic.publications?.at(-1)?.revision ?? 0) + 1
  )
    return false;
  graphic.publications = [
    ...(graphic.publications ?? []),
    structuredClone(publication),
  ];
  graphic.status = "게시됨";
  return true;
}

export function htmlPublication(data: ProgramData, ref: GraphicRef) {
  if (ref.kind !== "html") return undefined;
  return data.htmlGraphics
    .find((g) => g.id === ref.graphicId)
    ?.publications?.find((p) => p.revision === ref.revision);
}

export function htmlUsage(data: ProgramData, entry: Cue["entries"][number]) {
  const publication = htmlPublication(data, entry.ref);
  if (!publication)
    throw new Error("이 항목의 HTML 게시본을 찾을 수 없습니다.");
  const doc = publication.document;
  if (!validHtmlDocument(doc))
    throw new Error("HTML 게시본의 입력 구조를 확인하세요.");
  for (const [id, value] of Object.entries(entry.htmlInputs ?? {})) {
    const field = doc.fields.find((f) => f.id === id);
    if (
      !field ||
      !validHtmlValue(field, value) ||
      (typeof value === "string" &&
        value.length > (field.type === "image" ? 3_000_000 : 10_000)) ||
      (field.type === "image" &&
        !isHtmlImageValue(value) &&
        value !== "" &&
        !/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(
          String(value),
        ))
    )
      throw new Error(`${field?.label ?? id} 입력을 확인하세요.`);
  }
  if (
    entry.htmlStep !== undefined &&
    !doc.steps.some((s) => s.id === entry.htmlStep)
  )
    throw new Error("게시본에 없는 시작 단계입니다.");
  const values = htmlTestData(doc, entry.htmlInputs ?? {});
  return { doc, values, step: entry.htmlStep ?? doc.steps[0]?.id ?? "" };
}

export function htmlEntryHeadline(
  data: ProgramData,
  entry: Cue["entries"][number],
) {
  const { doc, values } = htmlUsage(data, entry);
  return doc.fields
    .filter((f) => f.type === "text" || f.type === "multiline")
    .slice(0, 2)
    .map((f) => String(values[f.key]))
    .filter(Boolean)
    .join(" · ")
    .slice(0, 500);
}
