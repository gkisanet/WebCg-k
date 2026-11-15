import { z } from "zod";
import { MAX_SCENE_NODES } from "./scene";
import { sceneMotionFrameSchema } from "./scene-motion";
import { staticGraphicMotionSchema } from "./static-editor";
import {
  cutMotionFrame,
  defaultMotionOut,
  initialMotionFrame,
  type MotionDocument,
  type MotionFrame,
  type MotionPose,
  motionDuration,
  restPose,
  sampleMotionOut,
  sampleMotionStep,
} from "./static-motion";
import { canonicalJson, id } from "./values";

const time = z.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
export const motionPlaybackSnapshotSchema = z.strictObject({
  version: z.literal(1),
  sourceKey: z.string().min(1),
  documentKey: z.string().min(1).max(2000000),
  mode: z.enum(["design", "step", "out", "cut"]),
  stepId: z.string(),
  timeMs: time,
  playing: z.boolean(),
  from: sceneMotionFrameSchema,
});
export type MotionPlaybackSnapshot = z.infer<
  typeof motionPlaybackSnapshotSchema
>;
export interface MotionPlaybackSample {
  snapshot: MotionPlaybackSnapshot;
  durationMs: number;
  frame: MotionFrame | undefined;
  background: MotionPose;
}

/** Local clock state only. Server command IDs/lease/sequence remain the host's
 * responsibility. Restoring does not replay TAKE/NEXT or infer downtime. */
