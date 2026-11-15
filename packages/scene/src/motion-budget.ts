import {
  defaultMotionOut,
  initialMotionFrame,
  type MotionPose,
  motionTrackEndpoints,
  type NativeMotionProgram,
  restPose,
  type SceneDocument,
  sampleMotionTrack,
} from "@webcg/contracts";
import { type MotionEnvelope, planCompositing } from "./compositing";
import type { Size } from "./coordinates";
import type { Matrix } from "./geometry";

/** Interval bounds cover every key, inherited pose, continuous rotation and
 * OUT from any position. They may overestimate simultaneous peaks; they never
 * depend on a finite selection of sampled frames or the display's preview size. */
export function planMotionCompositing(
  scene: SceneDocument,
  program: NativeMotionProgram,
  frame: Size,
  view: Matrix,
) {
  const frames = new Map(Object.entries(initialMotionFrame(program)));
  const poses = new Map<string, MotionEnvelope>();
  const include = (id: string, pose: MotionPose) => {
    const old = poses.get(id);
    poses.set(id, {
      minX: Math.min(old?.minX ?? 0, pose.x),
      maxX: Math.max(old?.maxX ?? 0, pose.x),
      minY: Math.min(old?.minY ?? 0, pose.y),
      maxY: Math.max(old?.maxY ?? 0, pose.y),
      maxScale: Math.max(old?.maxScale ?? 1, pose.scale),
      minRotation: Math.min(old?.minRotation ?? 0, pose.rotation),
      maxRotation: Math.max(old?.maxRotation ?? 0, pose.rotation),
    });
  };
  for (const node of program.elements) include(node.id, restPose);
  for (const step of program.motion.steps)
    for (const track of step.tracks) {
      const before = frames.get(track.nodeId);
      if (!before) throw Error("motion_track_target_invalid");
      const { from, to } = motionTrackEndpoints(before, track);
      for (const pose of [before, from, to]) include(track.nodeId, pose);
      for (const property of ["x", "y", "scale", "rotation"] as const)
        for (const key of track.keyframes?.[property] ?? [])
          include(track.nodeId, { ...from, [property]: key.value });
      frames.set(
        track.nodeId,
        sampleMotionTrack(before, track, track.delayMs + track.durationMs),
      );
    }
  const out = program.motion.out ?? defaultMotionOut;
  const dx = out.preset === "left" ? -120 : out.preset === "right" ? 120 : 0;
  const dy = out.preset === "up" ? -120 : out.preset === "down" ? 120 : 0;
  if (out.durationMs > 0)
    for (const range of poses.values()) {
      range.minX += Math.min(0, dx);
      range.maxX += Math.max(0, dx);
      range.minY += Math.min(0, dy);
      range.maxY += Math.max(0, dy);
    }
  const background = {
    minX: Math.min(0, dx),
    maxX: Math.max(0, dx),
    minY: Math.min(0, dy),
    maxY: Math.max(0, dy),
    maxScale: 1,
    minRotation: 0,
    maxRotation: 0,
  };
  return planCompositing(scene, frame, view, undefined, { poses, background });
}
