import type { InkStroke, WhiteboardContent } from "@webcg/contracts";
import { useEffect, useRef, useState } from "react";
import type { usePlayoutExecution } from "../playout/usePlayoutExecution";
export type BoardExecution = ReturnType<typeof usePlayoutExecution>;
type Board = { id: string; content: WhiteboardContent };
type Pin = {
  sessionId: string;
  epoch: number;
  executionId: string;
  boardId: string;
};
export function useWhiteboardOutput(
  execution: BoardExecution | undefined,
  board: Board | null,
) {
  const [pin, setPin] = useState<Pin | null>(null),
    [notice, setNotice] = useState("");
  const [armed, setArmed] = useState(false);
  const available = !!execution;
  const draft = useRef<InkStroke | null>(null),
    sending = useRef(false);
  const arm = useRef<{
    sessionId: string;
    epoch: number;
    boardId: string;
    previous?: string;
    previousCommandId?: string;
  } | null>(null);
  const comparison = useRef<{
    key: string;
    strokes: InkStroke[];
    draft: InkStroke | null;
  } | null>(null);
  const outputPresent =
    !execution?.session?.forcedStop &&
    !!execution?.session?.observed.snapshot.whiteboard;
  const pendingOutput = !!execution?.session?.pendingCommandId;
  useEffect(() => {
    if (notice === "판서 끄기 적용 확인 중" && !pendingOutput && !outputPresent)
      setNotice("판서 꺼짐 · 타임라인 출력 유지");
  }, [notice, pendingOutput, outputPresent]);
  const latest = useRef({ execution, board, pin });
  latest.current = { execution, board, pin };
  useEffect(() => {
    if (!available || (!pin && !armed)) return;
    const timer = setInterval(() => {
      const { execution: e, board: b, pin: p } = latest.current,
        s = e?.session;
      if (!e || !s) return;
      const observed = s.forcedStop
        ? undefined
        : s.observed.snapshot.whiteboard;
      if (arm.current) {
        const a = arm.current;
        if (
          e.command?.id !== a.previousCommandId &&
          e.command?.action.kind === "whiteboard" &&
          ["failed", "unconfirmed"].includes(e.command.status)
        ) {
          arm.current = null;
          setArmed(false);
          setNotice(
            "출력 적용을 확인하지 못했습니다. 상태 확인 후 다시 송출하세요.",
          );
          return;
        }
        if (
          s.identity.sessionId !== a.sessionId ||
          s.lease.epoch !== a.epoch ||
          e.role !== "main"
        ) {
          arm.current = null;
          setArmed(false);
          setNotice("조작권이 바뀌었습니다. 출력을 확인하고 다시 연결하세요.");
        } else if (
          observed?.boardId === a.boardId &&
          observed.executionId !== a.previous
        ) {
          setPin({ ...a, executionId: observed.executionId });
          arm.current = null;
          setArmed(false);
          setNotice("PGM 연결 · 변경한 획을 전송합니다.");
        }
      }
      if (!p) return;
      if (
        !b ||
        b.id !== p.boardId ||
        s.identity.sessionId !== p.sessionId ||
        s.lease.epoch !== p.epoch ||
        observed?.executionId !== p.executionId ||
        e.role !== "main"
      ) {
        setPin(null);
        setNotice("출력 대상 또는 조작권이 바뀌어 연결을 해제했습니다.");
        return;
      }
      if (
        e.command?.action.kind === "whiteboard" &&
        ["failed", "unconfirmed"].includes(e.command.status)
      ) {
        setPin(null);
        setNotice(
          "출력 적용을 확인하지 못했습니다. 상태 확인 후 다시 연결하세요.",
        );
        return;
      }
      if (sending.current || e.busy || e.uncertain || s.pendingCommandId)
        return;
      const comparisonKey = `${observed.executionId}:${observed.revision}`;
      if (
        comparison.current?.key === comparisonKey &&
        comparison.current.strokes === b.content.strokes &&
        comparison.current.draft === draft.current
      )
        return;
      comparison.current = {
        key: comparisonKey,
        strokes: b.content.strokes,
        draft: draft.current,
      };
      const strokes = [
        ...b.content.strokes,
        ...(draft.current ? [draft.current] : []),
      ];
      let keep = 0;
      while (
        keep < strokes.length &&
        keep < observed.content.strokes.length &&
        JSON.stringify(strokes[keep]) ===
          JSON.stringify(observed.content.strokes[keep])
      )
        keep++;
      if (keep === strokes.length && keep === observed.content.strokes.length)
        return;
      sending.current = true;
      void e
        .controlWhiteboard(
          {
            operation: "edit",
            executionId: p.executionId,
            expectedRevision: observed.revision,
            keep,
            strokes: strokes.slice(keep),
          },
          p,
        )
        .then((ok) => {
          if (!ok) {
            setPin(null);
            setNotice("전송 실패 · 출력 확인 후 다시 연결하세요.");
          }
        })
        .finally(() => {
          sending.current = false;
        });
    }, 200);
    return () => clearInterval(timer);
  }, [available, pin, armed]);
  const on = async () => {
    const e = latest.current.execution,
      b = latest.current.board,
      s = e?.session;
    if (
      !e ||
      !s ||
      !b ||
      sending.current ||
      e.busy ||
      e.uncertain ||
      s.pendingCommandId
    )
      return;
    sending.current = true;
    setPin(null);
    arm.current = {
      sessionId: s.identity.sessionId,
      epoch: s.lease.epoch,
      boardId: b.id,
      previous: s.observed.snapshot.whiteboard?.executionId,
      previousCommandId: e.command?.id,
    };
    setArmed(true);
    setNotice("판서 출력 적용 확인 중");
    try {
      if (
        !(await e.controlWhiteboard(
          { operation: "on", boardId: b.id, content: b.content },
          arm.current,
        ))
      ) {
        arm.current = null;
        setArmed(false);
        setNotice("판서 출력 요청을 확인하세요.");
      }
    } finally {
      sending.current = false;
    }
  };
  const off = async () => {
    const e = latest.current.execution,
      s = e?.session,
      w = s?.forcedStop ? undefined : s?.observed.snapshot.whiteboard;
    if (
      !e ||
      !s ||
      !w ||
      e.busy ||
      e.uncertain ||
      s.pendingCommandId ||
      sending.current
    )
      return;
    setPin(null);
    arm.current = null;
    setArmed(false);
    setNotice("판서 끄기 적용 확인 중");
    await e.controlWhiteboard(
      { operation: "off", executionId: w.executionId },
      { sessionId: s.identity.sessionId, epoch: s.lease.epoch },
    );
  };
  return {
    pin,
    notice,
    on,
    off,
    previewStroke: (stroke: InkStroke | null) => {
      draft.current = stroke;
    },
    clearDraft: () => {
      draft.current = null;
    },
  };
}
