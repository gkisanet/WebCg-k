import { createHash } from "node:crypto";
import { expect, type Page, test } from "@playwright/test";
import {
  createPlayoutLease,
  type PlayoutExecutionCommand,
  type PlayoutExecutionSession,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../fixtures/html-transitions";

async function fixture(page: Page, kind: "live" | "rehearsal" = "rehearsal") {
  const f = htmlTransitionFixture();
  const digest = createHash("sha256")
    .update(playoutOutputSnapshotKey(f.snapshot))
    .digest("hex");
  const session: PlayoutExecutionSession = {
    identity: {
      workspaceId: f.project.workspaceId,
      projectId: f.project.id,
      runId: "run",
      sessionId: "session",
      outputId: "output",
      kind,
      profile: "hd",
      bindingRevision: 1,
    },
    revision: 1,
    sequence: 1,
    progress: 1,
    lease: createPlayoutLease(),
    armedSequence: {
      id: f.project.sequences[0]?.id ?? "sequence",
      revision: 1,
      projectRevision: 1,
    },
    desired: { hash: digest, snapshot: f.snapshot },
    observed: {
      hash: digest,
      snapshot: f.snapshot,
      sequence: 1,
      bootId: null,
      confirmedAtMs: null,
    },
    renderer: null,
    pendingCommandId: null,
    reconciliationRequired: false,
    createdAtMs: Date.now(),
  };
  const state = {
    session,
    token: "",
    expiry: Date.now() + 60000,
    offline: false,
    startupFailures: 0,
    lost: "",
    fence: false,
    redeem: 0,
    reboot: 0,
    invalid: 0,
    syncs: 0,
    command: null as PlayoutExecutionCommand | null,
    holdStarted: false,
    releaseStarted: () => {},
    holdInvalid: false,
    releaseInvalid: () => {},
    started: 0,
    errors: [] as string[],
  };
  page.on("pageerror", (error) => state.errors.push(error.message));
  await page.addInitScript(() => {
    Reflect.set(window, "fixtureEvents", []);
    window.addEventListener("message", (event) => {
      if (event.data?.fixture === "html-transition")
        Reflect.get(window, "fixtureEvents").push(event.data.operation);
    });
  });
  await page.route("**/api/v2/playout-renderer/**", async (route) => {
    const req = route.request();
    const endpoint = new URL(req.url()).pathname.split("/").at(-1);
    const body = req.method() === "POST" ? req.postDataJSON() : null;
    const auth = req.headers().authorization?.slice(7);
    const reply = (json: unknown) => route.fulfill({ json });
    const denied = () =>
      route.fulfill({
        status: 401,
        json: { error: { code: "unauthenticated" } },
      });
    if (state.offline) return route.abort("connectionrefused");
    if (
      endpoint === "redeem" ||
      endpoint === "reboot" ||
      endpoint === "invalid"
    ) {
      if (endpoint === "redeem") state.redeem++;
      if (endpoint === "reboot") state.reboot++;
      if (endpoint === "invalid") state.invalid++;
      if (state.startupFailures-- > 0)
        return route.fulfill({
          status: 503,
          json: { error: { code: "temporarily_unavailable" } },
        });
      if (endpoint !== "redeem" && auth !== state.token) return denied();
      session.renderer = {
        bootId: body.bootId,
        generation: (session.renderer?.generation ?? 0) + 1,
        lastSeenAtMs: Date.now(),
        restored: false,
        nativeMotion: true,
      };
      state.token = body.nextRendererToken;
      if (endpoint === "invalid" && state.holdInvalid)
        await new Promise<void>((resolve) => {
          state.releaseInvalid = resolve;
        });
      if (state.lost === endpoint) {
        state.lost = "";
        return route.abort("connectionreset");
      }
      return reply({
        rendererToken: state.token,
        expiresAtMs: state.expiry,
        session,
      });
    }
    if (auth !== state.token || state.fence) return denied();
    if (endpoint === "sync") {
      state.syncs++;
      return reply({
        session,
        credentialExpiresAtMs: state.expiry,
        directive: state.command
          ? { kind: "command", command: state.command }
          : session.renderer?.restored
            ? { kind: "idle" }
            : {
                kind: "restore",
                sequence: 1,
                snapshotHash: digest,
                snapshot: f.snapshot,
              },
      });
    }
    if (endpoint === "applied") {
      if (session.renderer) session.renderer.restored = true;
      if (body.kind === "command") state.command = null;
      return reply({ session });
    }
    if (endpoint === "ready" && state.command) {
      state.command.rendererBootId = body.bootId;
      state.command.rendererGeneration = body.generation;
      state.command.readyAtMs = Date.now();
      state.command.applyUntilMs = Date.now() + 10000;
      return reply({
        command: state.command,
        serverNowMs: Date.now(),
        validUntilMs: Date.now() + 10000,
      });
    }
    if (endpoint === "started") {
      state.started++;
      if (state.holdStarted) {
        await new Promise<void>((resolve) => {
          state.releaseStarted = resolve;
        });
        return denied();
      }
      return reply({ startedAtMs: Date.now() });
    }
    return reply({ session });
  });
  const open = () => page.goto(`/?mode=${kind}#bootstrap=${"b".repeat(64)}`);
  const connected = async () => {
    await expect(page.locator("#scene")).toHaveAttribute(
      "data-connection",
      "connected",
    );
    await expect(page.locator("#scene")).toHaveAttribute(
      "data-output",
      "committed",
    );
    await expect(page.locator("[data-output-layer] iframe")).toHaveCount(1);
  };
  const command = () => {
    state.command = {
      id: "take",
      sequence: 2,
      actorId: "actor",
      controllerId: "controller",
      epoch: 1,
      authorityRevision: 1,
      action: {
        kind: "position",
        preparationId: f.preparation.id,
        digest: f.preparation.digest,
      },
      status: "accepted",
      acceptedAtMs: Date.now(),
      expiresAtMs: Date.now() + 20000,
      snapshotHash: digest,
      snapshot: f.snapshot,
      rendererBootId: null,
      rendererGeneration: null,
      readyAtMs: null,
      applyUntilMs: null,
      appliedAtMs: null,
      failedAtMs: null,
      reason: null,
    };
  };
  return { state, open, connected, command };
}

for (const kind of ["live", "rehearsal"] as const) {
  test(`${kind}: retries first connection, preserves HTML through outage, resumes same binding without replay`, async ({
    page,
  }) => {
    const { state, open, connected } = await fixture(page, kind);
    state.startupFailures = 2;
    await open();
    await connected();
    expect(state.redeem).toBe(3);
    const frame = page.frames().find((frame) => frame !== page.mainFrame());
    const binding = structuredClone(state.session.renderer);
    const events = await page.evaluate(() =>
      Reflect.get(window, "fixtureEvents"),
    );
    state.offline = true;
    await expect(page.locator("#scene")).toHaveAttribute(
      "data-connection",
      "disconnected",
    );
    await expect(page.locator("[data-output-layer]")).toHaveCSS("opacity", "1");
    expect(frame?.isDetached()).toBe(false);
    state.offline = false;
    if (kind === "live")
      await page.evaluate(() =>
        Object.defineProperty(document, "hidden", {
          value: true,
          configurable: true,
        }),
      );
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await connected();
    expect(state.session.renderer).toEqual(binding);
    expect(state.reboot).toBe(0);
    expect(frame?.isDetached()).toBe(false);
    expect(
      await page.evaluate(() => Reflect.get(window, "fixtureEvents")),
    ).toEqual(events);
    expect(state.errors).toEqual([]);
  });
}

for (const endpoint of ["redeem", "reboot"] as const) {
  test(`recovers a committed ${endpoint} whose response was lost, with no operator bootstrap`, async ({
    page,
  }) => {
    const { state, open, connected } = await fixture(page);
    if (endpoint === "redeem") state.lost = endpoint;
    await open();
    await connected();
    if (endpoint === "reboot") {
      state.lost = endpoint;
      await page.reload();
      await connected();
    }
    expect(state.redeem).toBe(1);
    expect(state.reboot).toBe(endpoint === "reboot" ? 1 : 0);
    expect(state.session.renderer?.generation).toBe(
      endpoint === "reboot" ? 2 : 1,
    );
    expect(state.errors).toEqual([]);
  });
}

test("retries a reboot while the server is unavailable and saves renewed expiry without another boot", async ({
  page,
}) => {
  const { state, open, connected } = await fixture(page);
  await open();
  await connected();
  state.startupFailures = 2;
  await page.reload();
  await connected();
  expect(state.reboot).toBe(3);
  const generation = state.session.renderer?.generation;
  state.expiry = Date.now() + 8 * 60 * 60 * 1000;
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            sessionStorage.getItem("webcg:renderer:rehearsal") ?? "null",
          )?.expiresAtMs,
      ),
    )
    .toBe(state.expiry);
  expect(state.session.renderer?.generation).toBe(generation);
  expect(state.errors).toEqual([]);
});

