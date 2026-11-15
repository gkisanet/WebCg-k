import { MotionPlayback } from "@webcg/contracts";
import { useEffect, useMemo, useState } from "react";
import type { GraphicDocument } from "./graphic-document";
import { motionDuration } from "./graphic-motion";

/** The existing editor controls share the renderer's clock/state evaluation.
 * Selection/RAF and source changes remain local UI state. */
export function useGraphicMotion(doc: GraphicDocument, contextKey: string) {
  const serialized = JSON.stringify(doc);
  const signature = `${contextKey}:${serialized}`;
  const player = useMemo(
    () => new MotionPlayback(signature, JSON.parse(serialized)),
    [signature, serialized],
  );
  const [selectedStep, setSelectedStep] = useState("");
  const [, setRun] = useState(0);
  const steps = doc.motion?.steps ?? [];
  const step = steps.find((s) => s.id === selectedStep) ?? steps[0];
  const sample = player.sample(performance.now());
  const state = sample.snapshot;
  const active = state.mode !== "design";
  const playing = active && state.playing;
  const currentStep = steps.find((s) => s.id === state.stepId);
  const duration = active ? sample.durationMs : motionDuration(step);
  useEffect(() => {
    if (!playing) return;
    let cancelled = false;
    let raf = 0;
    const tick = () => {
      if (cancelled) return;
      const next = player.sample(performance.now());
      setRun((value) => value + 1);
      if (next.snapshot.playing) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
    };
  }, [player, playing]);
  const action = (fn: (now: number) => unknown) => {
    fn(performance.now());
    setRun((value) => value + 1);
  };
  const design = () => action((now) => player.design(now));
  const playStep = (id = step?.id) => {
    if (!id) return;
    setSelectedStep(id);
    action((now) => player.playStep(id, now));
  };
  return {
    step,
    active,
    playing,
    frame: sample.frame,
    background: sample.background,
    mode: state.mode,
    duration,
    time: active ? state.timeMs : 0,
    label: !active
      ? "디자인 보기"
      : state.mode === "step"
        ? `${currentStep?.name ?? "단계"} · ${playing ? "재생 중" : state.timeMs >= duration ? "다음 입력 대기" : "일시정지"}`
        : state.mode === "cut"
          ? "CUT · 화면 꺼짐"
          : playing
            ? "퇴장 중"
            : "퇴장 완료",
    design,
    selectStep: (id: string) => {
      setSelectedStep(id);
      action((now) =>
        player.seek(id, motionDuration(steps.find((s) => s.id === id)), now),
      );
    },
    playStep,
    out: () => action((now) => player.out(now)),
    selectForEdit: (id: string) => {
      setSelectedStep(id);
      design();
    },
    cut: () => action((now) => player.cut(now)),
    seek: (time: number) => {
      if (step)
        action((now) =>
          player.seek(
            step.id,
            Math.max(0, Math.min(motionDuration(step), time)),
            now,
          ),
        );
    },
    toggle: () => {
      // Resolve the state at the click, not a possibly stale React render.
      const now = performance.now();
      const current = player.sample(now);
      if (current.snapshot.playing) player.pause(now);
      else if (
        current.snapshot.mode === "step" &&
        current.snapshot.timeMs < current.durationMs
      )
        player.resume(now);
      else if (step) {
        setSelectedStep(step.id);
        player.playStep(step.id, now);
      }
      setRun((value) => value + 1);
    },
    next: () => {
      const now = performance.now();
      const current = player.sample(now).snapshot;
      // Existing authoring preview: an explicit NEXT after completed OUT/CUT
      // starts a new local rehearsal. Live output hosts must issue a new TAKE.
      if (
        !current.playing &&
        (current.mode === "out" || current.mode === "cut")
      )
        player.design(now);
      const next = player.next(now);
      if (next.snapshot.mode === "step") setSelectedStep(next.snapshot.stepId);
      setRun((value) => value + 1);
    },
  };
}
export type GraphicMotionController = ReturnType<typeof useGraphicMotion>;
