import {
  type MotionCurve,
  type MotionKeyframes,
  motionProperties,
  sampleMotionCurve,
} from "./motion-keyframes";
/** Deterministic authored-motion evaluation without UI or platform dependencies. */
export interface MotionDocument {
  elements: readonly { id: string; hidden: boolean }[];
  motion?: GraphicMotion;
}

export const motionPresets = {
  fade: "페이드",
  left: "왼쪽",
  right: "오른쪽",
  up: "위쪽",
  down: "아래쪽",
  zoom: "확대·축소",
} as const;
export const motionEasings = {
  linear: "일정하게",
  easeIn: "천천히 시작",
  easeOut: "부드럽게 멈춤",
  easeInOut: "부드러운 시작·끝",
} as const;
export type MotionPreset = keyof typeof motionPresets;
export type MotionEasing = keyof typeof motionEasings;
export type MotionPose = {
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
  visible: boolean;
};
export type MotionFrame = Record<string, MotionPose>;
export type MotionTrack = {
  id: string;
  nodeId: string;
  kind: "enter" | "change" | "exit";
  preset: MotionPreset;
  easing: MotionEasing;
  curve?: MotionCurve;
  keyframes?: MotionKeyframes;
  delayMs: number;
  durationMs: number;
  /** Target offsets relative to the static design, not a captured copy of its coordinates. */
  to: Omit<MotionPose, "visible">;
};
export type MotionStep = { id: string; name: string; tracks: MotionTrack[] };
export type MotionOut = {
  preset: MotionPreset;
  easing: MotionEasing;
  durationMs: number;
};
export type GraphicMotion = { steps: MotionStep[]; out: MotionOut };
export const restPose: MotionPose = {
  x: 0,
  y: 0,
  scale: 1,
  rotation: 0,
  opacity: 1,
  visible: true,
};
export const defaultMotionOut: MotionOut = {
  preset: "fade",
  easing: "easeIn",
  durationMs: 400,
};
export const emptyMotion = (): GraphicMotion => ({
  steps: [],
  out: { ...defaultMotionOut },
});
export const motionDuration = (step?: MotionStep) =>
  Math.max(
    0,
    ...(step?.tracks ?? []).map((track) => track.delayMs + track.durationMs),
  );
/** First entrance owns visibility; untargeted elements appear with the first TAKE. */
export function initialMotionFrame(doc: MotionDocument): MotionFrame {
  const first = new Map<string, MotionTrack>();
  for (const step of doc.motion?.steps ?? [])
    for (const track of step.tracks)
      if (!first.has(track.nodeId)) first.set(track.nodeId, track);
  return Object.fromEntries(
    doc.elements.map((node) => [
      node.id,
      {
        ...restPose,
        visible: !node.hidden && first.get(node.id)?.kind !== "enter",
      },
    ]),
  );
}
function finalPose(before: MotionPose, track: MotionTrack): MotionPose {
  const pose =
    track.kind === "change"
      ? { ...before, ...track.to }
      : { ...before, visible: track.kind === "enter" };
  for (const property of motionProperties) {
    const end = track.keyframes?.[property]?.at(-1);
    if (end?.at === 1) pose[property] = end.value;
  }
  return pose;
}
function invisiblePose(pose: MotionPose, preset: MotionPreset): MotionPose {
  return {
    ...pose,
    visible: true,
    opacity: 0,
    x: pose.x + (preset === "left" ? -120 : preset === "right" ? 120 : 0),
    y: pose.y + (preset === "up" ? -120 : preset === "down" ? 120 : 0),
    scale: pose.scale * (preset === "zoom" ? 0.8 : 1),
  };
}
function ease(t: number, easing: MotionEasing) {
  return easing === "easeIn"
    ? t * t
    : easing === "easeOut"
      ? 1 - (1 - t) ** 2
      : easing === "easeInOut"
        ? t < 0.5
          ? 2 * t * t
          : 1 - (-2 * t + 2) ** 2 / 2
        : t;
}
function mix(a: MotionPose, b: MotionPose, t: number): MotionPose {
  return {
    visible: a.visible || b.visible,
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    rotation: a.rotation + (b.rotation - a.rotation) * t,
    scale: a.scale + (b.scale - a.scale) * t,
    opacity: a.opacity + (b.opacity - a.opacity) * t,
  };
}
export function motionTrackEndpoints(before: MotionPose, track: MotionTrack) {
  const after = finalPose(before, track);
  return {
    from:
      track.kind === "enter" && !before.visible
        ? invisiblePose(after, track.preset)
        : before,
    to: track.kind === "exit" ? invisiblePose(before, track.preset) : after,
  };
}
export function sampleMotionTrack(
  before: MotionPose,
  track: MotionTrack,
  time: number,
): MotionPose {
  if (time < track.delayMs) return before;
  const after = finalPose(before, track);
  if (time >= track.delayMs + track.durationMs) return after;
  const progress = (time - track.delayMs) / track.durationMs;
  const { from, to } = motionTrackEndpoints(before, track);
  const timing = (t: number, curve = track.curve) =>
    curve ? sampleMotionCurve(t, curve) : ease(t, track.easing);
  const pose =
    track.kind === "enter" && before.visible
      ? { ...after }
      : track.kind === "exit" && !before.visible
        ? { ...after }
        : mix(from, to, timing(progress));
  for (const property of motionProperties) {
    const keys = track.keyframes?.[property];
    if (!keys?.length) continue;
    const start = { at: 0, value: from[property], curve: track.curve };
    const end = { at: 1, value: to[property], curve: undefined };
    const points = [
      ...(keys[0]?.at === 0 ? [] : [start]),
      ...keys,
      ...(keys.at(-1)?.at === 1 ? [] : [end]),
    ];
    const right = points.findIndex((key) => key.at > progress);
    const a = points[Math.max(0, right - 1)] ?? start;
    const b = points[right] ?? end;
    pose[property] =
      a.value +
      (b.value - a.value) * timing((progress - a.at) / (b.at - a.at), a.curve);
  }
  if (track.kind === "change") pose.visible = before.visible;
  return pose;
}

/** Pure evaluation makes seeking/restart independent of RAF timing or previous previews. */
export function sampleMotionStep(
  doc: MotionDocument,
  stepId: string,
  time: number,
): MotionFrame {
  const frame = initialMotionFrame(doc);
  const steps = doc.motion?.steps ?? [];
  const index = steps.findIndex((step) => step.id === stepId);
  if (index < 0) return frame;
  for (const [i, step] of steps.entries()) {
    if (i > index) break;
    for (const track of step.tracks) {
      const before = frame[track.nodeId];
      if (before)
        frame[track.nodeId] =
          i < index
            ? finalPose(before, track)
            : sampleMotionTrack(before, track, Math.max(0, time));
    }
  }
  for (const node of doc.elements) {
    const pose = frame[node.id];
    if (node.hidden && pose) frame[node.id] = { ...pose, visible: false };
  }
  return frame;
}
export function sampleMotionOut(
  frame: MotionFrame,
  out: MotionOut,
  time: number,
): MotionFrame {
  if (time >= out.durationMs) return cutMotionFrame(frame);
  const t = ease(Math.max(0, time) / out.durationMs, out.easing);
  return Object.fromEntries(
    Object.entries(frame).map(([id, pose]) => [
      id,
      pose.visible ? mix(pose, invisiblePose(pose, out.preset), t) : pose,
    ]),
  );
}
export const cutMotionFrame = (frame: MotionFrame): MotionFrame =>
  Object.fromEntries(
    Object.entries(frame).map(([id, pose]) => [
      id,
      { ...pose, visible: false },
    ]),
  );