test("a persisted page resumes its disposed receiver with a fresh boot", async ({
  page,
}) => {
  const { state, open, connected } = await fixture(page);
  await open();
  await connected();
  const oldBoot = state.session.renderer?.bootId;
  await page.evaluate(() => {
    window.dispatchEvent(
      new PageTransitionEvent("pagehide", { persisted: true }),
    );
    window.dispatchEvent(
      new PageTransitionEvent("pageshow", { persisted: true }),
    );
  });
  await expect.poll(() => state.reboot).toBe(1);
  await connected();
  expect(state.session.renderer?.bootId).not.toBe(oldBoot);
  expect(state.redeem).toBe(1);
  expect(state.errors).toEqual([]);
});

test("a revoked binding clears output and cannot retake another renderer's output", async ({
  page,
}) => {
  const { state, open, connected } = await fixture(page);
  await open();
  await connected();
  state.fence = true;
  await expect(page.locator("#scene")).toHaveAttribute(
    "data-connection",
    "fenced",
  );
  const syncs = state.syncs;
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator("[data-output-layer]")).toHaveCount(0);
  await expect(page.locator("body")).toHaveAttribute(
    "data-has-output",
    "false",
  );
  await expect(page.locator("#scene")).toHaveAttribute(
    "data-connection",
    "fenced",
  );
  expect(state.syncs).toBe(syncs);
  expect(state.reboot).toBe(0);
  expect(state.errors).toEqual([]);
});

