import {
  type WhiteboardContent,
  whiteboardContentSchema,
  whiteboardPageSchema,
  whiteboardSchema,
  whiteboardWriteSchema,
} from "@webcg/contracts";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import { ResourceTable } from "../../connected/library/ResourceTable";
import { tr, useLocale } from "../../i18n";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";
import { BoardCanvas } from "./BoardCanvas";
import { useWhiteboardPublisher } from "./useWhiteboardLive";
import "./whiteboards.css";

type Summary = { id: string; name: string; revision: number };
type Draft = {
  id: string;
  revision: number;
  content: WhiteboardContent;
  dirty: boolean;
};
type Pending = {
  id: string;
  key: string;
  body: { expectedRevision: number; content: WhiteboardContent };
};
export function WhiteboardPanel({
  api,
  list = false,
  initialId,
}: {
  api: GraphicApi;
  list?: boolean;
  initialId?: string;
}) {
  useLocale();
  return (
    <BoardSession
      key={`${api.owner}:${api.workspace}`}
      api={api}
      list={list}
      initialId={initialId}
    />
  );
}
function BoardSession({
  api,
  list,
  initialId,
}: {
  api: GraphicApi;
  list: boolean;
  initialId?: string;
}) {
  useLocale();
  useSyncExternalStore(api.session.subscribe, api.session.snapshot);
  const storageKey = `webcg:whiteboard:v1:${api.owner}:${api.workspace}`;
  const [recovery] = useState(() => {
    try {
      const raw = JSON.parse(sessionStorage.getItem(storageKey) ?? "null"),
        v = raw?.board ?? raw;
      if (
        !v ||
        !/^[0-9a-f-]{36}$/i.test(v.id) ||
        !Number.isSafeInteger(v.revision) ||
        v.revision < 0
      )
        return null;
      const board: Draft = {
        id: v.id,
        revision: v.revision,
        content: whiteboardContentSchema.parse(v.content),
        dirty: true,
      };
      const pending = raw?.pending;
      return {
        board,
        pending:
          pending &&
          pending.id === board.id &&
          typeof pending.key === "string" &&
          pending.key.length >= 8
            ? ({
                id: pending.id,
                key: pending.key,
                body: whiteboardWriteSchema.parse(pending.body),
              } as Pending)
            : null,
      };
    } catch {
      return null;
    }
  });
  const [board, setBoard] = useState<Draft | null>(recovery?.board ?? null);
  const live = useWhiteboardPublisher(api, board, api.allowed("draft.edit"));
  const [items, setItems] = useState<Summary[]>([]),
    [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [status, setStatus] = useState("");
  const [search, setSearch] = useState(""),
    [conflict, setConflict] = useState(false);
  const [pending, setPending] = useState<Pending | null>(
    recovery?.pending ?? null,
  );
  const generation = useRef(0),
    busyRef = useRef(false);
  const canEdit = api.allowed("draft.edit");
  const load = useCallback(
    async (after?: string) => {
      try {
        const result = whiteboardPageSchema.parse(
          await api.request(`/whiteboards${after ? `?after=${after}` : ""}`),
        );
        setItems((old) => (after ? [...old, ...result.items] : result.items));
        setCursor(result.nextCursor);
        setError("");
      } catch (e) {
        setError(messageFor(e));
      }
    },
    [api],
  );
  useEffect(() => {
    void load();
    return () => {
      generation.current++;
    };
  }, [load]);
  useEffect(() => {
    try {
      if (board?.dirty || pending)
        sessionStorage.setItem(storageKey, JSON.stringify({ board, pending }));
      else sessionStorage.removeItem(storageKey);
    } catch {
      setError(
        "이 창의 복구 초안을 보관하지 못했습니다. 창을 닫기 전에 서버에 저장하세요.",
      );
    }
  }, [board, pending, storageKey]);
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (board?.dirty || pending) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [board?.dirty, pending]);
  const select = async (id: string) => {
    if (busyRef.current || board?.dirty || pending) return;
    busyRef.current = true;
    setBusy(true);
    const version = ++generation.current;
    try {
      const value = whiteboardSchema.parse(
        await api.request(`/whiteboards/${id}`),
      );
      if (version === generation.current) {
        setBoard({ ...value, dirty: false });
        setConflict(false);
        setError("");
        setStatus("저장된 보드를 열었습니다.");
      }
    } catch (e) {
      setError(messageFor(e));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const selectRef = useRef(select);
  selectRef.current = select;
  const opened = useRef("");
  useEffect(() => {
    if (
      initialId &&
      /^[0-9a-f-]{36}$/i.test(initialId) &&
      opened.current !== initialId &&
      !board
    ) {
      opened.current = initialId;
      void selectRef.current(initialId);
    }
  }, [initialId, board]);
  const create = (copy = false) => {
    if (busyRef.current || pending || (!copy && board?.dirty)) return;
    setBoard({
      id: crypto.randomUUID(),
      revision: 0,
      content:
        copy && board
          ? {
              ...board.content,
              name: `${board.content.name.slice(0, 112)} 사본`,
            }
          : { name: "새 판서", width: 1920, height: 1080, strokes: [] },
      dirty: true,
    });
    setConflict(false);
    setError("");
    setStatus("새 보드 · 저장 전");
  };
  const save = async () => {
    if (!board || !canEdit || busyRef.current || conflict) return;
    const request = pending ?? {
      id: board.id,
      key: crypto.randomUUID(),
      body: {
        expectedRevision: board.revision,
        content: structuredClone(board.content),
      },
    };
    setPending(request);
    busyRef.current = true;
    setBusy(true);
    setError("");
    setStatus("저장 중");
    try {
      const result = whiteboardSchema.parse(
        await api.json(
          `/whiteboards/${request.id}`,
          "PUT",
          request.body,
          request.key,
        ),
      );
      setBoard((current) =>
        current?.id === result.id
          ? {
              ...current,
              revision: result.revision,
              content:
                JSON.stringify(current.content) ===
                JSON.stringify(request.body.content)
                  ? result.content
                  : current.content,
              dirty:
                JSON.stringify(current.content) !==
                JSON.stringify(request.body.content),
            }
          : current,
      );
      setPending(null);
      setStatus("서버에 저장됨");
      void load();
    } catch (e) {
      setError(
        e instanceof RequestError && e.code === "revision_conflict"
          ? "다른 창에서 변경했습니다. 현재 초안을 사본으로 저장하거나, 초안을 닫고 최신 보드를 다시 여세요."
          : messageFor(e),
      );
      setStatus("저장되지 않음 · 초안 유지");
      if (e instanceof RequestError && e.status >= 400 && e.status < 500) {
        setPending(null);
        if (e.code === "revision_conflict") setConflict(true);
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };
  const close = () => {
    if (busy || pending) return;
    setBoard(null);
    setConflict(false);
    setError("");
    setStatus("보드를 선택하세요.");
  };
  return (
    <section
      className={`wb-panel ${list ? "wb-page" : ""}`}
      aria-label={tr("판서 편집")}
      onKeyDown={(e) => {
        if (
          e.key === " " ||
          e.key === "Delete" ||
          ((e.ctrlKey || e.metaKey) && ["z", "y"].includes(e.key.toLowerCase()))
        )
          e.stopPropagation();
      }}
    >
      {list && <h1>{tr("판서")}</h1>}
      {board && (
        <div className="wb-live-state">
          <span role="status" aria-label={tr("에디터 실시간 연결")}>
            {board.revision === 0
              ? tr("저장 전 · 송출 선택 불가")
              : live.notice}
          </span>
          {["error", "blocked"].includes(live.phase) && (
            <Button size="sm" variant="outline" onClick={live.retry}>
              {tr("실시간 연결 재시도")}
            </Button>
          )}
        </div>
      )}
      <div className="wb-document-tools">
        <select
          aria-label={tr("판서 보드")}
          value={board?.id ?? ""}
          disabled={busy || !!board?.dirty || !!pending}
          onChange={(e) => void select(e.target.value)}
        >
          <option value="" disabled>
            {tr("보드 선택")}
          </option>
          {board && !items.some((i) => i.id === board.id) && (
            <option value={board.id}>{board.content.name}</option>
          )}
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <Button
          size="sm"
          variant="outline"
          disabled={!canEdit || busy || !!board?.dirty || !!pending}
          onClick={() => create()}
        >
          {tr("새 보드")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={busy}
          onClick={() => void load()}
        >
          {tr("목록 새로고침")}
        </Button>
        {cursor && (
          <Button size="sm" variant="ghost" onClick={() => void load(cursor)}>
            {tr("더 불러오기")}
          </Button>
        )}
        {board && (
          <>
            <input
              aria-label={tr("판서 보드 이름")}
              value={board.content.name}
              maxLength={120}
              disabled={!canEdit || busy || !!pending || !live.writable}
              onChange={(e) =>
                setBoard({
                  ...board,
                  dirty: true,
                  content: { ...board.content, name: e.target.value },
                })
              }
            />
            <Button
              size="sm"
              disabled={
                !canEdit ||
                busy ||
                conflict ||
                (!board.dirty && !pending) ||
                !board.content.name.trim()
              }
              onClick={() => void save()}
            >
              {pending ? tr("같은 요청 다시 저장") : tr("저장")}
            </Button>
            {conflict && (
              <Button size="sm" onClick={() => create(true)}>
                {tr("사본으로 보관")}
              </Button>
            )}
            <Button
              size="sm"
              variant="ghost"
              disabled={busy || !!pending}
              onClick={() => {
                if (
                  !board.dirty ||
                  window.confirm("저장하지 않은 판서를 버리고 닫을까요?")
                )
                  close();
              }}
            >
              {tr("보드 닫기")}
            </Button>
          </>
        )}
      </div>
      {error && <p role="alert">{tr(error)}</p>}
      <p role="status">
        {busy
          ? tr("처리 중")
          : board?.dirty
            ? tr("저장되지 않은 변경 · 이 창에 복구 초안 보관")
            : status || tr("보드 선택")}
        {board
          ? tr(" · r{{value0}} · {{value1}} × {{value2}} · {{value3}}개 획", {
              value0: board.revision,
              value1: board.content.width,
              value2: board.content.height,
              value3: board.content.strokes.length,
            })
          : ""}
      </p>
      {list && !board && (
        <>
          <input
            aria-label={tr("판서 검색")}
            placeholder={tr("보드 이름 검색")}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <ResourceTable
            rows={items.filter((i) => i.name.includes(search))}
            columns={[
              {
                id: "name",
                title: "보드 이름",
                value: (i) => i.name,
                render: (i) => (
                  <Button variant="ghost" onClick={() => void select(i.id)}>
                    {i.name}
                  </Button>
                ),
              },
              { id: "revision", title: "저장 버전", value: (i) => i.revision },
            ]}
            label={tr("판서 목록")}
            rowId={(i) => i.id}
            resetKey={search}
          />
        </>
      )}
      {board ? (
        <>
          <label className="wb-resolution">
            {tr("좌표 기준")}{" "}
            <select
              aria-label={tr("판서 해상도")}
              disabled={
                !canEdit ||
                busy ||
                !!pending ||
                board.revision > 0 ||
                board.content.strokes.length > 0
              }
              value={board.content.width}
              onChange={(e) => {
                const uhd = e.target.value === "3840";
                setBoard({
                  ...board,
                  dirty: true,
                  content: {
                    ...board.content,
                    width: uhd ? 3840 : 1920,
                    height: uhd ? 2160 : 1080,
                  },
                });
              }}
            >
              <option value="1920">HD · 1920 × 1080</option>
              <option value="3840">UHD · 3840 × 2160</option>
            </select>
          </label>
          <BoardCanvas
            key={board.id}
            board={board.content}
            disabled={!canEdit || busy || !!pending || !live.writable}
            previewStroke={live.previewStroke}
            change={(content) => setBoard({ ...board, content, dirty: true })}
          />
        </>
      ) : (
        <div className="wb-empty">
          {items.length
            ? tr("보드를 선택해 판서를 시작하세요.")
            : tr("저장된 판서가 없습니다.")}
          {!canEdit && tr(" · 읽기 전용")}
        </div>
      )}
    </section>
  );
}
