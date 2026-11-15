import { createHash } from "node:crypto";
import {
  createPlayoutOutputSnapshot,
  type PlayoutExecutionCommand,
  type PlayoutExecutionHistoryPage,
  playoutExecutionHistoryPageSchema,
  playoutExecutionHistoryQuerySchema,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import { describe, expect, it } from "vitest";

function command(
  sequence: number,
  status: PlayoutExecutionCommand["status"] = "applied",
): PlayoutExecutionCommand {
  const snapshot = createPlayoutOutputSnapshot({
    workspaceId: "space",
    projectId: "project",
    profile: "hd",
  });
  return {
    id: `command-${sequence}`,
    sequence,
    actorId: "actor",
    controllerId: "controller",
    epoch: 1,
    authorityRevision: 1,
    action: { kind: "cut" },
    status,
    acceptedAtMs: sequence * 100,
    expiresAtMs: sequence * 100 + 10000,
    snapshotHash: createHash("sha256")
      .update(playoutOutputSnapshotKey(snapshot))
      .digest("hex"),
    snapshot,
    rendererBootId: "boot",
    rendererGeneration: 1,
    readyAtMs: null,
    applyUntilMs: null,
    appliedAtMs: status === "applied" ? sequence * 100 + 1 : null,
    failedAtMs: null,
    reason: status === "unconfirmed" ? "superseded_by_cut" : null,
  };
}
function page(): PlayoutExecutionHistoryPage {
  return {
    identity: {
      workspaceId: "space",
      projectId: "project",
      sessionId: "session",
      runId: "run",
      outputId: "output",
      profile: "hd",
      kind: "rehearsal",
      bindingRevision: 1,
    },
    sessionRevision: 15,
    latestCommandSequence: 11,
    lastConfirmedCommandSequence: 8,
    serverNowMs: 20000,
    throughSequence: 9,
    commands: [command(8), command(4, "unconfirmed"), command(1)],
    nextBeforeSequence: null,
  };
}
function entry(value: PlayoutExecutionHistoryPage, index: number) {
  const command = value.commands[index];
  if (!command) throw new Error("fixture command missing");
  return command;
}

describe("read-only execution history contract", () => {
  it("normalizes explicit bounded decimal cursors without accepting ambiguous query encodings", () => {
    expect(playoutExecutionHistoryQuerySchema.parse({})).toEqual({ limit: 25 });
    expect(
      playoutExecutionHistoryQuerySchema.parse({
        limit: "2",
        beforeSequence: "8",
        throughSequence: "0",
      }),
    ).toEqual({ limit: 2, beforeSequence: 8, throughSequence: 0 });
    expect(
      playoutExecutionHistoryQuerySchema.parse({
        throughSequence: String(Number.MAX_SAFE_INTEGER),
      }).throughSequence,
    ).toBe(Number.MAX_SAFE_INTEGER);
  });
  it.each([
    "01",
    " 1",
    "1 ",
    "+1",
    "1e2",
    "1.0",
    "-1",
    "9007199254740992",
    "",
    ["1", "2"],
    null,
    true,
  ])("rejects malformed/unsafe history query %j", (value) => {
    expect(
      playoutExecutionHistoryQuerySchema.safeParse({ throughSequence: value })
        .success,
    ).toBe(false);
  });
  it("requires a positive exclusive cursor and limits every page", () => {
    for (const value of [0, 26, Number.MAX_SAFE_INTEGER])
      expect(
        playoutExecutionHistoryQuerySchema.safeParse({ limit: value }).success,
      ).toBe(false);
    expect(
      playoutExecutionHistoryQuerySchema.safeParse({ beforeSequence: 0 })
        .success,
    ).toBe(false);
    expect(
      playoutExecutionHistoryQuerySchema.safeParse({ after: "other-session" })
        .success,
    ).toBe(false);
  });
  it("keeps failed/unconfirmed entries and repeated identical output as separate commands", () => {
    const parsed = playoutExecutionHistoryPageSchema.parse(page());
    expect(
      parsed.commands.map((entry) => [entry.sequence, entry.status]),
    ).toEqual([
      [8, "applied"],
      [4, "unconfirmed"],
      [1, "applied"],
    ]);
    expect(
      new Set(parsed.commands.map((entry) => entry.snapshotHash)).size,
    ).toBe(1);
    expect(parsed.lastConfirmedCommandSequence).toBe(8);
    expect(parsed.latestCommandSequence).toBe(11);
  });
  it("permits empty ledgers and does not infer an applied prefix from confirmed progress", () => {
    const empty = {
      ...page(),
      latestCommandSequence: 0,
      lastConfirmedCommandSequence: 0,
      throughSequence: 0,
      commands: [],
    };
    expect(playoutExecutionHistoryPageSchema.parse(empty).commands).toEqual([]);
    expect(
      playoutExecutionHistoryPageSchema.parse(page()).commands[1]?.status,
    ).toBe("unconfirmed");
  });
  it("allows newer progress on later pages while keeping the original membership boundary", () => {
    const later = {
      ...page(),
      lastConfirmedCommandSequence: 11,
      nextBeforeSequence: 1,
    };
    expect(playoutExecutionHistoryPageSchema.parse(later).throughSequence).toBe(
      9,
    );
  });
  it.each(["workspaceId", "projectId", "profile"] as const)(
    "rejects mixed %s output scopes",
    (key) => {
      const value = page();
      const entry = value.commands[0];
      if (!entry) throw new Error("fixture missing");
      if (key === "profile") entry.snapshot.profile = "uhd";
      else entry.snapshot[key] = "other";
      expect(playoutExecutionHistoryPageSchema.safeParse(value).success).toBe(
        false,
      );
    },
  );
  it("rejects duplicate identities, reordered commands and entries outside the anchored ledger", () => {
    const duplicateId = page();
    entry(duplicateId, 1).id = entry(duplicateId, 0).id;
    const reordered = page();
    reordered.commands.reverse();
    const outside = page();
    outside.throughSequence = 7;
    const duplicateSequence = page();
    entry(duplicateSequence, 1).sequence = 8;
    for (const value of [duplicateId, reordered, outside, duplicateSequence])
      expect(playoutExecutionHistoryPageSchema.safeParse(value).success).toBe(
        false,
      );
  });
  it("rejects impossible confirmation, absent applied receipt and a cursor unrelated to the last row", () => {
    const missingReceipt = page();
    entry(missingReceipt, 0).appliedAtMs = null;
    for (const value of [
      missingReceipt,
      { ...page(), lastConfirmedCommandSequence: 7 },
      { ...page(), lastConfirmedCommandSequence: 12 },
      { ...page(), throughSequence: 12 },
      { ...page(), nextBeforeSequence: 4 },
      { ...page(), commands: [], nextBeforeSequence: 1 },
    ])
      expect(playoutExecutionHistoryPageSchema.safeParse(value).success).toBe(
        false,
      );
  });
  it("does not admit new execution authority or credentials in a history page", () => {
    for (const key of ["rendererToken", "bootstrapToken", "approved", "grant"])
      expect(
        playoutExecutionHistoryPageSchema.safeParse({
          ...page(),
          [key]: "untrusted",
        }).success,
      ).toBe(false);
  });
});
