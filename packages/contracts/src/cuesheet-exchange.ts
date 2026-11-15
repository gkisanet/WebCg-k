import { z } from "zod";
import {
  cuesheetItemSchema,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetSection,
} from "./authoring";
import {
  cuesheetAirDateSchema,
  cuesheetAirTimeSchema,
} from "./cuesheet-metadata";
import { id, revision } from "./values";

const reference = z.strictObject({ id, revision });
export const cueExchangeSourceSchema = z.union([
  z.strictObject({ programId: id, design: reference }),
  z.null(),
  z.literal("unknown"),
]);
export const cuesheetExchangeSchema = z
  .strictObject({
    format: z.literal("webcg-cuesheet"),
    schemaVersion: z.literal(1),
    scope: z.enum(["full", "sections"]),
    exportedAt: z.iso.datetime(),
    workspaceId: id,
    cuesheet: z.strictObject({
      id,
      title: z.string().trim().min(1).max(160),
      programId: id.nullable(),
      airDate: cuesheetAirDateSchema.nullable(),
      airTime: cuesheetAirTimeSchema.nullable(),
    }),
    items: z.array(cuesheetItemSchema).max(500),
    itemDesignSources: z.record(id, cueExchangeSourceSchema),
    dependencies: z
      .array(z.strictObject({ kind: z.enum(["native", "html"]), id, revision }))
      .max(500),
  })
  .superRefine((file, context) => {
    const issue = (message: string) =>
      context.addIssue({ code: "custom", message });
    const ids = new Set<string>(),
      stack: string[] = [],
      refs = new Set<string>();
    for (const item of file.items) {
      if (ids.has(item.id)) issue("항목 ID가 중복됩니다.");
      ids.add(item.id);
      if (
        item.workspaceId !== file.workspaceId ||
        item.cuesheetId !== file.cuesheet.id
      )
        issue("항목의 작업공간·큐시트가 다릅니다.");
      if (isCuesheetSection(item)) {
        stack.length = 0;
        continue;
      }
      if (!item.parentId) stack.length = 0;
      else {
        const parent = stack.indexOf(item.parentId);
        if (parent < 0)
          issue("하위 그래픽이 부모 바로 뒤의 같은 섹션에 있어야 합니다.");
        stack.length = parent + 1;
      }
      stack.push(item.id);
      if (stack.length > 3) issue("방송 그래픽은 최대 3층입니다.");
      const ref = isCuesheetHtml(item) ? item.ref : item.instance.definitionRef;
      refs.add(
        `${isCuesheetHtml(item) ? "html" : "native"}:${ref.id}@${ref.revision}`,
      );
    }
    const dependencies = new Set(
      file.dependencies.map((ref) => `${ref.kind}:${ref.id}@${ref.revision}`),
    );
    if (
      dependencies.size !== file.dependencies.length ||
      dependencies.size !== refs.size ||
      [...refs].some((ref) => !dependencies.has(ref))
    )
      issue("고정 게시본 의존성이 항목과 다릅니다.");
    const graphics = file.items.filter((item) => !isCuesheetSection(item));
    const sources = Object.keys(file.itemDesignSources);
    if (
      sources.length !== graphics.length ||
      graphics.some((item) => !Object.hasOwn(file.itemDesignSources, item.id))
    )
      issue("항목별 디자인 출처를 확인하세요.");
    const first = file.items[0];
    if (file.scope === "sections" && first && !isCuesheetSection(first))
      issue("섹션 파일은 섹션으로 시작해야 합니다.");
  });
export type CuesheetExchange = z.infer<typeof cuesheetExchangeSchema>;
export function cueExchangeDependencies(items: CuesheetExchange["items"]) {
  return [
    ...new Map(
      items.flatMap((item) => {
        if (isCuesheetSection(item)) return [];
        const kind = isCuesheetGraphic(item)
          ? ("native" as const)
          : ("html" as const);
        const ref = isCuesheetGraphic(item)
          ? item.instance.definitionRef
          : item.ref;
        return [
          [`${kind}:${ref.id}@${ref.revision}`, { kind, ...ref }] as const,
        ];
      }),
    ).values(),
  ];
}
