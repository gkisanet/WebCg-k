import {
  type MotionDocument,
  MotionPlayback,
  type MotionPlaybackSnapshot,
} from "@webcg/contracts";
import {
  type FrameState,
  type MotionClock,
  SceneMotionPlayer,
  type SceneRuntime,
} from "@webcg/scene";
import { expect, it } from "vitest";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw Error("fixture missing");
  return value;
}

function source(): MotionDocument {
  const to = { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 };
  return {
    elements: [
      { id: "name", hidden: false },
      { id: "photo", hidden: true },
    ],
    motion: {
      steps: [
        {
          id: "intro",
          name: "소개",
          tracks: [
            {
              id: "enter",
              nodeId: "name",
              kind: "enter",
              preset: "fade",
              easing: "linear",
              delayMs: 100,
              durationMs: 800,
              to,
            },
          ],
        },
        {
          id: "detail",
          name: "상세",
          tracks: [
            {
              id: "move",
              nodeId: "name",
              kind: "change",
              preset: "fade",
              easing: "linear",
              delayMs: 0,
              durationMs: 400,
              to: { ...to, x: 200, opacity: 0.5 },
            },
          ],
        },
      ],
      out: { preset: "left", easing: "linear", durationMs: 400 },
    },
  };
}

function playerFixture(
  onState?: (state: ReturnType<SceneMotionPlayer["getState"]>) => void,
) {
  let now = 1000,
    id = 0;
  const pending = new Map<number, () => void>(),
    all = new Map<number, () => void>();
  const clock: MotionClock = {
    now: () => now,
    request: (callback) => {
      pending.set(++id, callback);
      all.set(id, callback);
      return id;
    },
    cancel: (id) => {
      pending.delete(id);
    },
  };
  let fail = false;
  const painted: unknown[] = [];
  const runtime = {
    getState: () => ({ status: "ready", key: "base" }),
    renderMotionFrame: (
      frame: unknown,
      key: string,
      _instance: string | null,
      background: unknown,
    ): FrameState => {
      painted.push({ frame, key, background });
      return fail
        ? { status: "error", key: null, error: "lost", diagnostics: [] }
        : ({ status: "ready", key: "sample" } as FrameState);
    },
  } as unknown as SceneRuntime;
  const options = {
    sourceKey: "r1",
    baseKey: "base",
    document: source(),
    clock,
    onState,
  };
  const player = new SceneMotionPlayer(runtime, options);
  return {
    player,
    pending,
    all,
    painted,
    options,
    setFail: () => {
      fail = true;
    },
    advance: (value: number) => {
      now = value;
      const [id, callback] = required(pending.entries().next().value);
      pending.delete(id);
      callback();
    },
  };
}

it("late cancelled RAF callbacks cannot repaint after CUT/dispose; failed paint stops further clock ticks", () => {
  const f = playerFixture();
  f.options.baseKey = "caller-mutated";
  f.player.playStep("intro");
  const late = required(f.all.get(1));
  f.advance(1500);
  f.player.cut();
  const count = f.painted.length;
  late();
  expect(f.painted).toHaveLength(count);
  expect(f.pending.size).toBe(0);
  expect(f.player.getState().sample.background.visible).toBe(false);
  expect(
    f.painted.every((value) => (value as { key: string }).key === "base"),
  ).toBe(true);
  f.player.playStep("intro");
  f.setFail();
  f.advance(1700);
  expect(f.player.getState().frame.status).toBe("error");
  expect(f.player.getState().sample.snapshot.playing).toBe(false);
  expect(f.pending.size).toBe(0);
  f.player.dispose();
  late();
  expect(() => f.player.next()).toThrow(/disposed/);
});

it("a synchronous observer CUT during paint cancels the current callback and schedules no replacement", () => {
  const f = playerFixture((state) => {
    if (
      state.sample.snapshot.mode === "step" &&
      state.sample.snapshot.timeMs > 0
    )
      f.player.cut();
  });
  f.player.playStep("intro");
  f.advance(1500);
  expect(f.player.getState().sample.snapshot.mode).toBe("cut");
  expect(f.pending.size).toBe(0);
});

it("holds each finished step, rejects NEXT while moving and keeps prior steps deterministically", () => {
  const doc = source(),
    before = structuredClone(doc),
    player = new MotionPlayback("fixed-r1", doc);
  player.next(1000);
  expect(player.sample(1050).frame?.name?.visible).toBe(false);
  expect(player.next(1200).snapshot.stepId).toBe("intro");
  expect(player.sample(1500).frame?.name?.opacity).toBeCloseTo(0.5);
  expect(player.sample(2000).snapshot.playing).toBe(false);
  expect(player.sample(200000).snapshot.stepId).toBe("intro");
  player.next(200000);
  const detail = player.sample(200200);
  expect(detail.frame?.name).toMatchObject({
    x: 100,
    opacity: 0.75,
    visible: true,
  });
  expect(detail.frame?.photo?.visible).toBe(false);
  expect(doc).toEqual(before);
});

