import { z } from "zod";
import {
  type PlayoutProject,
  playoutBlockSchema,
  playoutProjectSchema,
  playoutSequenceSchema,
  validatePlayoutSequence,
} from "./playout";

// Read-only compatibility for the earlier preparation format. No frame-to-time or
// frame-to-GU scale is inferred. A separate explicit command commits the proposal.
const frame = z.number().int().min(0).max(100_000_000);
const legacyBlock = z
  .strictObject(playoutBlockSchema.shape)
  .omit({ startGu: true, widthGu: true, steps: true, stepBoundariesGu: true })
  .extend({ startFrame: frame, durationFrames: frame.min(1) });
const legacySequence = z.strictObject(playoutSequenceSchema.shape).extend({
  layout: z.strictObject({
    fps: z.enum(["25", "30", "30000/1001", "50", "60", "60000/1001"]),
    gapFrames: frame.min(1).max(600),
    paddingFrames: frame.min(1).max(600),
    blockFrames: frame.min(1).max(36_000),
  }),
  blocks: z.array(legacyBlock).max(500),
});
export const legacyPlayoutProjectSchema = z
  .strictObject(playoutProjectSchema.shape)
  .extend({
    schemaVersion: z.literal(1),
    sequences: z.array(legacySequence).min(1).max(16),
  });
export type LegacyPlayoutProject = z.infer<typeof legacyPlayoutProjectSchema>;
export const storedPlayoutProjectSchema = z.discriminatedUnion(
  "schemaVersion",
  [legacyPlayoutProjectSchema, playoutProjectSchema],
);

/** Preserve endpoint order, equality, containment, track and instance identities.
 * Each positive interval gets at least 1 GU, and every block at least 2 GU.
 * Thus a collapsed gap stays closed, and an existing gap stays positive.
 */
export function proposePlayoutGuConversion(
  value: LegacyPlayoutProject,
): PlayoutProject {
  const legacy = legacyPlayoutProjectSchema.parse(value);
  const sequences = legacy.sequences.map((sequence) => {
    const endpoints = [
      ...new Set([
        0,
        ...sequence.blocks.flatMap((b) => [
          b.startFrame,
          b.startFrame + b.durationFrames,
        ]),
      ]),
    ].sort((a, b) => a - b);
    const positions = new Map<number, number>();
    let previous = -1;
    for (const endpoint of endpoints) {
      let at = previous + 1;
      for (const block of sequence.blocks.filter(
        (b) => b.startFrame + b.durationFrames === endpoint,
      )) {
        const start = positions.get(block.startFrame);
        if (start === undefined) throw new Error("timeline_invalid");
        at = Math.max(at, start + 2);
      }
      positions.set(endpoint, at);
      previous = at;
    }
    const converted = playoutSequenceSchema.parse({
      ...sequence,
      layout: { unit: "gu", gapGu: 1, paddingGu: 1, blockGu: 2 },
      blocks: sequence.blocks.map(
        ({ startFrame, durationFrames, ...block }) => ({
          ...block,
          startGu: positions.get(startFrame),
          widthGu:
            (positions.get(startFrame + durationFrames) ?? 0) -
            (positions.get(startFrame) ?? 0),
          steps: [],
        }),
      ),
    });
    validatePlayoutSequence(converted);
    return converted;
  });
  return playoutProjectSchema.parse({ ...legacy, schemaVersion: 2, sequences });
}
