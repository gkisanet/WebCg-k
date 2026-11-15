export {
  cutMotionFrame,
  defaultMotionOut,
  emptyMotion,
  type GraphicMotion,
  initialMotionFrame,
  type MotionDocument,
  type MotionEasing,
  type MotionFrame,
  type MotionOut,
  type MotionPose,
  type MotionPreset,
  type MotionStep,
  type MotionTrack,
  motionDuration,
  motionEasings,
  motionPresets,
  restPose,
  sampleMotionOut,
  sampleMotionStep,
} from "@webcg/contracts";

import {
  type GraphicMotion,
  type MotionTrack,
  motionEasings,
  motionPresets,
  restPose,
  staticGraphicMotionSchema,
} from "@webcg/contracts";
import type { GraphicDocument } from "./graphic-document";

export function newMotionTrack(nodeId: string): MotionTrack {
  const { visible: _, ...to } = restPose;
  return {
    id: crypto.randomUUID(),
    nodeId,
    kind: "enter",
    preset: "fade",
    easing: "easeOut",
    delayMs: 0,
    durationMs: 500,
    to,
  };
}

export function validateMotion(doc: GraphicDocument, motion: GraphicMotion) {
  const parsed = staticGraphicMotionSchema.safeParse(motion);
  if (!parsed.success)
    throw Error(
      parsed.error.issues[0]?.message ?? "키프레임과 곡선 설정을 확인하세요.",
    );
  const bounded = (value: number, min: number, max: number) =>
    Number.isFinite(value) && value >= min && value <= max;
  if (
    motion.steps.length > 20 ||
    new Set(motion.steps.map((s) => s.id)).size !== motion.steps.length
  )
    throw Error("단계는 서로 다른 ID로 최대 20개까지 만들 수 있습니다.");
  const ids = new Set<string>();
  for (const step of motion.steps) {
    if (!step.id || !step.name.trim() || step.name.length > 60)
      throw Error("단계 이름은 1~60자로 입력하세요.");
    const nodes = new Set<string>();
    for (const track of step.tracks) {
      if (
        !track.id ||
        ids.has(track.id) ||
        nodes.has(track.nodeId) ||
        !doc.elements.some((n) => n.id === track.nodeId)
      )
        throw Error("한 단계에는 요소별 동작을 하나씩 연결하세요.");
      ids.add(track.id);
      nodes.add(track.nodeId);
      if (
        !["enter", "change", "exit"].includes(track.kind) ||
        !Object.hasOwn(motionPresets, track.preset) ||
        !Object.hasOwn(motionEasings, track.easing) ||
        !bounded(track.delayMs, 0, 10000) ||
        !bounded(track.durationMs, 0, 10000) ||
        !bounded(track.to.x, -7680, 7680) ||
        !bounded(track.to.y, -7680, 7680) ||
        !bounded(track.to.scale, 0.01, 4) ||
        !bounded(track.to.rotation, -720, 720) ||
        !bounded(track.to.opacity, 0, 1)
      )
        throw Error("동작의 시간·위치·크기 범위를 확인하세요.");
    }
  }
  if (
    !Object.hasOwn(motionPresets, motion.out.preset) ||
    !Object.hasOwn(motionEasings, motion.out.easing) ||
    !bounded(motion.out.durationMs, 0, 10000)
  )
    throw Error("퇴장 효과와 시간을 확인하세요.");
}
export function setGraphicMotion(
  doc: GraphicDocument,
  motion: GraphicMotion,
): GraphicDocument {
  validateMotion(doc, motion);
  return { ...doc, motion };
}

/** Structural element edits clean stale references; duplication receives independent track IDs. */
export function reconcileMotion(
  doc: GraphicDocument,
  copies: Record<string, string> = {},
): GraphicDocument {
  if (!doc.motion) return doc;
  return {
    ...doc,
    motion: {
      ...doc.motion,
      steps: doc.motion.steps.map((step) => ({
        ...step,
        tracks: step.tracks.flatMap((track) => [
          ...(doc.elements.some((n) => n.id === track.nodeId) ? [track] : []),
          ...(copies[track.nodeId]
            ? [
                {
                  ...structuredClone(track),
                  id: crypto.randomUUID(),
                  nodeId: copies[track.nodeId] ?? track.nodeId,
                },
              ]
            : []),
        ]),
      })),
    },
  };
}
