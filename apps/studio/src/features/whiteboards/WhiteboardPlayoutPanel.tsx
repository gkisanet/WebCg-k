import { Link } from "@tanstack/react-router";
import { type WhiteboardLive, whiteboardPageSchema } from "@webcg/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { type GraphicApi, messageFor } from "../../services/api";
import { paintBoard } from "./ink";
import { useWhiteboardReader } from "./useWhiteboardLive";
import {
  type BoardExecution,
  useWhiteboardOutput,
} from "./useWhiteboardOutput";
import "./whiteboards.css";

function BoardPreview({ value }: { value: WhiteboardLive }) {
  useLocale();
  const canvas = useRef<HTMLCanvasElement>(null),
    painted = useRef("");
  useEffect(() => {
    if (
      canvas.current &&
      value.content &&
      painted.current !== `${value.id}:${value.version}`
    ) {
      paintBoard(canvas.current, value.content.strokes);
      painted.current = `${value.id}:${value.version}`;
    }
  }, [value]);
  return value.content ? (
    <div className="wb-readonly-viewport">
      <canvas
        ref={canvas}
        width={value.content.width}
        height={value.content.height}
        role="img"
        aria-label={tr("판서 PVW · 읽기 전용")}
        data-strokes={value.content.strokes.length}
      />
    </div>
  ) : null;
}
export function WhiteboardPlayoutPanel({
  api,
  execution,
}: {
  api: GraphicApi;
  execution: BoardExecution;
}) {
  useLocale();
  const [items, setItems] = useState<
      { id: string; name: string; revision: number }[]
    >([]),
    [cursor, setCursor] = useState<string | null>(null),
    [selected, setSelected] = useState<string | null>(null),
    [error, setError] = useState("");
  const reader = useWhiteboardReader(api, selected),
    remote = reader.value?.id === selected ? reader.value : null;
  const board =
    remote?.content && selected
      ? { id: selected, content: remote.content }
      : null;
  const output = useWhiteboardOutput(execution, reader.error ? null : board);
  const load = useCallback(
    async (after?: string) => {
      try {
        const page = whiteboardPageSchema.parse(
          await api.request(`/whiteboards${after ? `?after=${after}` : ""}`),
        );
        setItems((old) => (after ? [...old, ...page.items] : page.items));
        setCursor(page.nextCursor);
        setError("");
      } catch (e) {
        setError(messageFor(e));
      }
    },
    [api],
  );
  useEffect(() => {
    void load();
  }, [load]);
  const pending =
    execution.busy ||
    execution.uncertain ||
    !!execution.session?.pendingCommandId;
  const blocked = pending || execution.role !== "main";
  const active = execution.session?.forcedStop
    ? undefined
    : execution.session?.observed.snapshot.whiteboard;
  return (
    <section className="wb-panel wb-playout" aria-label={tr("판서 송출 제어")}>
      <div className="wb-document-tools">
        <select
          aria-label={tr("송출할 판서 보드")}
          value={selected ?? ""}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="" disabled>
            {tr("보드 선택")}
          </option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <Button size="sm" variant="ghost" onClick={() => void load()}>
          {tr("목록 새로고침")}
        </Button>
        {cursor && (
          <Button size="sm" variant="ghost" onClick={() => void load(cursor)}>
            {tr("더 불러오기")}
          </Button>
        )}
        <Button size="sm" variant="outline" asChild>
          <Link
            to="/whiteboards"
            search={{
              workspace: api.workspace,
              ...(selected ? { selection: selected } : {}),
            }}
            target="_blank"
            rel="noopener noreferrer"
          >
            {tr("에디터 열기")}
          </Link>
        </Button>
      </div>
      <div className="wb-output-tools">
        <Button
          size="sm"
          disabled={blocked || !board || !!reader.error}
          onClick={() => void output.on()}
        >
          PVW → PGM
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={blocked || !active}
          onClick={() => void output.off()}
        >
          {tr("판서 끄기")}
        </Button>
        {execution.uncertain && (
          <Button
            size="sm"
            variant="outline"
            disabled={execution.busy}
            onClick={() => void execution.resolve()}
          >
            {tr("같은 요청 결과 확인")}
          </Button>
        )}
      </div>
      {(error || reader.error) && <p role="alert">{error || reader.error}</p>}
      <p role="status" aria-label={tr("판서 미리보기 상태")}>
        {selected
          ? remote
            ? `${remote.content?.name} · ${remote.active ? "에디터 실시간 연결" : "마지막 확인 화면"}`
            : tr("미리보기 불러오는 중")
          : items.length
            ? tr("보드를 선택해 PVW에서 확인하세요.")
            : tr("저장된 판서 없음")}
      </p>
      <p role="status" aria-label={tr("판서 출력 연결")}>
        {output.notice || tr("PGM 연결 대기")}
        {active
          ? tr(" · 현재 출력: {{value0}} · {{value1}}", {
              value0: active.content.name,
              value1: execution.mode === "live" ? tr("본방") : tr("리허설"),
            })
          : ""}
      </p>
      {remote && <BoardPreview value={remote} />}
    </section>
  );
}
