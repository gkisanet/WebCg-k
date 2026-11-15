import {
  type ColumnDef,
  columnFilteringFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  globalFilteringFeature,
  type OnChangeFn,
  type PaginationState,
  rowPaginationFeature,
  rowSortingFeature,
  type SortingState,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
} from "lucide-react";
import { type ReactNode, useMemo } from "react";
import {
  type DateFilter,
  displayBroadcastDate,
  itemBroadcastDate,
  matchesBroadcastDate,
} from "../../components/broadcast-date";
import { Button } from "../../components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { formatLocale, tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import type { ArchiveFilter } from "./collection-management";
import "../communication/communication.css";

export type Column = {
  id: string;
  label: string;
  width: number;
  render: (item: Item) => ReactNode;
  value?: (item: Item) => string;
};

const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortedRowModel: createSortedRowModel(),
});
const collators = {
  "ko-KR": new Intl.Collator("ko-KR", { numeric: true, sensitivity: "base" }),
  "en-US": new Intl.Collator("en-US", { numeric: true, sensitivity: "base" }),
};
export type CollectionFilters = DateFilter & {
  archive: ArchiveFilter;
  query: string;
  program: string;
  status: string;
};
export const matchesFilters = (item: Item, filter: CollectionFilters) =>
  `${item.title} ${item.program} ${item.owner} ${"outlet" in item ? item.outlet : ""} ${"workflow" in item || "broadcastDate" in item ? `${itemBroadcastDate(item)} ${displayBroadcastDate(itemBroadcastDate(item))}` : ""}`
    .toLowerCase()
    .includes(filter.query.trim().toLowerCase()) &&
  (filter.program === "all" || item.program === filter.program) &&
  (filter.status === "all" || item.status === filter.status) &&
  (filter.archive === "all" ||
    (filter.archive === "archived" ? !!item.archivedAt : !item.archivedAt)) &&
  matchesBroadcastDate(itemBroadcastDate(item), filter);

function collectionColumnValue(item: Item, id: string) {
  switch (id) {
    case "name":
      return item.title;
    case "program":
      return item.program;
    case "owner":
      return item.owner;
    case "changed":
      return item.date;
    default:
      return item.status;
  }
}

/** Provider-free engine; adapters supply column rendering and any derived sort values. */
export function useCollectionTableSurface({
  items,
  filter,
  sorting,
  pagination,
  onSortingChange,
  onPaginationChange,
  customColumns,
  value = collectionColumnValue,
}: {
  items: Item[];
  filter: CollectionFilters;
  sorting: SortingState;
  pagination: PaginationState;
  onSortingChange: OnChangeFn<SortingState>;
  onPaginationChange: OnChangeFn<PaginationState>;
  customColumns: Column[];
  value?: (item: Item, id: string) => string;
}) {
  const globalFilter = useMemo(
    () => ({
      query: filter.query,
      archive: filter.archive,
      program: filter.program,
      status: filter.status,
      dateFrom: filter.dateFrom,
      dateTo: filter.dateTo,
      undated: filter.undated,
    }),
    [
      filter.query,
      filter.archive,
      filter.program,
      filter.status,
      filter.dateFrom,
      filter.dateTo,
      filter.undated,
    ],
  );
  const activeColumns = customColumns;
  const definitions: ColumnDef<typeof features, Item>[] = activeColumns.map(
    (column) => ({
      id: column.id,
      accessorFn: (item) => column.value?.(item) ?? value(item, column.id),
      header: tr(column.label),
      enableSorting: !["open", "sharing", "editor"].includes(column.id),
      enableGlobalFilter: column.id === "name",
      sortDescFirst: false,
      sortFn: (a, b, id) =>
        collators[formatLocale()].compare(
          String(a.getValue(id) ?? ""),
          String(b.getValue(id) ?? ""),
        ),
    }),
  );
  const table = useTable({
    features,
    data: items,
    columns: definitions,
    getRowId: (item) => item.id,
    state: { globalFilter, sorting, pagination },
    globalFilterFn: (row, _id, active: CollectionFilters) =>
      matchesFilters(row.original, active),
    onSortingChange,
    onPaginationChange,
    enableMultiSort: false,
    autoResetPageIndex: false,
  });
  return { table, columns: activeColumns };
}

