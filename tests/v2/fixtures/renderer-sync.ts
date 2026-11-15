import { createHash } from "node:crypto";
import {
  createPlayoutLease,
  isHtmlPlayoutInput,
  playoutOutputSnapshotKey,
  playoutRendererSyncSchema,
  playoutRenderInputKey,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "./html-transitions";
export function rendererSyncFixture(cssBytes = 0) {
  const f = htmlTransitionFixture();
  for (const layer of f.snapshot.layers) {
    if (isHtmlPlayoutInput(layer.input)) {
      layer.input.document.css += `/*${"x".repeat(cssBytes)}*/`;
      layer.inputKey = playoutRenderInputKey(layer.input);
    }
  }
  const hash = (snapshot: typeof f.blank) =>
    createHash("sha256")
      .update(playoutOutputSnapshotKey(snapshot))
      .digest("hex");
  const desired = { hash: hash(f.snapshot), snapshot: f.snapshot };
  const observed = {
    hash: hash(f.blank),
    snapshot: f.blank,
    sequence: 0,
    bootId: "boot",
    confirmedAtMs: 1,
  };
  const sync = playoutRendererSyncSchema.parse({
    serverNowMs: 10,
    stage: null,
    session: {
      identity: {
        workspaceId: f.project.workspaceId,
        projectId: f.project.id,
        runId: "run",
        sessionId: "session",
        outputId: "output",
        kind: "rehearsal",
        profile: "hd",
        bindingRevision: 1,
      },
      revision: 1,
      sequence: 1,
      progress: 0,
      lease: createPlayoutLease(),
      armedSequence: { id: "sequence", revision: 1, projectRevision: 1 },
      desired,
      observed,
      pendingCommandId: "command",
      reconciliationRequired: false,
      renderer: {
        bootId: "boot",
        generation: 1,
        lastSeenAtMs: 1,
        restored: true,
      },
      createdAtMs: 1,
    },
    directive: {
      kind: "command",
      permit: { serverNowMs: 10, validUntilMs: 100 },
      command: {
        id: "command",
        sequence: 1,
        actorId: "actor",
        controllerId: "controller",
        epoch: 1,
        authorityRevision: 0,
        action: {
          kind: "position",
          preparationId: "prepared",
          digest: "a".repeat(64),
        },
        status: "preparing",
        acceptedAtMs: 1,
        expiresAtMs: 100,
        snapshotHash: desired.hash,
        snapshot: desired.snapshot,
        rendererBootId: "boot",
        rendererGeneration: 1,
        readyAtMs: 2,
        applyUntilMs: 100,
        appliedAtMs: null,
        failedAtMs: null,
        reason: null,
      },
    },
  });
  return { sync, known: [desired, observed] };
}
