import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it, vi } from "vitest";
import {
  type CollectionFilters,
  CollectionPaginationSurface,
  CollectionTableSurface,
  type Column,
  matchesFilters,
  useCollectionTableSurface,
} from "../../apps/studio/src/features/library/CollectionTableSurface";
import type { Item } from "../../apps/studio/src/model";

// Use the same installed React instance as Studio without adding a root runtime dependency.
const studioRequire = createRequire(
  new URL("../../apps/studio/package.json", import.meta.url),
);
const { createElement, Fragment } = studioRequire(
  "react",
) as typeof import("react");
const { renderToStaticMarkup } = studioRequire(
  "react-dom/server",
) as typeof import("react-dom/server");
type Model = ReturnType<typeof useCollectionTableSurface>;
type Options = Parameters<typeof useCollectionTableSurface>[0];
const all: CollectionFilters = {
  query: "",
  program: "all",
  status: "all",
  archive: "active",
  dateFrom: "",
  dateTo: "",
  undated: false,
};
const item = (number: number, patch: Partial<Item> = {}): Item => ({
  id: `actual-${number}`,
  title: `그래픽 ${number}`,
  program: "저녁 뉴스",
  status: "초안",
  owner: "실제 담당자",
  date: "2026-10-03T10:00:00Z",
  detail: "",
  variant: 0,
  ...patch,
});
const name: Column = {
  id: "name",
  label: "이름",
  width: 230,
  render: (item) => item.title,
};

function harness({
  items,
  customColumns = [name],
  filter = all,
  sorting = [],
  pagination = { pageIndex: 0, pageSize: 10 },
  ...rest
}: Partial<Options> & { items: Item[] }) {
  let captured: Model | undefined;
  let nextSorting = sorting;
  let nextPagination = pagination;
  const markup = renderToStaticMarkup(
    createElement(function Harness() {
      const model = useCollectionTableSurface({
        items,
        customColumns,
        filter,
        sorting,
        pagination,
        ...rest,
        onSortingChange: (next) => {
          nextSorting = typeof next === "function" ? next(nextSorting) : next;
        },
        onPaginationChange: (next) => {
          nextPagination =
            typeof next === "function" ? next(nextPagination) : next;
        },
      });
      captured = model;
      return createElement(
        Fragment,
        null,
        createElement(CollectionTableSurface, {
          model,
          label: "그래픽 원본",
          selectedId: items[0]?.id,
        }),
        createElement(CollectionPaginationSurface, {
          model,
          label: "그래픽 원본",
        }),
      );
    }),
  );
  if (!captured) throw new Error("table_not_rendered");
  return {
    model: captured,
    markup,
    sorting: () => nextSorting,
    pagination: () => nextPagination,
  };
}

it("preserves source order by default, Korean numeric sorting, and controlled single-column sorting", () => {
  const items = [item(10), item(2), item(1)];
  const original = harness({ items });
  expect(original.model.table.getRowModel().rows.map((row) => row.id)).toEqual([
    "actual-10",
    "actual-2",
    "actual-1",
  ]);
  const sorted = harness({ items, sorting: [{ id: "name", desc: false }] });
  expect(sorted.model.table.getRowModel().rows.map((row) => row.id)).toEqual([
    "actual-1",
    "actual-2",
    "actual-10",
  ]);
  expect(sorted.markup).toContain('aria-sort="ascending"');
  original.model.table.getColumn("name")?.toggleSorting();
  expect(original.sorting()).toEqual([{ id: "name", desc: false }]);
  expect(original.model.table.options.enableMultiSort).toBe(false);
});

it("uses supplied metadata sort values and custom cells without resolving a reference provider", () => {
  const onSelect = vi.fn();
  const getInfo = vi.fn((row: Item) => `${row.owner} · 서버 자료`);
  const columns: Column[] = [
    {
      ...name,
      render: (row) =>
        createElement(
          "button",
          {
            type: "button",
            onClick: () => onSelect(row),
            "data-resource-id": row.id,
          },
          getInfo(row),
        ),
    },
    {
      id: "changed",
      label: "최근 변경",
      width: 110,
      render: (row) => row.date,
      value: (row) =>
        row.id === "actual-1" ? "2026-10-02T12:00:00Z" : "2026-10-03T12:00:00Z",
    },
    {
      id: "sharing",
      label: "공유·소통",
      width: 160,
      render: () => "나만 보기",
    },
    { id: "open", label: "상세", width: 56, render: (row) => row.id },
  ];
  const one = item(1, { date: "오늘" }),
    two = item(2, { date: "어제" });
  const f = harness({
    items: [one, two],
    customColumns: columns,
    sorting: [{ id: "changed", desc: true }],
  });
  expect(f.model.table.getRowModel().rows[0]?.original).toBe(two);
  expect(f.model.table.getColumn("sharing")?.getCanSort()).toBe(false);
  expect(f.model.table.getColumn("open")?.getCanSort()).toBe(false);
  expect(f.markup).toContain("실제 담당자 · 서버 자료");
  expect(f.markup).toContain('data-state="selected"');
  expect(f.markup).toContain('data-column="changed"');
  expect(f.markup).toContain(
    'class="panel resource-table collection-data-table"',
  );
  expect(f.markup).toContain('aria-label="그래픽 원본 목록"');
  expect(f.markup).toContain("min-width:636px");
  const button = columns[0]?.render(two) as React.ReactElement<{
    onClick: () => void;
  }>;
  button.props.onClick();
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(two);
  expect(getInfo).toHaveBeenCalledWith(two);
});

