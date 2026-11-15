import {
  type InkStroke,
  type WhiteboardContent,
  type WhiteboardLive,
  whiteboardContentSchema,
  whiteboardLiveSchema,
} from "@webcg/contracts";
import { useEffect, useRef, useState } from "react";
import { type GraphicApi, RequestError } from "../../services/api";

type Board = { id: string; revision: number; content: WhiteboardContent };
export function useWhiteboardPublisher(
  api: GraphicApi,
  board: Board | null,
  enabled: boolean,
) {
  const [phase, setPhase] = useState<
      "idle" | "connecting" | "online" | "blocked" | "error"
    >("idle"),
    [notice, setNotice] = useState("");
  const [attempt, setAttempt] = useState(0);
  const draft = useRef<InkStroke | null>(null),
    latest = useRef(board);
  latest.current = board;
  const boardId = board?.id,
    ready = !!board && board.revision > 0;
  useEffect(() => {
    void attempt;
    if (!enabled || !boardId || !ready) {
      setPhase("idle");
      return;
    }
    let stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined;
    const editorKey = `webcg:whiteboard-editor:v1:${api.owner}:${api.workspace}:${boardId}`;
    let editorId: string = crypto.randomUUID();
    try {
      const stored = sessionStorage.getItem(editorKey);
      if (stored && /^[0-9a-f-]{36}$/i.test(stored)) editorId = stored;
      else sessionStorage.setItem(editorKey, editorId);
    } catch {}
    const generation = crypto.randomUUID(),
      path = `/whiteboards/${boardId}/live`;
    let current: WhiteboardLive | null = null,
      lastSent = 0,
      failures = 0,
      pending: unknown = null;
    const release = () =>
      api
        .json(path, "PUT", { kind: "release", editorId, generation })
        .catch(() => {});
    const nextContent = () => {
      const b = latest.current;
      if (!b || b.id !== boardId) return null;
      return {
        ...b.content,
        strokes: [
          ...b.content.strokes,
          ...(draft.current ? [draft.current] : []),
        ],
      };
    };
    const tick = async () => {
      if (stopped) return;
      try {
        const b = latest.current,
          content = nextContent();
        if (!b || !content) return;
        if (!whiteboardContentSchema.safeParse(content).success) {
          setNotice(
            "보드 이름과 획 제한을 확인하세요. 마지막 전송 화면을 유지합니다.",
          );
          timer = setTimeout(() => void tick(), 250);
          return;
        }
        if (!pending) {
          if (!current) {
            const observed = whiteboardLiveSchema.parse(
              await api.request(path),
            );
            if (stopped) return;
            pending = {
              kind: "claim",
              ...(observed.active &&
              observed.writer?.editorId === editorId &&
              observed.writer.actorId === api.owner &&
              observed.generation
                ? { replaceGeneration: observed.generation }
                : {}),
              editorId,
              generation,
              expectedRevision: b.revision,
              content,
            };
            setPhase("connecting");
          } else {
            let keep = 0;
            while (
              keep < content.strokes.length &&
              keep < (current.content?.strokes.length ?? 0) &&
              JSON.stringify(content.strokes[keep]) ===
                JSON.stringify(current.content?.strokes[keep])
            )
              keep++;
            const changed =
              keep !== content.strokes.length ||
              keep !== current.content?.strokes.length ||
              content.name !== current.content?.name;
            if (!changed && Date.now() - lastSent < 3000) {
              timer = setTimeout(() => void tick(), 250);
              return;
            }
            pending = {
              kind: "update",
              editorId,
              generation,
              sequence: current.sequence + (changed ? 1 : 0),
              ...(changed
                ? {
                    patch: {
                      keep,
                      strokes: content.strokes.slice(keep),
                      name: content.name,
                    },
                  }
                : {}),
            };
          }
        }
        const response = whiteboardLiveSchema.parse(
          await api.json(path, "PUT", pending),
        );
        if (stopped) {
          void release();
          return;
        }
        current = response;
        pending = null;
        failures = 0;
        lastSent = Date.now();
        setPhase("online");
        setNotice("실시간 미리보기 연결됨 · 저장은 별도입니다.");
        timer = setTimeout(() => void tick(), 250);
      } catch (error) {
        if (stopped) return;
        if (
          error instanceof RequestError &&
          error.status >= 400 &&
          error.status < 500
        ) {
          setPhase(
            error.code === "whiteboard_editor_busy" ? "blocked" : "error",
          );
          setNotice(
            error.code === "whiteboard_editor_busy"
              ? "다른 에디터가 이 보드를 편집 중입니다. 편집 종료 후 다시 연결하세요."
              : "편집 연결이 바뀌었습니다. 초안을 확인하고 다시 연결하세요.",
          );
          return;
        }
        failures++;
        setPhase("connecting");
        setNotice("실시간 연결 확인 중 · 마지막 화면과 초안을 유지합니다.");
        if (failures < 3) timer = setTimeout(() => void tick(), 1000);
        else {
          setPhase("error");
          setNotice("실시간 연결 실패 · 초안을 유지했습니다. 다시 연결하세요.");
        }
      }
    };
    void tick();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      draft.current = null;
      void release();
    };
  }, [api, boardId, ready, enabled, attempt]);
  return {
    phase,
    notice,
    retry: () => setAttempt((n) => n + 1),
    previewStroke: (stroke: InkStroke | null) => {
      draft.current = stroke;
    },
    writable: phase === "online" || phase === "idle",
  };
}
export function useWhiteboardReader(api: GraphicApi, id: string | null) {
  const [value, setValue] = useState<WhiteboardLive | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    setValue(null);
    setError("");
    if (!id) return;
    let stopped = false,
      timer: ReturnType<typeof setTimeout> | undefined,
      previous: WhiteboardLive | null = null;
    const cancellation = new AbortController();
    const tick = async () => {
      try {
        const result = whiteboardLiveSchema.parse(
          await api.request(
            `/whiteboards/${id}/live${previous ? `?after=${encodeURIComponent(previous.version)}` : ""}`,
            { signal: cancellation.signal },
          ),
        );
        if (stopped) return;
        const next = {
          ...result,
          content: result.content ?? previous?.content,
        };
        if (!next.content) throw Error("whiteboard_live_content_missing");
        if (
          previous?.version !== next.version ||
          previous.active !== next.active
        )
          setValue(next);
        previous = next;
        setError("");
      } catch {
        if (!stopped)
          setError("에디터 연결을 확인하세요. 마지막 미리보기를 유지합니다.");
      } finally {
        if (!stopped) timer = setTimeout(() => void tick(), 500);
      }
    };
    void tick();
    return () => {
      stopped = true;
      cancellation.abort();
      if (timer) clearTimeout(timer);
    };
  }, [api, id]);
  return { value, error };
}
