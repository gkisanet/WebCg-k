import type { PaginationState, SortingState } from "@tanstack/react-table";
import { History } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { formatLocale, tr, useLocale } from "../../i18n";
import { type Item, pageById, people } from "../../model";
import { useMock } from "../../state";
import {
  CollectionPagination,
  CollectionTable,
  type Column,
  useCollectionTable,
} from "../library/CollectionTable";
import { type AiExecution, aiCostLabel } from "./ai-execution";

export function AiUsageHistory() {
  useLocale();
  const { person, workspace } = useMock();
  const [records, setRecords] = useState<AiExecution[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState("");
  const [feature, setFeature] = useState("all");
  const [status, setStatus] = useState("all");
  const [sorting, setSorting] = useState<SortingState>([
    { id: "date", desc: true },
  ]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  });
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const reload = async () => {
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setLoading(true);
    setError("");
    try {
      const response = await fetch("/api/ai-admin/usage", {
        headers: {
          "X-WebCG-HTML-AI": "1",
          "X-WebCG-Workspace": workspace.id,
          "X-WebCG-Person": person.id,
        },
        signal: controller.signal,
      });
      const data = await response.json();
      if (!response.ok || !Array.isArray(data.executions))
        throw new Error(data.error ?? "사용 기록을 불러오지 못했습니다.");
      controller.signal.throwIfAborted();
      setRecords(data.executions);
      setPagination((p) => ({ ...p, pageIndex: 0 }));
    } catch (cause) {
      if (!controller.signal.aborted)
        setError(
          cause instanceof Error ? cause.message : "사용 기록을 확인하세요.",
        );
    } finally {
      if (abort.current === controller) setLoading(false);
    }
  };
  const rows: Item[] = records.map((r) => ({
    id: r.id,
    title: r.model,
    program:
      r.feature === "html"
        ? "HTML 제작"
        : r.feature === "cuesheet"
          ? "큐시트 초안"
          : "문구 교정",
    owner: people.find((p) => p.id === r.actor)?.name ?? "HTML 편집기",
    status:
      r.status === "success"
        ? "응답 완료"
        : r.status === "cancelled"
          ? "취소·시간 초과"
          : "실패",
    date: r.startedAt,
    detail: aiCostLabel(r.usage),
    variant: 0,
  }));
  const columns: Column[] = [
    {
      id: "date",
      get label() {
        return tr("호출 시각");
      },
      width: 160,
      value: (r) => r.date,
      render: (r) => new Date(r.date).toLocaleString(formatLocale()),
    },
    {
      id: "name",
      get label() {
        return tr("모델");
      },
      width: 190,
      value: (r) => r.title,
      render: (r) => r.title,
    },
    {
      id: "feature",
      get label() {
        return tr("작업");
      },
      width: 90,
      value: (r) => r.program,
      render: (r) => r.program,
    },
    {
      id: "status",
      get label() {
        return tr("결과");
      },
      width: 100,
      value: (r) => r.status,
      render: (r) => r.status,
    },
    {
      id: "owner",
      get label() {
        return tr("사용자");
      },
      width: 85,
      value: (r) => r.owner,
      render: (r) => r.owner,
    },
    ...(["inputTokens", "outputTokens", "costUsd"] as const).map((key) => ({
      id: key,
      label:
        key === "inputTokens"
          ? "입력 토큰"
          : key === "outputTokens"
            ? "출력 토큰"
            : "비용 (USD)",
      width: 110,
      value: (r: Item) =>
        String(records.find((e) => e.id === r.id)?.usage[key] ?? -1),
      render: (r: Item) => {
        const usage = records.find((e) => e.id === r.id)?.usage;
        return usage
          ? key === "costUsd"
            ? aiCostLabel(usage)
            : (usage[key]?.toLocaleString() ?? "미확인")
          : "미확인";
      },
    })),
  ];
  const table = useCollectionTable({
    page: pageById("ai-models"),
    items: rows,
    getInfo: () => ({ description: "", scope: "workspace", seen: true }),
    onSelect: () => {},
    customColumns: columns,
    filter: {
      query,
      program: feature,
      status,
      archive: "all",
      dateFrom: "",
      dateTo: "",
      undated: false,
    },
    sorting,
    pagination,
    onSortingChange: (next) => {
      setSorting(next);
      setPagination((p) => ({ ...p, pageIndex: 0 }));
    },
    onPaginationChange: setPagination,
  });
  const resetPage = () => setPagination((p) => ({ ...p, pageIndex: 0 }));
  return (
    <Dialog
      onOpenChange={(open) => {
        if (open) void reload();
        else abort.current?.abort();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <History size={15} />
          {tr("사용 기록")}
        </Button>
      </DialogTrigger>
      <DialogContent className="ai-usage-dialog">
        <DialogHeader>
          <DialogTitle>{tr("AI 사용 기록")}</DialogTitle>
          <DialogDescription>
            {tr(
              "현재 작업공간의 최근 100건 · 서버 재시작 시 초기화됩니다. 원문과 키는 기록하지 않습니다. 비용 미확인은 무료를 뜻하지 않습니다.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="ai-filters">
          <Input
            aria-label={tr("사용 기록 검색")}
            placeholder={tr("모델·사용자 검색")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              resetPage();
            }}
          />
          <select
            aria-label={tr("사용 기록 작업")}
            value={feature}
            onChange={(e) => {
              setFeature(e.target.value);
              resetPage();
            }}
          >
            <option value="all">{tr("모든 작업")}</option>
            <option value="HTML 제작">{tr("HTML 제작")}</option>
            <option value="문구 교정">{tr("문구 교정")}</option>
            <option value="큐시트 초안">{tr("큐시트 초안")}</option>
          </select>
          <select
            aria-label={tr("사용 기록 결과")}
            value={status}
            onChange={(e) => {
              setStatus(e.target.value);
              resetPage();
            }}
          >
            <option value="all">{tr("모든 결과")}</option>
            <option value="응답 완료">{tr("응답 완료")}</option>
            <option value="실패">{tr("실패")}</option>
            <option value="취소·시간 초과">{tr("취소·시간 초과")}</option>
          </select>
          <Button
            variant="outline"
            disabled={loading}
            onClick={() => void reload()}
          >
            {tr("기록 새로고침")}
          </Button>
        </div>
        {error && <p role="alert">{tr(error)}</p>}
        {loading && <p role="status">{tr("사용 기록을 불러오고 있습니다.")}</p>}
        <CollectionTable model={table} label={tr("AI 사용 기록")} />
        {!table.table.getFilteredRowModel().rows.length && (
          <p>{tr("표시할 사용 기록이 없습니다.")}</p>
        )}
        <CollectionPagination model={table} label={tr("AI 사용 기록")} />
      </DialogContent>
    </Dialog>
  );
}