it("combines name/owner/program search with status, program, and archive filters before paging", () => {
  const items = [
    item(1),
    item(2, { owner: "마감 PD", status: "게시됨" }),
    item(3, { program: "아침 뉴스", archivedAt: "2026-10-01" }),
    item(4, { owner: "마감 PD", program: "아침 뉴스", status: "게시됨" }),
  ];
  const filter = {
    ...all,
    query: "  마감 pd  ",
    status: "게시됨",
    program: "저녁 뉴스",
  };
  const f = harness({ items, filter });
  expect(f.model.table.getFilteredRowModel().rows.map((row) => row.id)).toEqual(
    ["actual-2"],
  );
  expect(f.model.table.getRowModel().rows.map((row) => row.id)).toEqual([
    "actual-2",
  ]);
  expect(
    matchesFilters(items[2] as Item, {
      ...all,
      archive: "archived",
      query: "아침",
    }),
  ).toBe(true);
  expect(matchesFilters(items[2] as Item, all)).toBe(false);
});

it("preserves inclusive broadcast-date and undated filters for adapters with scheduled rows", () => {
  const dated = { ...item(1), broadcastDate: "2026-10-03", outlet: "1TV" };
  const previous = { ...item(2), broadcastDate: "2026-10-02", outlet: "2TV" };
  const unscheduled = item(3);
  const dateFilter = { ...all, dateFrom: "2026-10-03", dateTo: "2026-10-03" };
  expect(
    harness({ items: [dated, previous, unscheduled], filter: dateFilter })
      .model.table.getFilteredRowModel()
      .rows.map((row) => row.id),
  ).toEqual([dated.id]);
  expect(
    harness({
      items: [dated, previous, unscheduled],
      filter: { ...all, undated: true },
    })
      .model.table.getFilteredRowModel()
      .rows.map((row) => row.id),
  ).toEqual([unscheduled.id]);
  expect(matchesFilters(dated, { ...all, query: "2026.10.03" })).toBe(true);
  expect(matchesFilters(previous, { ...all, query: "2tv" })).toBe(true);
});

it("keeps 10/20/50 pagination controls and reports filtered counts and empty results accurately", () => {
  const items = Array.from({ length: 24 }, (_, index) => item(index + 1));
  const first = harness({ items });
  expect(first.model.table.getRowModel().rows).toHaveLength(10);
  expect(first.markup).toContain("1–10 / 24개");
  expect(first.markup).toContain('value="10"');
  expect(first.markup).toContain('value="20"');
  expect(first.markup).toContain('value="50"');
  first.model.table.nextPage();
  expect(first.pagination()).toEqual({ pageIndex: 1, pageSize: 10 });
  const last = harness({ items, pagination: { pageIndex: 2, pageSize: 10 } });
  expect(last.model.table.getRowModel().rows.map((row) => row.id)).toEqual([
    "actual-21",
    "actual-22",
    "actual-23",
    "actual-24",
  ]);
  expect(last.markup).toContain("21–24 / 24개");
  expect(last.model.table.getCanNextPage()).toBe(false);
  const empty = harness({
    items,
    filter: { ...all, query: "존재하지 않는 그래픽" },
  });
  expect(empty.model.table.getRowModel().rows).toHaveLength(0);
  expect(empty.markup).toContain("0 / 0개");
  expect(empty.model.table.getPageCount()).toBe(0);
});

it("the pure table import graph excludes provider renderers and retired UI while allowing type-only row definitions", async () => {
  const seen = new Set<string>();
  async function walk(file: string): Promise<void> {
    if (seen.has(file)) return;
    seen.add(file);
    const source = ts.createSourceFile(
      file,
      await readFile(file, "utf8"),
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TSX,
    );
    for (const node of source.statements) {
      if (
        !ts.isImportDeclaration(node) ||
        !ts.isStringLiteral(node.moduleSpecifier)
      )
        continue;
      const clause = node.importClause;
      if (
        clause?.isTypeOnly ||
        (!clause?.name &&
          clause?.namedBindings &&
          ts.isNamedImports(clause.namedBindings) &&
          clause.namedBindings.elements.every((entry) => entry.isTypeOnly))
      )
        continue;
      const spec = node.moduleSpecifier.text;
      expect(spec).not.toMatch(
        /archive|CollectionTable$|ResourceDetail|^\.\/ui$|model$|state$|program-data$|cue-readiness$/,
      );
      if (!spec.startsWith(".") || spec.endsWith(".css")) continue;
      const base = fileURLToPath(new URL(spec, `file://${file}`));
      let next: string | undefined;
      for (const extension of [".tsx", ".ts"]) {
        try {
          await readFile(base + extension);
          next = base + extension;
          break;
        } catch {
          /* Try the next source extension. */
        }
      }
      if (next) await walk(next);
    }
  }
  await walk(
    fileURLToPath(
      new URL(
        "../../apps/studio/src/features/library/CollectionTableSurface.tsx",
        import.meta.url,
      ),
    ),
  );
  expect(seen.size).toBeGreaterThan(3);
});
