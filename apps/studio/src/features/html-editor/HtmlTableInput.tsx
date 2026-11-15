import {
  type ColumnDef,
  columnFilteringFeature,
  createFilteredRowModel,
  createPaginatedRowModel,
  createSortedRowModel,
  globalFilteringFeature,
  type PaginationState,
  rowPaginationFeature,
  rowSortingFeature,
  type SortingState,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import {
  type HtmlTable,
  type HtmlTableRow,
  htmlTableFromClipboard,
  parseHtmlTable,
} from "../../../../../packages/contracts/src/html-inputs";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { tr, useLocale } from "../../i18n";
import "./html-table-input.css";

const features = tableFeatures({
  columnFilteringFeature,
  globalFilteringFeature,
  rowPaginationFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  paginatedRowModel: createPaginatedRowModel(),
  sortedRowModel: createSortedRowModel(),
});
type DraftRow = { id: string; cells: HtmlTableRow };
const draftRows = (rows: HtmlTableRow[]): DraftRow[] =>
  rows.map((cells) => ({ id: crypto.randomUUID(), cells }));

/** Local table draft commits as one validated input, including row order. */
export function HtmlTableInput({
  id,
  label,
  table: spec,
  value,
  disabled,
  change,
  validate,
}: {
  id: string;
  label: string;
  table: HtmlTable;
  value: string;
  disabled: boolean;
  change: (value: string) => void;
  validate?: (value: string) => string | undefined;
}) {
  useLocale();
  const [source, setSource] = useState(value);
  const [rows, setRows] = useState(() =>
    draftRows(parseHtmlTable(spec, value)),
  );
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState("");
  const [paste, setPaste] = useState("");
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 5,
  });
  const conflict = source !== value;
  useEffect(() => {
    if (value !== source && !dirty) {
      setRows(draftRows(parseHtmlTable(spec, value)));
      setSource(value);
      setError("");
      setPagination((current) => ({ ...current, pageIndex: 0 }));
    }
  }, [value, source, dirty, spec]);
  const filter = useMemo(
    () => ({ query, group, column: spec.filterColumn }),
    [query, group, spec.filterColumn],
  );
  const columns: ColumnDef<typeof features, DraftRow>[] = spec.columns.map(
    (c) => ({
      id: c.key,
      header: c.label,
      accessorFn: (row) => row.cells[c.key],
      enableGlobalFilter: true,
      sortDescFirst: false,
      sortFn: (a, b) =>
        c.type === "number"
          ? Number(a.original.cells[c.key]) - Number(b.original.cells[c.key])
          : String(a.original.cells[c.key]).localeCompare(
              String(b.original.cells[c.key]),
              undefined,
              { numeric: true },
            ),
    }),
  );
  const table = useTable({
    features,
    data: rows,
    columns,
    getRowId: (r) => r.id,
    state: { sorting, pagination, globalFilter: filter },
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    enableMultiSort: false,
    autoResetPageIndex: false,
    globalFilterFn: (row, _id, f: typeof filter) =>
      (!f.group || String(row.original.cells[f.column ?? ""]) === f.group) &&
      Object.values(row.original.cells)
        .join(" ")
        .toLowerCase()
        .includes(f.query.toLowerCase()),
  });
  const edit = (next: DraftRow[]) => {
    setRows(next);
    setDirty(true);
    setError("");
  };
  const firstPage = () => setPagination((p) => ({ ...p, pageIndex: 0 }));
  const reset = () => {
    setRows(draftRows(parseHtmlTable(spec, value)));
    setSource(value);
    setDirty(false);
    setError("");
    firstPage();
  };
  const apply = () => {
    try {
      if (conflict) throw new Error("원본 입력이 변경되었습니다.");
      const next = JSON.stringify(rows.map((r) => r.cells));
      parseHtmlTable(spec, next);
      const issue = validate?.(next);
      if (issue) throw new Error(issue);
      change(next);
      setSource(next);
      setDirty(false);
      setError("");
    } catch (cause) {
      setError((cause as Error).message);
    }
  };
  const move = (index: number, offset: number) => {
    const next = [...rows];
    const row = next.splice(index, 1)[0];
    if (row) next.splice(index + offset, 0, row);
    edit(next);
  };
  const groups = spec.filterColumn
    ? [
        ...new Set(rows.map((r) => String(r.cells[spec.filterColumn ?? ""]))),
      ].filter(Boolean)
    : [];
  return (
    <fieldset id={id} className="html-table-input" aria-label={label}>
      <div className="html-table-toolbar">
        <Input
          aria-label={`${label} ${tr("검색")}`}
          placeholder={tr("표 검색")}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            firstPage();
          }}
        />
        {spec.filterColumn && (
          <select
            aria-label={`${label} ${tr("필터")}`}
            value={group}
            onChange={(e) => {
              setGroup(e.target.value);
              firstPage();
            }}
          >
            <option value="">{tr("전체")}</option>
            {groups.map((g) => (
              <option key={g}>{g}</option>
            ))}
          </select>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled || rows.length >= spec.maxRows}
          onClick={() => {
            edit([
              ...rows,
              ...draftRows([
                Object.fromEntries(
                  spec.columns.map((c) => [
                    c.key,
                    c.type === "number"
                      ? (c.limits?.min ?? 0)
                      : c.type === "select"
                        ? (c.options?.[0] ?? "")
                        : c.type === "color"
                          ? "#3388ff"
                          : "",
                  ]),
                ),
              ]),
            ]);
            setQuery("");
            setGroup("");
            setSorting([]);
            setPagination((p) => ({
              ...p,
              pageIndex: Math.floor(rows.length / p.pageSize),
            }));
          }}
        >
          <Plus size={14} />
          {tr("행 추가")}
        </Button>
      </div>
      <p className="html-table-help">
        {tr(
          "열 정렬은 보기만 바꿉니다. 송출 순서는 위·아래 버튼으로 바꾸세요.",
        )}
      </p>
      <Table aria-label={`${label} ${tr("편집 표")}`}>
        <TableHeader>
          {table.getHeaderGroups().map((g) => (
            <TableRow key={g.id}>
              <TableHead scope="col">{tr("순서")}</TableHead>
              {g.headers.map((h) => (
                <TableHead
                  key={h.id}
                  scope="col"
                  aria-sort={
                    h.column.getIsSorted() === "asc"
                      ? "ascending"
                      : h.column.getIsSorted() === "desc"
                        ? "descending"
                        : "none"
                  }
                >
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={h.column.getToggleSortingHandler()}
                  >
                    {String(h.column.columnDef.header)}
                    {h.column.getIsSorted() === "asc"
                      ? " ↑"
                      : h.column.getIsSorted() === "desc"
                        ? " ↓"
                        : " ↕"}
                  </Button>
                </TableHead>
              ))}
              <TableHead scope="col">{tr("행 조작")}</TableHead>
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map(({ original: row }) => {
            const index = rows.findIndex((r) => r.id === row.id);
            return (
              <TableRow key={row.id}>
                <TableCell>{index + 1}</TableCell>
                {spec.columns.map((c) => {
                  const set = (text: string) =>
                    edit(
                      rows.map((r) =>
                        r.id === row.id
                          ? {
                              ...r,
                              cells: {
                                ...r.cells,
                                [c.key]:
                                  c.type === "number" && text.trim()
                                    ? Number(text)
                                    : text,
                              },
                            }
                          : r,
                      ),
                    );
                  const name = `${index + 1}${tr("행")} ${c.label}`;
                  return (
                    <TableCell key={c.key}>
                      {c.type === "select" ? (
                        <select
                          aria-label={name}
                          disabled={disabled}
                          value={String(row.cells[c.key])}
                          onChange={(e) => set(e.target.value)}
                        >
                          {c.options?.map((o) => (
                            <option key={o}>{o}</option>
                          ))}
                        </select>
                      ) : (
                        <Input
                          aria-label={name}
                          type={
                            c.type === "number"
                              ? "number"
                              : c.type === "color"
                                ? "color"
                                : "text"
                          }
                          value={String(row.cells[c.key] ?? "")}
                          disabled={disabled}
                          min={c.limits?.min}
                          max={c.limits?.max}
                          step={c.limits?.integer ? 1 : "any"}
                          maxLength={4000}
                          onChange={(e) => set(e.target.value)}
                        />
                      )}
                    </TableCell>
                  );
                })}
                <TableCell>
                  <div className="html-table-row-actions">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${index + 1}${tr("행 위로")}`}
                      disabled={
                        disabled ||
                        index === 0 ||
                        !!query ||
                        !!group ||
                        !!sorting.length
                      }
                      onClick={() => move(index, -1)}
                    >
                      <ArrowUp size={14} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${index + 1}${tr("행 아래로")}`}
                      disabled={
                        disabled ||
                        index === rows.length - 1 ||
                        !!query ||
                        !!group ||
                        !!sorting.length
                      }
                      onClick={() => move(index, 1)}
                    >
                      <ArrowDown size={14} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={`${index + 1}${tr("행 삭제")}`}
                      disabled={disabled || rows.length <= spec.minRows}
                      onClick={() => {
                        edit(rows.filter((r) => r.id !== row.id));
                        firstPage();
                      }}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            );
          })}
          {!table.getRowModel().rows.length && (
            <TableRow>
              <TableCell colSpan={spec.columns.length + 2}>
                {tr("표시할 행이 없습니다.")}
              </TableCell>
            </TableRow>
          )}
        </TableBody>
      </Table>
      <div className="html-table-toolbar">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!table.getCanPreviousPage()}
          onClick={() => table.previousPage()}
        >
          {tr("이전")}
        </Button>
        <span>
          {pagination.pageIndex + 1} / {Math.max(1, table.getPageCount())} ·{" "}
          {rows.length}
          {tr("행")}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={!table.getCanNextPage()}
          onClick={() => table.nextPage()}
        >
          {tr("다음")}
        </Button>
        {!!sorting.length && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setSorting([])}
          >
            {tr("송출 순서 보기")}
          </Button>
        )}
      </div>
      <details>
        <summary>{tr("엑셀 붙여넣기")}</summary>
        <p className="html-table-help">
          {tr(
            "머리글 없이 아래 열 순서로 붙여넣으세요. 숫자의 쉼표·% 기호는 제거하세요.",
          )}{" "}
          {spec.columns.map((c) => c.label).join(" / ")}
        </p>
        <textarea
          aria-label={`${label} ${tr("붙여넣기 내용")}`}
          value={paste}
          disabled={disabled}
          rows={3}
          onChange={(e) => setPaste(e.target.value)}
        />
        {([false, true] as const).map((append) => (
          <Button
            key={String(append)}
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled || !paste}
            onClick={() => {
              try {
                const added = htmlTableFromClipboard(
                  { ...spec, minRows: 0 },
                  paste,
                );
                const next = append
                  ? [...rows.map((r) => r.cells), ...added]
                  : added;
                parseHtmlTable(spec, JSON.stringify(next));
                edit(draftRows(next));
                firstPage();
                setQuery("");
                setGroup("");
              } catch (cause) {
                setError((cause as Error).message);
              }
            }}
          >
            {append ? tr("초안에 추가") : tr("초안 전체 교체")}
          </Button>
        ))}
      </details>
      {conflict && dirty && (
        <p role="alert">
          {tr(
            "원본 입력이 변경되었습니다. 초안을 복사한 뒤 현재 값으로 되돌리세요.",
          )}
        </p>
      )}
      {error && (
        <p role="alert" className="hg-error">
          {tr(error)}
        </p>
      )}
      <div className="html-table-toolbar">
        <span role="status">
          {dirty ? tr("표 초안 · 아직 적용하지 않음") : tr("표 입력 적용됨")}
        </span>
        <Button
          type="button"
          size="sm"
          disabled={disabled || !dirty || conflict}
          onClick={apply}
        >
          {tr("표 입력 적용")}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={disabled || !dirty}
          onClick={reset}
        >
          {tr("현재 값으로 되돌리기")}
        </Button>
        {dirty && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() =>
              setPaste(
                rows
                  .map((r) =>
                    spec.columns
                      .map((c) => {
                        const t = String(r.cells[c.key] ?? "");
                        return /[\t\r\n"]/.test(t)
                          ? `"${t.replaceAll('"', '""')}"`
                          : t;
                      })
                      .join("\t"),
                  )
                  .join("\n"),
              )
            }
          >
            {tr("초안을 붙여넣기 칸에 보관")}
          </Button>
        )}
      </div>
    </fieldset>
  );
}