for (const timing of ["during", "after"] as const) {
  test(`recovers lost invalidation response and ignores old 401 ${timing} rotation`, async ({
    page,
  }) => {
    const { state, open, connected, command } = await fixture(page);
    await open();
    await connected();
    state.holdStarted = true;
    command();
    await expect.poll(() => state.started).toBe(1);
    await expect.poll(() => state.command).toBeNull();
    state.lost = "invalid";
    state.holdInvalid = timing === "during";
    const frame = page.frames().find((frame) => frame !== page.mainFrame());
    expect(frame).toBeTruthy();
    await frame?.evaluate(() =>
      window.dispatchEvent(
        new ErrorEvent("error", { message: "fixture runtime loss" }),
      ),
    );
    await expect.poll(() => state.invalid).toBe(1);
    if (timing === "during") {
      state.releaseStarted();
      // Observe the old HTTP rejection before releasing the new credential reply.
      await expect
        .poll(() =>
          page.evaluate(() =>
            performance
              .getEntriesByType("resource")
              .some((entry) => entry.name.endsWith("/started")),
          ),
        )
        .toBe(true);
      await expect(page.locator("#scene")).not.toHaveAttribute(
        "data-connection",
        "fenced",
      );
      state.releaseInvalid();
    }
    await connected();
    expect(state.session.renderer?.generation).toBe(2);
    if (timing === "after") state.releaseStarted();
    // Wait for a successful sync after the late old response has been consumed.
    const before = state.syncs;
    await expect.poll(() => state.syncs).toBeGreaterThan(before + 2);
    await expect(page.locator("#scene")).toHaveAttribute(
      "data-connection",
      "connected",
    );
    expect(state.invalid).toBe(1);
    expect(state.reboot).toBe(0);
    expect(state.errors).toEqual([]);
  });
}
