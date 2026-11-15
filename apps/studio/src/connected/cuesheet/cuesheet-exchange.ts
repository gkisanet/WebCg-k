import {
  type CuesheetExchange,
  copyGraphicItems,
  cueExchangeDependencies,
  cuesheetExchangeSchema,
  isCuesheetGraphic,
  isCuesheetSection,
} from "@webcg/contracts";
import type { CuesheetRecord } from "../../services/api";
import { newSection } from "../../services/usage";
import { cueBranchItems, cueItemSource } from "./cuesheet-operations";

export function exportCue(
  record: CuesheetRecord,
  sectionId?: string,
): CuesheetExchange {
  const items = sectionId
    ? cueBranchItems(record.items, sectionId)
    : record.items;
  if (sectionId && (!items[0] || !isCuesheetSection(items[0])))
    throw Error("내보낼 섹션을 선택하세요.");
  return cuesheetExchangeSchema.parse({
    format: "webcg-cuesheet",
    schemaVersion: 1,
    scope: sectionId ? "sections" : "full",
    exportedAt: new Date().toISOString(),
    workspaceId: record.cuesheet.workspaceId,
    cuesheet: {
      id: record.cuesheet.id,
      title: record.cuesheet.title,
      programId: record.cuesheet.programId ?? null,
      airDate: record.cuesheet.airDate,
      airTime: record.cuesheet.airTime ?? null,
    },
    items,
    dependencies: cueExchangeDependencies(items),
    itemDesignSources: Object.fromEntries(
      items
        .filter((item) => !isCuesheetSection(item))
        .map((item) => [item.id, cueItemSource(record, item.id)]),
    ),
  });
}

export function importCue(
  file: CuesheetExchange,
  workspace: string,
  cueId: string,
  nextId: () => string = () => crypto.randomUUID(),
): CuesheetRecord {
  const parsed = cuesheetExchangeSchema.parse(file);
  if (parsed.workspaceId !== workspace)
    throw Error(
      "이 JSON은 다른 작업공간의 게시본을 참조합니다. 같은 작업공간에서 가져오세요.",
    );
  const sources = new Map<
      string,
      Exclude<ReturnType<typeof cueItemSource>, "unknown">
    >(),
    excluded: string[] = [];
  const items = copyGraphicItems(parsed.items, nextId).map((item, index) => {
    const original = parsed.items[index];
    if (!isCuesheetSection(item) && original) {
      const source = parsed.itemDesignSources[original.id];
      if (source === "unknown") excluded.push(item.id);
      else sources.set(item.id, source ?? null);
    }
    const next = {
      ...item,
      workspaceId: workspace,
      cuesheetId: cueId,
      revision: 1,
    };
    return isCuesheetGraphic(next)
      ? {
          ...next,
          instance: { ...next.instance, id: next.id, revision: 1 },
          data: { ...next.data, revision: 1 },
        }
      : next;
  });
  return {
    cuesheet: {
      schemaVersion: 1,
      workspaceId: workspace,
      id: cueId,
      revision: 1,
      title: parsed.cuesheet.title,
      airDate: parsed.cuesheet.airDate,
      airTime: parsed.cuesheet.airTime,
      programId: parsed.cuesheet.programId,
      designSourceRefs: Object.fromEntries(sources),
      designExcludedItemIds: excluded,
    },
    items,
  };
}

export function appendCueImport(
  current: CuesheetRecord,
  incoming: CuesheetRecord,
  nextId: () => string = () => crypto.randomUUID(),
) {
  if (
    current.cuesheet.workspaceId !== incoming.cuesheet.workspaceId ||
    current.cuesheet.id !== incoming.cuesheet.id
  )
    throw Error("큐시트 소속을 확인하세요.");
  const first = incoming.items[0];
  const items =
    first && !isCuesheetSection(first)
      ? [
          newSection(
            current.cuesheet.id,
            current.cuesheet.workspaceId,
            nextId(),
            incoming.cuesheet.title,
          ),
          ...incoming.items,
        ]
      : incoming.items;
  return {
    cuesheet: {
      ...current.cuesheet,
      designSourceRefs: {
        ...current.cuesheet.designSourceRefs,
        ...incoming.cuesheet.designSourceRefs,
      },
      designExcludedItemIds: [
        ...(current.cuesheet.designExcludedItemIds ?? []),
        ...(incoming.cuesheet.designExcludedItemIds ?? []),
      ],
    },
    items: [...current.items, ...items],
  };
}

export function parseCueCsv(text: string): {
  headers: string[];
  rows: string[][];
  delimiter: string;
} {
  if (text.length > 5_000_000) throw Error("CSV는 최대 5 MB입니다.");
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  // Count separators outside quoted fields in the first record.
  const counts = new Map([
    [",", 0],
    ["\t", 0],
    [";", 0],
  ]);
  let quoted = false;
  for (let n = 0; n < source.length; n++) {
    const c = source[n];
    if (c === '"') {
      if (quoted && source[n + 1] === '"') n++;
      else quoted = !quoted;
    }
    if (!quoted && c === "\n") break;
    if (!quoted && c && counts.has(c)) counts.set(c, (counts.get(c) ?? 0) + 1);
  }
  const delimiter = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? ",";
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "";
  quoted = false;
  let closed = false;
  const field = () => {
    if (cell.length > 20000 || row.length >= 50)
      throw Error("셀은 최대 20,000자, 열은 최대 50개입니다.");
    row.push(cell);
    cell = "";
    closed = false;
  };
  const record = () => {
    field();
    if (row.some((value) => value.trim())) rows.push(row);
    row = [];
    if (rows.length > 501)
      throw Error("CSV는 제목 행을 제외하고 최대 500행입니다.");
  };
  for (let n = 0; n < source.length; n++) {
    const c = source[n];
    if (quoted) {
      if (c === '"') {
        if (source[n + 1] === '"') {
          cell += '"';
          n++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += c;
    } else if (c === '"') {
      if (cell || closed) throw Error("CSV 따옴표를 확인하세요.");
      quoted = true;
    } else if (c === delimiter) field();
    else if (c === "\n") record();
    else {
      if (closed && c?.trim())
        throw Error("따옴표 뒤에는 구분자나 줄바꿈이 필요합니다.");
      if (!closed) cell += c;
    }
  }
  if (quoted) throw Error("CSV의 닫는 따옴표가 없습니다.");
  if (cell || row.length || closed) record();
  const headers = rows.shift()?.map((value) => value.trim()) ?? [];
  if (
    !headers.length ||
    headers.some((header) => !header) ||
    new Set(headers).size !== headers.length
  )
    throw Error("첫 행에 서로 다른 열 이름을 입력하세요.");
  if (!rows.length || rows.some((row) => row.length !== headers.length))
    throw Error("CSV 데이터와 열 개수를 확인하세요.");
  return { headers, rows, delimiter };
}
