import { createHash, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  createPlayoutLease,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  type PlayoutRendererSync,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../fixtures/html-transitions";

// The real production renderer runs against a deterministic control transport.
// Frame identity proves TAKE reuses the prepared HTML realm rather than mounting
// another one; opacity and lifecycle messages prove prewarming does not play it.
for (const mode of ["inline", "expired", "legacy", "cut"] as const) {
  const cut = mode === "cut";
  test(`prewarms off air, discards a withdrawn stage, then ${cut ? "CUT discards the realm" : "TAKE reuses the realm"} (${mode})`, async ({
    page,
  }) => {
    const f = htmlTransitionFixture({
      in: { kind: "fade", durationMs: 600 },
      out: { kind: "fade", durationMs: 600 },
    });
    const hash = (snapshot: typeof f.snapshot) =>
      createHash("sha256")
        .update(playoutOutputSnapshotKey(snapshot))
        .digest("hex");
    const blankHash = hash(f.blank);
    const warmHash = hash(f.snapshot);
    const session: PlayoutExecutionSession = {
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
      sequence: 0,
      progress: 0,
      lease: createPlayoutLease(),
      armedSequence: {
        id: f.project.sequences[0]?.id ?? "sequence",
        revision: 1,
        projectRevision: 1,
      },
      desired: { hash: blankHash, snapshot: f.blank },
      observed: {
        hash: blankHash,
        snapshot: f.blank,
        sequence: 0,
        bootId: null,
        confirmedAtMs: null,
      },
      renderer: null,
      pendingCommandId: null,
      reconciliationRequired: false,
      createdAtMs: Date.now(),
    };
    const stage = {
      preparationId: f.preparation.id,
      digest: f.preparation.digest,
      snapshotHash: warmHash,
      snapshot: f.snapshot,
    };
    let selected: typeof stage | null = null;
    let command: PlayoutExecutionCommand | null = null;
    let wake = () => {};
    let cursor = randomUUID();
    const changed = () => {
      cursor = randomUUID();
      wake();
    };
    let readyCount = 0;
    let stageReadyCount = 0;
    const startStates: string[] = [];
    let appliedCommands = 0;
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.addInitScript(() => {
      const events: string[] = [];
      Reflect.set(window, "fixtureEvents", events);
      window.addEventListener("message", (e) => {
        if (e.data?.fixture === "html-transition")
          events.push(e.data.operation);
      });
    });
    await page.route("**/api/v2/playout-renderer/**", async (route) => {
      const url = new URL(route.request().url());
      const endpoint = url.pathname.split("/").at(-1);
      const body =
        route.request().method() === "POST"
          ? route.request().postDataJSON()
          : null;
      const reply = (json: unknown) => route.fulfill({ json });
      if (endpoint === "redeem") {
        session.renderer = {
          bootId: body.bootId,
          generation: 1,
          lastSeenAtMs: Date.now(),
          restored: false,
          nativeMotion: true,
        };
        return reply({
          rendererToken: "r".repeat(64),
          expiresAtMs: Date.now() + 60000,
          session,
        });
      }
      if (endpoint === "stage-ready") {
        stageReadyCount++;
        return reply({ staged: true });
      }
      if (endpoint === "sync") {
        const directive: PlayoutRendererSync["directive"] = command
          ? { kind: "command", command }
          : session.renderer?.restored
            ? { kind: "idle" }
            : {
                kind: "restore",
                sequence: 0,
                snapshotHash: blankHash,
                snapshot: f.blank,
              };
        if (
          directive.kind === "command" &&
          !cut &&
          mode !== "legacy" &&
          stageReadyCount > 0
        ) {
          directive.command.rendererBootId = session.renderer?.bootId ?? null;
          directive.command.rendererGeneration =
            session.renderer?.generation ?? null;
          directive.command.readyAtMs = Date.now();
          directive.command.applyUntilMs =
            Date.now() + (mode === "expired" ? -1 : 10000);
          directive.permit = {
            serverNowMs: Date.now(),
            validUntilMs: directive.command.applyUntilMs,
          };
        }
        return reply({ session, directive, stage: command ? null : selected });
      }
      if (endpoint === "events") {
        if (url.searchParams.get("after") === cursor)
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 100);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
        return reply({ cursor });
      }
      if (endpoint === "ready" && command) {
        readyCount++;
        command.rendererBootId = body.bootId;
        command.rendererGeneration = body.generation;
        command.readyAtMs = Date.now();
        command.applyUntilMs = Date.now() + 10000;
        return reply({
          command,
          serverNowMs: Date.now(),
          validUntilMs: command.applyUntilMs,
        });
      }
      if (endpoint === "started" && command) {
        startStates.push(
          (await page.locator("#scene").getAttribute("data-output")) ??
            "missing",
        );
        expect(appliedCommands).toBe(0);
        expect(body.commandId).toBe(command.id);
        return reply({ startedAtMs: Date.now() });
      }
      if (endpoint === "applied") {
        if (session.renderer) session.renderer.restored = true;
        if (body.kind === "command" && command) {
          appliedCommands++;
          session.progress = command.sequence;
          session.observed = {
            hash: command.snapshotHash,
            snapshot: command.snapshot,
            sequence: command.sequence,
            bootId: body.bootId,
            confirmedAtMs: Date.now(),
          };
          session.pendingCommandId = null;
          selected = null;
          command = null;
          changed();
        }
        return reply({ session });
      }
      return route.fulfill({
        status: 400,
        json: { error: { code: "unexpected_test_request" } },
      });
    });
    await page.goto(`/?mode=rehearsal#bootstrap=${"b".repeat(64)}`);
    const canvas = page.locator("#scene");
    await expect(canvas).toHaveAttribute("data-output", "committed");
    selected = stage;
    changed();
    await expect(canvas).toHaveAttribute("data-candidate", "ready");
    const layer = page.locator("[data-output-layer]");
    await expect(layer).toHaveCSS("opacity", "0");
    expect(readyCount).toBe(0);
    expect(
      await page.evaluate(() => Reflect.get(window, "fixtureEvents")),
    ).not.toContain("show");
    // Withdrawal destroys the hidden realm while preserving the active frame.
    selected = null;
    changed();
    await expect(layer).toHaveCount(0);
    await expect(canvas).toHaveAttribute("data-digest", blankHash);
    selected = stage;
    changed();
    await expect(canvas).toHaveAttribute("data-candidate", "ready");
    await layer.evaluate((node) => node.setAttribute("data-prewarmed", "yes"));
    await expect.poll(() => stageReadyCount).toBe(2);
    command = {
      id: "take",
      sequence: 1,
      actorId: "actor",
      controllerId: "controller",
      epoch: 1,
      authorityRevision: 1,
      action: cut
        ? { kind: "cut" }
        : {
            kind: "position",
            preparationId: stage.preparationId,
            digest: stage.digest,
          },
      status: "accepted",
      acceptedAtMs: Date.now(),
      expiresAtMs: Date.now() + 20000,
      snapshotHash: cut ? blankHash : warmHash,
      snapshot: cut ? f.blank : f.snapshot,
      rendererBootId: null,
      rendererGeneration: null,
      readyAtMs: null,
      applyUntilMs: null,
      appliedAtMs: null,
      failedAtMs: null,
      reason: null,
    };
    session.sequence = 1;
    session.pendingCommandId = command.id;
    session.desired = {
      hash: command.snapshotHash,
      snapshot: command.snapshot,
    };
    changed();
    await expect(canvas).toHaveAttribute("data-sequence", "1");
    if (cut) {
      await expect(layer).toHaveCount(0);
      await expect(canvas).toHaveAttribute("data-digest", blankHash);
    } else {
      await expect(layer).toHaveAttribute("data-prewarmed", "yes");
      await expect(layer).toHaveCSS("opacity", "1");
    }
    expect(readyCount).toBe(mode === "inline" ? 0 : 1);
    await expect.poll(() => appliedCommands).toBe(1);
    expect(startStates).toHaveLength(1);
    if (!cut) expect(startStates[0]).toBe("applying");
    expect(errors).toEqual([]);
  });
}
