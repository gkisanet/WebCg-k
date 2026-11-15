import { z } from "zod";

export const motionProperties = [
  "x",
  "y",
  "scale",
  "rotation",
  "opacity",
] as const;
export type MotionProperty = (typeof motionProperties)[number];
const unit = z.number().finite().min(0).max(1);
export const motionCurveSchema = z.strictObject({
  x1: unit,
  y1: unit,
  x2: unit,
  y2: unit,
});
export type MotionCurve = z.infer<typeof motionCurveSchema>;
export const motionPropertyLimits = {
  x: [-7680, 7680],
  y: [-7680, 7680],
  scale: [0.01, 4],
  rotation: [-720, 720],
  opacity: [0, 1],
} as const;
const keys = (property: MotionProperty) =>
  z
    .array(
      z.strictObject({
        id: z.string().min(1).max(160),
        /** Normalized local track time; changing duration preserves relative timing. */
        at: unit,
        value: z
          .number()
          .finite()
          .min(motionPropertyLimits[property][0])
          .max(motionPropertyLimits[property][1]),
        /** Curve of the segment leaving this key; absent inherits the track easing. */
        curve: motionCurveSchema.optional(),
      }),
    )
    .min(1)
    .max(32)
    .superRefine((frames, context) => {
      const ids = new Set<string>();
      frames.forEach((frame, i) => {
        if (
          ids.has(frame.id) ||
          (i > 0 && frame.at <= (frames[i - 1]?.at ?? 0))
        )
          context.addIssue({
            code: "custom",
            path: [i],
            message: "키프레임은 서로 다른 ID와 오름차순 시간을 가져야 합니다.",
          });
        ids.add(frame.id);
      });
    });
export const motionKeyframesSchema = z
  .strictObject({
    x: keys("x").optional(),
    y: keys("y").optional(),
    scale: keys("scale").optional(),
    rotation: keys("rotation").optional(),
    opacity: keys("opacity").optional(),
  })
  .refine(
    (value) =>
      Object.values(value).reduce(
        (sum, frames) => sum + (frames?.length ?? 0),
        0,
      ) <= 64,
    "한 동작의 키프레임은 최대 64개입니다.",
  );
export type MotionKeyframes = z.infer<typeof motionKeyframesSchema>;
export type MotionKeyframe = NonNullable<MotionKeyframes["x"]>[number];

/** Invert time (x), then evaluate progress (y); bounded control points prevent overshoot. */
export function sampleMotionCurve(time: number, curve: MotionCurve): number {
  if (time <= 0) return 0;
  if (time >= 1) return 1;
  const bezier = (u: number, a: number, b: number) =>
    3 * (1 - u) ** 2 * u * a + 3 * (1 - u) * u * u * b + u ** 3;
  let low = 0,
    high = 1;
  for (let i = 0; i < 32; i++) {
    const middle = (low + high) / 2;
    if (bezier(middle, curve.x1, curve.x2) < time) low = middle;
    else high = middle;
  }
  return bezier((low + high) / 2, curve.y1, curve.y2);
}
