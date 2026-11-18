import {
  type ColumnDef,
  createPaginatedRowModel,
  createSortedRowModel,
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
import { type ReactNode, useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { tr, useLocale } from "../../i18n";
import { useWorkPreference } from "../shell/use-work-preference";

const features = tableFeatures({
  rowPaginationFeature,
  rowSortingFeature,
  paginatedRowModel: createPaginatedRowModel(),
  sortedRowModel: createSortedRowModel(),
});
export type ResourceColumn<T> = {
  id: string;
  title: string;
  value: (row: T) => string | number;
  render?: (row: T) => ReactNode;
  sortable?: boolean;
};
/** Search/filter belong to the resource query. Sorting and paging cover loaded results only. */
export function ResourceTable<T extends object>({
  rows,
  columns,
  label,
  rowId,
  selectedId,
  resetKey = "",
  onVisibleRowIdsChange,
}: {
  rows: T[];
  columns: ResourceColumn<T>[];
  label: string;
  rowId: (row: T) => string;
  selectedId?: string | null;
  resetKey?: string;
  onVisibleRowIdsChange?: (ids: string[], sortedColumnId?: string) => void;
}) {
  useLocale();
  const listPreferences = useWorkPreference("list");
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: listPreferences.value.pageSize,
  });
  useEffect(() => {
    setPagination((p) => ({
      ...p,
      pageIndex: 0,
      pageSize: listPreferences.value.pageSize,
    }));
  }, [listPreferences.value.pageSize]);
  useEffect(() => {
    void resetKey;
    setPagination((p) => ({ ...p, pageIndex: 0 }));
  }, [resetKey]);
  useEffect(() => {
    setPagination((p) => ({
      ...p,
      pageIndex: Math.min(
        p.pageIndex,
        Math.max(0, Math.ceil(rows.length / p.pageSize) - 1),
      ),
    }));
  }, [rows.length]);
  const definitions: ColumnDef<typeof features, T>[] = columns.map((c) => ({
    id: c.id,
    accessorFn: c.value,
    header: tr(c.title),
    enableSorting: c.sortable !== false,
    sortDescFirst: false,
  }));
  const table = useTable({
    features,
    data: rows,
    columns: definitions,
    getRowId: rowId,
    state: { sorting, pagination },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    enableMultiSort: false,
    autoResetPageIndex: false,
  });
  const visibleRowIds = JSON.stringify(
    table.getRowModel().rows.map((r) => r.id),
  );
  const sortedColumnId = sorting[0]?.id;
  useEffect(() => {
    onVisibleRowIdsChange?.(
      JSON.parse(visibleRowIds) as string[],
      sortedColumnId,
    );
  }, [visibleRowIds, sortedColumnId, onVisibleRowIdsChange]);
  return (
    <div className="panel connected-table">
      <Table aria-label={tr("{{value0}} 목록", { value0: label })}>
        <TableHeader>
          {table.getHeaderGroups().map((g) => (
            <TableRow key={g.id}>
              {g.headers.map((h) => {
                const sort = h.column.getIsSorted();
                return (
                  <TableHead
                    key={h.id}
                    scope="col"
                    aria-sort={
                      sort
                        ? sort === "asc"
                          ? "ascending"
                          : "descending"
                        : undefined
                    }
                  >
                    {h.column.getCanSort() ? (
                      <Button
                        variant="ghost"
                        aria-label={tr("{{value0}} 정렬", {
                          value0: h.column.columnDef.header,
                        })}
                        onClick={() => {
                          h.column.toggleSorting();
                          table.setPageIndex(0);
                        }}
                      >
                        <table.FlexRender header={h} />
                        {sort === "asc" ? (
                          <ArrowUp size={13} />
                        ) : sort === "desc" ? (
                          <ArrowDown size={13} />
                        ) : (
                          <ArrowUpDown size={13} />
                        )}
                      </Button>
                    ) : (
                      <table.FlexRender header={h} />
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
              {row.getAllCells().map((cell) => {
                const column = columns.find((c) => c.id === cell.column.id);
                return (
                  <TableCell key={cell.id}>
                    {column?.render?.(row.original) ??
                      column?.value(row.original)}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
          {rows.length === 0 && (
            <TableRow>
              <TableCell
                colSpan={columns.length}
                className="resource-table-empty"
              >
                {tr("표시할 항목이 없습니다.")}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      {rows.length > 0 && (
        <nav
          className="collection-pagination"
          aria-label={tr("{{value0}} 페이지 이동", { value0: label })}
        >
          <span className="pagination-count" role="status">
            {tr("{{value0}}{{value1}}/ {{value2}}개", {
              value0: rows.length
                ? `${pagination.pageIndex * pagination.pageSize + 1}–${Math.min(
                    (pagination.pageIndex + 1) * pagination.pageSize,
                    rows.length,
                  )}`
                : "0",
              value1: " ",
              value2: rows.length,
            })}
          </span>
          <label>
            {tr("페이지당")}{" "}
            <select
              aria-label={tr("{{value0}} 페이지당 항목 수", { value0: label })}
              value={pagination.pageSize}
              onChange={(e) => {
                listPreferences.patch({ pageSize: Number(e.target.value) });
                table.setPageSize(Number(e.target.value));
                table.setPageIndex(0);
              }}
            >
              {[10, 20, 50].map((n) => (
                <option key={n} value={n}>
                  {tr("{{value0}}개", { value0: n })}
                </option>
              ))}
            </select>
          </label>
          {/* Same controls as the shared list pagination. */}
          <div className="pagination-buttons">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={tr("{{value0}} 첫 페이지", { value0: label })}
              disabled={!table.getCanPreviousPage()}
              onClick={() => table.firstPage()}
            >
              <ChevronsLeft size={16} />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={tr("{{value0}} 이전 페이지", { value0: label })}
              disabled={!table.getCanPreviousPage()}
              onClick={() => table.previousPage()}
            >
              <ChevronLeft size={16} />
            </Button>
            <output
              aria-label={tr("{{value0}} 현재 페이지", { value0: label })}
            >
              {rows.length ? pagination.pageIndex + 1 : 0} /{" "}
              {table.getPageCount()}
            </output>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={tr("{{value0}} 다음 페이지", { value0: label })}
              disabled={!table.getCanNextPage()}
              onClick={() => table.nextPage()}
            >
              <ChevronRight size={16} />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={tr("{{value0}} 마지막 페이지", { value0: label })}
              disabled={!table.getCanNextPage()}
              onClick={() => table.lastPage()}
            >
              <ChevronsRight size={16} />
            </Button>
          </div>
        </nav>
      )}
    </div>
  );
}