it("pauses at the command instant, ignores clock regression and resumes without counting paused time", () => {
  const player = new MotionPlayback("fixed-r1", source());
  player.playStep("intro", 1000);
  expect(player.pause(1500).snapshot.timeMs).toBe(500);
  expect(player.next(1500).snapshot.stepId).toBe("intro");
  expect(player.sample(1300).snapshot.timeMs).toBe(500);
  expect(player.sample(8000).snapshot.timeMs).toBe(500);
  player.resume(8000);
  expect(player.sample(8200).snapshot.timeMs).toBe(700);
  expect(player.sample(10000).snapshot.timeMs).toBe(900);
  expect(player.resume(11000).snapshot.playing).toBe(false);
});

it("OUT captures the exact current pose, includes background and repeat OUT/CUT never restarts", () => {
  const player = new MotionPlayback("fixed-r1", source());
  player.playStep("intro", 1000);
  const out = player.out(1500);
  expect(out.snapshot.from.name?.opacity).toBeCloseTo(0.5);
  const half = player.out(1700);
  expect(half.snapshot.timeMs).toBe(200);
  expect(half.frame?.name).toMatchObject({ x: -60, opacity: 0.25 });
  expect(half.background).toMatchObject({ x: -60, opacity: 0.5 });
  player.pause(1700);
  player.resume(3000);
  const complete = player.sample(3200);
  expect(complete.frame?.name?.visible).toBe(false);
  expect(complete.background.visible).toBe(false);
  expect(player.next(3400).snapshot.mode).toBe("out");
  player.playStep("intro", 4000);
  expect(player.cut(4300).snapshot.playing).toBe(false);
  expect(player.sample(9000).background.visible).toBe(false);
  expect(player.next(10000).snapshot.mode).toBe("cut");
  expect(player.design(11000).frame).toBeUndefined();
});

it("restores an exact fixed source snapshot using a new local clock, with explicit elapsed time only", () => {
  const original = new MotionPlayback("fixed-r1", source());
  original.playStep("intro", 100000);
  const saved = original.sample(100500).snapshot;
  const changed = source();
  required(required(required(changed.motion).steps[0]).tracks[0]).durationMs =
    900;
  expect(() =>
    new MotionPlayback("fixed-r1", changed).restore(saved, 10),
  ).toThrow(/source_mismatch/);
  const restored = new MotionPlayback("fixed-r1", source());
  expect(restored.restore(saved, 10).frame).toEqual(
    original.sample(100500).frame,
  );
  expect(restored.sample(210).snapshot.timeMs).toBe(700);
  const advanced = new MotionPlayback("fixed-r1", source());
  expect(advanced.restore(saved, 10, 99999).snapshot).toMatchObject({
    timeMs: 900,
    playing: false,
    stepId: "intro",
  });
  original.out(100500);
  original.pause(100700);
  const pausedOut = original.sample(100700);
  expect(restored.restore(pausedOut.snapshot, 300, 99999).frame).toEqual(
    pausedOut.frame,
  );
  expect(restored.sample(600).background).toEqual(pausedOut.background);
  // Mutating a serialized result does not affect either local player.
  required(pausedOut.snapshot.from.name).x = 7680;
  expect(restored.sample(600).snapshot.from.name?.x).toBe(0);
});

it("rejects stale sources, invalid steps/times/frames and hidden-target resurrection without replacing output state", () => {
  const player = new MotionPlayback("fixed-r1", source());
  player.playStep("intro", 1000);
  player.out(1500);
  const valid = player.pause(1700).snapshot;
  const patches: Partial<MotionPlaybackSnapshot>[] = [
    { sourceKey: "r2" },
    { timeMs: 401 },
    { timeMs: Number.NaN },
    { from: {} },
    { from: { ...valid.from, foreign: required(valid.from.name) } },
    {
      from: {
        ...valid.from,
        photo: { ...required(valid.from.photo), visible: true },
      },
    },
    { mode: "step", stepId: "missing", from: {} },
    { mode: "cut", timeMs: 0, stepId: "", playing: true, from: {} },
    { mode: "design", timeMs: 0, stepId: "", playing: false, from: valid.from },
  ];
  for (const patch of patches) {
    expect(() => player.restore({ ...valid, ...patch }, 1700)).toThrow();
    expect(player.sample(1700).snapshot).toEqual(valid);
  }
  expect(() => player.sample(Number.POSITIVE_INFINITY)).toThrow();
  expect(() => player.seek("missing", 0, 1700)).toThrow();
});

it("checks source ownership/target uniqueness, snapshots source bytes and handles empty/zero-time steps and OUT", () => {
  const doc = source();
  required(required(doc.motion).steps[0]).tracks.push({
    ...required(required(required(doc.motion).steps[0]).tracks[0]),
    id: "duplicate",
  });
  expect(() => new MotionPlayback("r1", doc)).toThrow(/target/);
  const clean = source();
  const player = new MotionPlayback("r1", clean);
  required(required(required(clean.motion).steps[0]).tracks[0]).durationMs =
    9999;
  expect(player.playStep("intro", 0).durationMs).toBe(900);
  const zero = source();
  required(zero.motion).steps = [{ id: "empty", name: "유지", tracks: [] }];
  required(zero.motion).out.durationMs = 0;
  const immediate = new MotionPlayback("zero", zero);
  expect(immediate.next(0).snapshot).toMatchObject({
    mode: "step",
    playing: false,
  });
  expect(immediate.next(0).background.visible).toBe(false);
  const staticOnly = new MotionPlayback("static", { elements: [] });
  expect(staticOnly.next(0).snapshot.mode).toBe("design");
  expect(staticOnly.cut(1).background.visible).toBe(false);
});
