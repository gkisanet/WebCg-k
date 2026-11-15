import { z } from "zod";
import {
  type CuesheetItem,
  graphicUsageSchema,
  isCuesheetHtml,
  isCuesheetSection,
} from "./authoring";
import { graphicFieldEditSchema } from "./cuesheet-fields";
import { htmlCuesheetUsageSchema } from "./html-cuesheet";
import { canonicalJson } from "./values";

/** Local editor counters are not content. The server owns the persisted item revision. */
export function cuesheetItemContent(item: CuesheetItem): string {
  return canonicalJson(
    isCuesheetSection(item) || isCuesheetHtml(item)
      ? { ...item, revision: 1 }
      : {
          ...item,
          revision: 1,
          instance: { ...item.instance, revision: 1 },
          data: { ...item.data, revision: 1 },
        },
  );
}
export function cuesheetStructure(items: CuesheetItem[]): string {
  return canonicalJson(
    items.map((item) => [
      item.id,
      isCuesheetSection(item)
        ? "section"
        : isCuesheetHtml(item)
          ? "html"
          : "graphic",
      item.parentId,
    ]),
  );
}
export const saveCuesheetItemsSchema = z.strictObject({
  expectedStructureRevision: z
    .number()
    .int()
    .min(1)
    .max(Number.MAX_SAFE_INTEGER),
  changes: z
    .array(
      z
        .strictObject({
          expectedRevision: z
            .number()
            .int()
            .min(1)
            .max(Number.MAX_SAFE_INTEGER),
          item: z.union([graphicUsageSchema, htmlCuesheetUsageSchema]),
          fields: graphicFieldEditSchema.optional(),
        })
        .refine(
          (row) => !isCuesheetHtml(row.item) || !row.fields,
          "HTML 입력에는 정적 속성 변경을 사용할 수 없습니다.",
        ),
    )
    .min(1)
    .max(500)
    .refine(
      (rows) => new Set(rows.map((row) => row.item.id)).size === rows.length,
      "항목 ID 중복",
    ),
});
export type SaveCuesheetItems = z.infer<typeof saveCuesheetItemsSchema>;
