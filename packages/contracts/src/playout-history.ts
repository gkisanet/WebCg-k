import { z } from "zod";
import { playoutSessionIdentitySchema } from "./playout-control";
import { playoutExecutionCommandSchema } from "./playout-execution";

const counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const queryCounter = z
  .union([
    z.number(),
    z
      .string()
      .regex(/^(0|[1-9][0-9]*)$/)
      .transform(Number),
  ])
  .pipe(counter);

export const playoutExecutionHistoryQuerySchema = z.strictObject({
  limit: queryCounter.pipe(z.number().min(1).max(25)).default(25),
  beforeSequence: queryCounter.pipe(z.number().min(1)).optional(),
  throughSequence: queryCounter.optional(),
});
export type PlayoutExecutionHistoryQuery = z.infer<
  typeof playoutExecutionHistoryQuerySchema
>;

/** An exact session's command ledger, newest first. Commands retain their
 * intended snapshots; only an applied receipt proves that command was displayed.
 * High-water pagination bounds membership, not statuses across HTTP requests.
 * A confirmed sequence never implies that every earlier command/block aired. */
export const playoutExecutionHistoryPageSchema = z
  .strictObject({
    identity: playoutSessionIdentitySchema,
    sessionRevision: counter.min(1),
    latestCommandSequence: counter,
    lastConfirmedCommandSequence: counter,
    serverNowMs: counter,
    throughSequence: counter,
    commands: z.array(playoutExecutionCommandSchema).max(25),
    nextBeforeSequence: counter.min(1).nullable(),
  })
  .superRefine((page, context) => {
    const fail = (path: (string | number)[], message: string) =>
      context.addIssue({ code: "custom", path, message });
    if (page.throughSequence > page.latestCommandSequence)
      fail(["throughSequence"], "History boundary exceeds the session ledger.");
    if (page.lastConfirmedCommandSequence > page.latestCommandSequence)
      fail(
        ["lastConfirmedCommandSequence"],
        "Confirmed progress exceeds the ledger.",
      );
    const ids = new Set<string>();
    let previous = Number.POSITIVE_INFINITY;
    for (const [index, command] of page.commands.entries()) {
      const snapshot = command.snapshot;
      if (
        snapshot.workspaceId !== page.identity.workspaceId ||
        snapshot.projectId !== page.identity.projectId ||
        snapshot.profile !== page.identity.profile
      )
        fail(
          ["commands", index, "snapshot"],
          "Command belongs to another output scope.",
        );
      if (
        ids.has(command.id) ||
        command.sequence >= previous ||
        command.sequence > page.throughSequence
      )
        fail(
          ["commands", index, "sequence"],
          "Commands must be unique and descending within the boundary.",
        );
      if (
        command.status === "applied" &&
        (command.appliedAtMs === null ||
          command.sequence > page.lastConfirmedCommandSequence)
      )
        fail(
          ["commands", index, "status"],
          "Applied history must agree with confirmed progress.",
        );
      ids.add(command.id);
      previous = command.sequence;
    }
    if (
      page.nextBeforeSequence !== null &&
      (page.commands.length === 0 ||
        page.nextBeforeSequence !== page.commands.at(-1)?.sequence)
    )
      fail(
        ["nextBeforeSequence"],
        "Next page must continue before the last command.",
      );
  });
export type PlayoutExecutionHistoryPage = z.infer<
  typeof playoutExecutionHistoryPageSchema
>;