type CollectionModel = ReturnType<typeof useCollectionTableSurface>;
export function CollectionTableSurface({
  model: { table, columns },
  label,
  selectedId,
}: {
  model: CollectionModel;
  label: string;
  selectedId?: string;
}) {
  useLocale();
  return (
    <div className="panel resource-table collection-data-table">
      <Table
        aria-label={tr("{{value0}} 목록", { value0: label })}
        style={{
          minWidth: columns.reduce((sum, column) => sum + column.width + 20, 0),
        }}
      >
        <colgroup>
          {columns.map((column) => (
            <col key={column.id} style={{ width: column.width + 20 }} />
          ))}
        </colgroup>
        <TableHeader>
          {table.getHeaderGroups().map((group) => (
            <TableRow key={group.id}>
              {group.headers.map((header) => {
                const sorted = header.column.getIsSorted();
                return (
                  <TableHead
                    key={header.id}
                    scope="col"
                    aria-label={
                      typeof header.column.columnDef.header === "string"
                        ? header.column.columnDef.header
                        : undefined
                    }
                    aria-sort={
                      sorted
                        ? sorted === "asc"
                          ? "ascending"
                          : "descending"
                        : undefined
                    }
                  >
                    {header.column.id === "open" ? (
                      <span className="sr-only">{tr("상세")}</span>
                    ) : header.column.getCanSort() ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="table-sort-button"
                        aria-label={tr("{{value0}} 정렬", {
                          value0: header.column.columnDef.header,
                        })}
                        onClick={header.column.getToggleSortingHandler()}
                      >
                        <table.FlexRender header={header} />
                        {sorted === "asc" ? (
                          <ArrowUp size={12} />
                        ) : sorted === "desc" ? (
                          <ArrowDown size={12} />
                        ) : (
                          <ArrowUpDown size={12} />
                        )}
                      </Button>
                    ) : (
                      <table.FlexRender header={header} />
                    )}
                  </TableHead>
                );
              })}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow
              key={row.id}
              data-state={selectedId === row.id ? "selected" : undefined}
            >
              {row.getAllCells().map((cell) => (
                <TableCell key={cell.id} data-column={cell.column.id}>
                  {columns
                    .find((column) => column.id === cell.column.id)
                    ?.render(row.original)}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function CollectionPaginationSurface({
  model: { table },
  label,
}: {
  model: CollectionModel;
  label: string;
}) {
  useLocale();
  const { pageIndex, pageSize } = table.state.pagination;
  const count = table.getFilteredRowModel().rows.length;
  const pages = table.getPageCount();
  return (
    <nav
      className="collection-pagination"
      aria-label={tr("{{value0}} 페이지 이동", { value0: label })}
    >
      <span className="pagination-count" role="status">
        {tr("{{value0}}{{value1}}/ {{value2}}개", {
          value0: count
            ? `${pageIndex * pageSize + 1}–${Math.min((pageIndex + 1) * pageSize, count)}`
            : "0",
          value1: " ",
          value2: count,
        })}
      </span>
      <label>
        {tr("페이지당")}
        <select
          aria-label={tr("페이지당 항목 수")}
          value={pageSize}
          onChange={(event) => {
            table.setPageSize(Number(event.target.value));
            table.setPageIndex(0);
          }}
        >
          {[10, 20, 50].map((size) => (
            <option key={size} value={size}>
              {tr("{{value0}}개", { value0: size })}
            </option>
          ))}
        </select>
      </label>
      <div className="pagination-buttons">
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={tr("첫 페이지")}
          disabled={!table.getCanPreviousPage()}
          onClick={() => table.firstPage()}
        >
          <ChevronsLeft size={16} />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={tr("이전 페이지")}
          disabled={!table.getCanPreviousPage()}
          onClick={() => table.previousPage()}
        >
          <ChevronLeft size={16} />
        </Button>
        <output aria-label={tr("현재 페이지")}>
          {count ? pageIndex + 1 : 0} / {pages}
        </output>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={tr("다음 페이지")}
          disabled={!table.getCanNextPage()}
          onClick={() => table.nextPage()}
        >
          <ChevronRight size={16} />
        </Button>
        <Button
          variant="outline"
          size="icon-sm"
          aria-label={tr("마지막 페이지")}
          disabled={!table.getCanNextPage()}
          onClick={() => table.lastPage()}
        >
          <ChevronsRight size={16} />
        </Button>
      </div>
    </nav>
  );
}