export class MotionPlayback {
  private document: MotionDocument;
  private state: MotionPlaybackSnapshot;
  private anchor = 0;
  private offset = 0;
  private lastNow = 0;
  constructor(sourceKey: string, document: MotionDocument) {
    if (!sourceKey) throw Error("motion_source_key_required");
    this.document = {
      elements: z
        .array(z.strictObject({ id, hidden: z.boolean() }))
        .max(MAX_SCENE_NODES)
        .parse(document.elements.map(({ id, hidden }) => ({ id, hidden }))),
      motion: document.motion
        ? staticGraphicMotionSchema.parse(document.motion)
        : undefined,
    };
    const nodes = new Set(this.document.elements.map((n) => n.id));
    if (nodes.size !== this.document.elements.length)
      throw Error("motion_node_id_duplicate");
    const steps = new Set<string>(),
      tracks = new Set<string>();
    for (const step of this.document.motion?.steps ?? []) {
      if (steps.has(step.id)) throw Error("motion_step_id_duplicate");
      steps.add(step.id);
      const targets = new Set<string>();
      for (const track of step.tracks) {
        if (
          tracks.has(track.id) ||
          targets.has(track.nodeId) ||
          !nodes.has(track.nodeId)
        )
          throw Error("motion_track_target_invalid");
        tracks.add(track.id);
        targets.add(track.nodeId);
      }
    }
    this.state = {
      version: 1,
      sourceKey,
      documentKey: canonicalJson(this.document),
      mode: "design",
      stepId: "",
      timeMs: 0,
      playing: false,
      from: {},
    };
  }
  private now(value: number) {
    time.parse(value);
    // A monotonic clock regression must never rewind visible output.
    this.lastNow = Math.max(this.lastNow, value);
    return this.lastNow;
  }
  private duration(state = this.state) {
    return state.mode === "out"
      ? (this.document.motion?.out ?? defaultMotionOut).durationMs
      : state.mode === "step"
        ? motionDuration(
            this.document.motion?.steps.find((s) => s.id === state.stepId),
          )
        : 0;
  }
  sample(now: number): MotionPlaybackSample {
    const at = this.now(now);
    const durationMs = this.duration();
    if (this.state.playing) {
      this.state = {
        ...this.state,
        timeMs: Math.min(durationMs, this.offset + at - this.anchor),
      };
      if (this.state.timeMs >= durationMs) this.state.playing = false;
    }
    const out = this.document.motion?.out ?? defaultMotionOut;
    const frame =
      this.state.mode === "design"
        ? undefined
        : this.state.mode === "cut"
          ? cutMotionFrame(initialMotionFrame(this.document))
          : this.state.mode === "out"
            ? sampleMotionOut(this.state.from, out, this.state.timeMs)
            : sampleMotionStep(
                this.document,
                this.state.stepId,
                this.state.timeMs,
              );
    const background =
      this.state.mode === "cut"
        ? { ...restPose, visible: false }
        : this.state.mode === "out"
          ? (sampleMotionOut({ background: restPose }, out, this.state.timeMs)
              .background ?? restPose)
          : { ...restPose };
    return {
      snapshot: {
        ...this.state,
        from: Object.fromEntries(
          Object.entries(this.state.from).map(([id, pose]) => [
            id,
            { ...pose },
          ]),
        ),
      },
      durationMs,
      frame,
      background,
    };
  }
  private replace(patch: Partial<MotionPlaybackSnapshot>, now: number) {
    const at = this.now(now);
    this.state = { ...this.state, from: {}, ...patch };
    this.offset = this.state.timeMs;
    this.anchor = at;
    return this.sample(at);
  }
  design(now: number) {
    return this.replace(
      { mode: "design", stepId: "", timeMs: 0, playing: false },
      now,
    );
  }
  playStep(stepId: string, now: number) {
    const step = this.document.motion?.steps.find((s) => s.id === stepId);
    if (!step) throw Error("motion_step_missing");
    return this.replace(
      { mode: "step", stepId, timeMs: 0, playing: motionDuration(step) > 0 },
      now,
    );
  }
  seek(stepId: string, timeMs: number, now: number) {
    time.parse(timeMs);
    const step = this.document.motion?.steps.find((s) => s.id === stepId);
    if (!step) throw Error("motion_step_missing");
    return this.replace(
      {
        mode: "step",
        stepId,
        timeMs: Math.min(timeMs, motionDuration(step)),
        playing: false,
      },
      now,
    );
  }
  pause(now: number) {
    this.sample(now);
    return this.replace({ playing: false, from: this.state.from }, now);
  }
  resume(now: number) {
    this.sample(now);
    return this.replace(
      {
        playing:
          (this.state.mode === "step" || this.state.mode === "out") &&
          this.state.timeMs < this.duration(),
        from: this.state.from,
      },
      now,
    );
  }
  next(now: number) {
    const sample = this.sample(now);
    if (
      sample.snapshot.playing ||
      (this.state.mode === "step" && this.state.timeMs < sample.durationMs) ||
      this.state.mode === "out" ||
      this.state.mode === "cut"
    )
      return sample;
    const steps = this.document.motion?.steps ?? [];
    const index =
      this.state.mode === "step"
        ? steps.findIndex((s) => s.id === this.state.stepId)
        : -1;
    const next = steps[index + 1];
    return next
      ? this.playStep(next.id, now)
      : steps.length
        ? this.out(now)
        : sample;
  }
  out(now: number) {
    const sample = this.sample(now);
    if (this.state.mode === "out" || this.state.mode === "cut") return sample;
    const last = this.document.motion?.steps.at(-1);
    const from =
      sample.frame ??
      (last
        ? sampleMotionStep(this.document, last.id, motionDuration(last))
        : initialMotionFrame(this.document));
    const durationMs = (this.document.motion?.out ?? defaultMotionOut)
      .durationMs;
    return this.replace(
      { mode: "out", timeMs: 0, playing: durationMs > 0, from },
      now,
    );
  }
  cut(now: number) {
    return this.replace(
      { mode: "cut", stepId: "", timeMs: 0, playing: false },
      now,
    );
  }
  restore(value: unknown, now: number, elapsedMs = 0) {
    const state = motionPlaybackSnapshotSchema.parse(value);
    time.parse(elapsedMs);
    time.parse(now);
    if (
      state.sourceKey !== this.state.sourceKey ||
      state.documentKey !== this.state.documentKey
    )
      throw Error("motion_restore_source_mismatch");
    if (
      state.stepId &&
      !this.document.motion?.steps.some((s) => s.id === state.stepId)
    )
      throw Error("motion_restore_step_missing");
    const duration = this.duration(state);
    if (
      state.mode === "step" &&
      !this.document.motion?.steps.some((s) => s.id === state.stepId)
    )
      throw Error("motion_restore_step_missing");
    if (state.timeMs > duration || (state.playing && state.timeMs >= duration))
      throw Error("motion_restore_time_invalid");
    if (state.mode === "out") {
      const ids = this.document.elements.map((n) => n.id);
      if (
        Object.keys(state.from).length !== ids.length ||
        ids.some((id) => !Object.hasOwn(state.from, id))
      )
        throw Error("motion_restore_frame_mismatch");
      for (const node of this.document.elements)
        if (node.hidden && state.from[node.id]?.visible)
          throw Error("motion_restore_hidden_target");
    } else if (Object.keys(state.from).length)
      throw Error("motion_restore_frame_unexpected");
    if (
      (state.mode === "design" || state.mode === "cut") &&
      (state.playing || state.stepId)
    )
      throw Error("motion_restore_mode_invalid");
    const timeMs = state.playing
      ? Math.min(duration, state.timeMs + elapsedMs)
      : state.timeMs;
    return this.replace(
      { ...state, timeMs, playing: state.playing && timeMs < duration },
      now,
    );
  }
}
