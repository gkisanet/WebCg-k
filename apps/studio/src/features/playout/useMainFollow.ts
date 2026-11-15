import type { PlayoutExecutionSession, PlayoutProject } from "@webcg/contracts";
import { useEffect, useRef, useState } from "react";

export type FollowMode = "off" | "soft" | "auto";
export function useMainFollow({
  project,
  session,
  serverNow,
  paused,
  move,
}: {
  project: PlayoutProject | undefined;
  session: PlayoutExecutionSession | null;
  serverNow: () => number;
  paused: boolean;
  move: (sequenceId: string, gu: number) => void;
}) {
  const [mode, setMode] = useState<FollowMode>("soft"),
    [personal, setPersonal] = useState(false),
    [remaining, setRemaining] = useState(3);
  const activity = useRef(performance.now()),
    pointer = useRef(false),
    composing = useRef(false);
  const latest = useRef({
    project,
    session,
    serverNow,
    paused,
    move,
    mode,
    personal,
  });
  latest.current = {
    project,
    session,
    serverNow,
    paused,
    move,
    mode,
    personal,
  };
  const current = session?.sharedCursor;
  const valid =
    !!current &&
    current.epoch === session?.lease.epoch &&
    current.projectRevision === project?.revision &&
    (session?.lease.expiresAtMs ?? 0) > serverNow() &&
    !!project?.sequences.some(
      (sequence) => sequence.id === current.sequenceId,
    ) &&
    !paused;
  const returnToMain = () => {
    if (!valid || !current) return;
    move(current.sequenceId, current.gu);
    setPersonal(false);
  };
  const touch = () => {
    activity.current = performance.now();
    setPersonal(true);
    setRemaining(3);
  };
  useEffect(() => {
    if (valid && current && mode !== "off" && !personal)
      move(current.sequenceId, current.gu);
  }, [valid, current, mode, personal, move]);
  useEffect(() => {
    const down = () => {
      pointer.current = true;
    };
    const up = () => {
      pointer.current = false;
      activity.current = performance.now();
    };
    const start = () => {
      composing.current = true;
    };
    const end = () => {
      composing.current = false;
      activity.current = performance.now();
    };
    const timer = setInterval(() => {
      const state = latest.current;
      if (state.mode !== "auto" || !state.personal) return;
      const input = document.activeElement?.matches(
        "input,textarea,select,[contenteditable=true]",
      );
      if (
        document.hidden ||
        pointer.current ||
        composing.current ||
        input ||
        document.querySelector('[role="dialog"]')
      ) {
        activity.current = performance.now();
        return;
      }
      const seconds = Math.max(
        0,
        Math.ceil((3000 - (performance.now() - activity.current)) / 1000),
      );
      setRemaining(seconds);
      const cursor = state.session?.sharedCursor;
      if (
        !seconds &&
        !state.paused &&
        cursor &&
        cursor.projectRevision === state.project?.revision &&
        cursor.epoch === state.session?.lease.epoch &&
        (state.session?.lease.expiresAtMs ?? 0) > state.serverNow()
      ) {
        state.move(cursor.sequenceId, cursor.gu);
        setPersonal(false);
      }
    }, 250);
    window.addEventListener("pointerdown", down);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", up);
    window.addEventListener("compositionstart", start);
    window.addEventListener("compositionend", end);
    return () => {
      clearInterval(timer);
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("blur", up);
      window.removeEventListener("compositionstart", start);
      window.removeEventListener("compositionend", end);
    };
  }, []);
  return {
    mode,
    setMode,
    touch,
    returnToMain,
    valid,
    personal,
    status:
      mode === "off"
        ? "개인 미리보기"
        : !valid
          ? "공유 위치 대기"
          : personal
            ? mode === "auto"
              ? `개인 확인 · ${remaining}초 뒤 복귀`
              : "개인 확인 중"
            : "메인 따라감",
  };
}
