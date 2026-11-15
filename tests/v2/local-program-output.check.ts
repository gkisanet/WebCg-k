/** Disposable fixture DB + actual renderer browsers; no operational sessions. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type BrowserContext,
  chromium,
  expect,
  type Page,
} from "@playwright/test";
import {
  buildPlayoutOutputCandidate,
  createPlayoutSequence,
  type PlayoutExecutionSession,
  type PlayoutProject,
  playoutLayoutSchema,
  playoutOutputPreparationPayload,
  prepareGraphicPublication,
} from "@webcg/contracts";
import { createServer } from "vite";
import { createApi } from "../../apps/api/src/app";
import { sha256 } from "../../apps/api/src/asset-files";
import { createPool, migrate } from "../../apps/api/src/db";
import { PlayoutSessionStore } from "../../apps/api/src/playout-sessions";
import {
  fixtureAuthentication,
  fixtureDatabaseUrl,
  seedWorkspace,
} from "./api/fixture-db";
import {
  authoringFixture,
  authoringRect,
  emptyAuthoringDraft,
} from "./fixtures/authoring";
import { nativeMotionStepFixture } from "./fixtures/native-motion-step";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const out = resolve(".local/v2/program-output");
await mkdir(out, { recursive: true });
const pool = createPool(fixtureDatabaseUrl());
const app = createApi({ pool, authenticate: fixtureAuthentication });
let vite: Awaited<ReturnType<typeof createServer>> | undefined;
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;

const checks: string[] = [];
const errors: string[] = [];
try {
  await migrate(pool);
  const endpoint = await app.listen({ host: "127.0.0.1", port: 0 });
  // Use the real HTTP API, including output-only authentication and byte schemas.
  vite = await createServer({
    configFile: resolve("apps/renderer/vite.config.ts"),
    root: resolve("apps/renderer"),
    server: {
      host: "127.0.0.1",
      port: 0,
      strictPort: false,
      proxy: { "/api/v2": { target: endpoint, changeOrigin: false } },
    },
  });
  await vite.listen();
  const origin = vite.resolvedUrls?.local[0];
  assert.ok(origin);
  browser = await chromium.launch({ headless: true });
  for (const test of [
    { profile: "hd", motion: false },
    { profile: "uhd", motion: false },
    { profile: "hd", motion: true },
    { profile: "uhd", motion: true },
  ] as const) {
    const { profile, motion } = test;
    const label = `${profile}${motion ? " motion" : ""}`;
    const fixture = await seedWorkspace(pool);

    await pool.query(
      "UPDATE v2_authoring.memberships SET capabilities=array_append(capabilities,'playout.rehearse') WHERE workspace_id=$1 AND actor_id IN ('editor','other-editor')",
      [fixture.workspaceId],
    );
    const draft = emptyAuthoringDraft(fixture.workspaceId, "독립 출력 사각형");
    draft.scene.elements = [authoringRect()];
    const publication = motion
      ? nativeMotionStepFixture(fixture.workspaceId).publication
      : prepareGraphicPublication(draft, 1, 1);
    const usage = authoringFixture().usage;
    usage.workspaceId = fixture.workspaceId;
    usage.instance.definitionRef = {
      id: publication.definition.id,
      revision: publication.definition.revision,
    };
    usage.data.values = {};
    let id = 0;
    const sequence = createPlayoutSequence(
      [usage],
      playoutLayoutSchema.parse({}),
      () => `block-${++id}`,
    );
    const block = sequence.blocks[0];
    assert.ok(block);
    const project: PlayoutProject = {
      schemaVersion: 2,
      workspaceId: fixture.workspaceId,
      id: randomUUID(),
      programId: null,
      title: `고정 출력 ${profile}`,
      revision: 1,
      status: "preparing",
      outlet: "1TV",
      airDate: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      source: {
        cuesheetId: usage.cuesheetId,
        title: "fixture",
        revision: 1,
        capturedAt: new Date().toISOString(),
        items: [usage],
      },
      sequences: [sequence],
    };
    await pool.query(
      "INSERT INTO v2_authoring.playout_preparations(workspace_id,id,revision,document) VALUES($1,$2,1,$3::jsonb)",
      [fixture.workspaceId, project.id, JSON.stringify(project)],
    );
    const candidate = buildPlayoutOutputCandidate(
      project,
      {
        expectedRevision: 1,
        sequenceId: sequence.id,
        blockId: block.id,
        profile,
      },
      {
        publications: [publication],
        dataAssets: {
          schemaVersion: 1,
          workspaceId: fixture.workspaceId,
          assets: [],
          assetFamilies: [],
        },
      },
    );
    const position = {
      ...candidate,
      targetBlockId: null,
      positionGu: block.startGu,
    };
    const payload = { candidate: position, assets: [] };
    const preparation = {
      id: randomUUID(),
      createdAt: new Date().toISOString(),
      status: "candidate",
      ...payload,
      digest: sha256(Buffer.from(playoutOutputPreparationPayload(payload))),
    };
    await pool.query(
      "INSERT INTO v2_authoring.playout_output_preparations(workspace_id,project_id,id,document,created_at) VALUES($1,$2,$3,$4::jsonb,$5)",
      [
        fixture.workspaceId,
        project.id,
        preparation.id,
        JSON.stringify(preparation),
        preparation.createdAt,
      ],
    );
    const projectPath = `${fixture.base}/playout-projects/${project.id}`;
    let actor = "editor",
      controllerId = "first";
    async function api(path: string, method = "GET", body?: unknown) {
      const r = await fetch(endpoint + path, {
        method,
        headers: {
          Authorization: `Bearer fixture-${actor}`,
          "Content-Type": "application/json",
          "Idempotency-Key": randomUUID(),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const v = await r.json();
      assert.ok(r.ok, `${method} ${path} ${r.status} ${JSON.stringify(v)}`);
      return v;
    }
    const link = await api(`${projectPath}/program-output`, "POST", {
      profile,
    });
    const url: URL = new URL(origin);
    url.search = new URLSearchParams({
      output: "program",
      projectId: project.id,
      profile,
    }).toString();
    url.hash = new URLSearchParams({ key: link.key }).toString();
    const contexts: BrowserContext[] = await Promise.all([
      browser.newContext(),
      browser.newContext(),
    ]);
    for (const context of contexts)
      await context.addInitScript(() => {
        Object.defineProperty(window, "sessionStorage", {
          get() {
            throw Error("Storage disabled for broadcast fixture");
          },
        });
        Object.defineProperty(window, "localStorage", {
          get() {
            throw Error("Storage disabled for broadcast fixture");
          },
        });
      });
    const pages: Page[] = await Promise.all(contexts.map((c) => c.newPage()));
    const firstPage = pages[0];
    assert.ok(firstPage);
    for (const page of pages)
      page.on("pageerror", (e) => errors.push(e.message));
    await firstPage.goto(url.href);
    await expect(firstPage.locator("#scene")).toHaveAttribute(
      "data-connection",
      "waiting",
    );
    checks.push(`${label}: login/storage-free URL waits before control starts`);
    let session = (
      await api(`${projectPath}/sessions`, "POST", {
        profile,
        expectedRevision: 1,
      })
    ).session as PlayoutExecutionSession;
    const sessionPath = () =>
      `${projectPath}/sessions/${session.identity.sessionId}`;
    session = (
      await api(`${sessionPath()}/lease`, "POST", {
        kind: "claim",
        controllerId,
        expectedEpoch: session.lease.epoch,
      })
    ).session;
    const renew = setInterval(
      () =>
        void api(`${sessionPath()}/lease`, "POST", {
          kind: "renew",
          controllerId,
          expectedEpoch: session.lease.epoch,
        }).catch(() => {}),
      3000,
    );
    try {
      const read = async () => {
        session = (await api(sessionPath())).session;
        return session;
      };
      await expect
        .poll(async () => (await read()).renderer?.restored)
        .toBe(true);
      const secondPage = pages[1];
      assert.ok(secondPage);
      await secondPage.goto(url.href);
      await expect(secondPage.locator("#scene")).toHaveAttribute(
        "data-output",
        "committed",
      );
      const take = async () => {
        await read();
        const { command } = await api(`${sessionPath()}/commands`, "POST", {
          controllerId,
          epoch: session.lease.epoch,
          expectedProgress: session.progress,
          expectedObservedHash: session.observed.hash,
          expiresAtMs: Date.now() + 20000,
          command: {
            kind: "position",
            preparationId: preparation.id,
            digest: preparation.digest,
          },
        });
        await expect
          .poll(async () => (await read()).progress)
          .toBe(command.sequence);
        for (const page of pages)
          await expect(page.locator("#scene")).toHaveAttribute(
            "data-digest",
            command.snapshotHash,
          );
        return command;
      };
      const first = await take();
      for (const page of pages) {
        const pixels = await page.locator("canvas").evaluateAll((nodes) =>
          nodes.reduce((count, n) => {
            const c = n as HTMLCanvasElement;
            if (!c.width || !c.height) return count;
            const d = c
              .getContext("2d")
              ?.getImageData(0, 0, c.width, c.height).data;
            if (!d) return count;
            for (let i = 3; i < d.length; i += 4) if (d[i]) count++;
            return count;
          }, 0),
        );
        assert.ok(pixels > 0, "Actual rendered pixels must be non-transparent");
        if (!motion)
          await expect(page.locator("#scene")).toHaveAttribute(
            "width",
            profile === "hd" ? "1920" : "3840",
          );
      }
      checks.push(
        `${label}: first position TAKE and two independent outputs render actual pixels`,
      );
      await firstPage.reload();
      await expect(firstPage.locator("#scene")).toHaveAttribute(
        "data-digest",
        first.snapshotHash,
      );
      assert.equal((await read()).progress, first.sequence);
      assert.equal(firstPage.url(), url.href);
      checks.push(
        `${label}: reload restores snapshot without command replay or URL change`,
      );
      if (motion) {
        await read();
        const target = session.observed.snapshot.layers.find(
          (layer) => layer.blockId === block.id,
        );
        assert.ok(target && "step" in target.input);
        const { command } = await api(`${sessionPath()}/commands`, "POST", {
          controllerId,
          epoch: session.lease.epoch,
          expectedProgress: session.progress,
          expectedObservedHash: session.observed.hash,
          expiresAtMs: Date.now() + 20000,
          command: {
            kind: "next",
            blockId: block.id,
            expectedStep: target.input.step,
          },
        });
        await expect
          .poll(async () => (await read()).progress)
          .toBe(command.sequence);
        for (const page of pages)
          await expect(page.locator("#scene")).toHaveAttribute(
            "data-digest",
            command.snapshotHash,
          );
        await firstPage.reload();
        await expect(firstPage.locator("#scene")).toHaveAttribute(
          "data-digest",
          command.snapshotHash,
        );
        assert.equal((await read()).progress, command.sequence);
        checks.push(
          `${label}: NEXT applies once and reload restores the current motion step`,
        );
      }
      const status = await api(`${projectPath}/program-output`);
      assert.ok(status.connections.length >= 2);
      await api(`${sessionPath()}/lease`, "POST", {
        kind: "join",
        controllerId: "second",
      });
      await api(`${sessionPath()}/lease`, "POST", {
        kind: "transfer",
        controllerId,
        expectedEpoch: session.lease.epoch,
        targetControllerId: "second",
      });
      controllerId = "second";
      await take();
      checks.push(`${label}: handoff keeps the same output browsers working`);
      const firstContext = contexts[0];
      assert.ok(firstContext);
      await firstContext.setOffline(true);
      await new Promise((r) => setTimeout(r, 300));
      await firstContext.setOffline(false);
      await expect(firstPage.locator("#scene")).toHaveAttribute(
        "data-connection",
        "connected",
      );
      checks.push(`${label}: transient network loss reconnects`);
      await read();
      await api(`${sessionPath()}/force-stop`, "POST", {
        controllerId,
        expectedEpoch: session.lease.epoch,
      });
      for (const page of pages) {
        await expect(page.locator("#scene")).toHaveAttribute(
          "data-connection",
          "waiting",
        );
        await expect(page.locator("body")).toHaveAttribute(
          "data-has-output",
          "false",
        );
        const visible = await page.locator("#scene").evaluate((node) => {
          const canvas = node as HTMLCanvasElement;
          // Disposing an output releases its backing bitmap entirely.
          if (!canvas.width || !canvas.height) return false;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw Error("output_canvas_context_missing");
          return ctx
            .getImageData(0, 0, canvas.width, canvas.height)
            .data.some((v, i) => i % 4 === 3 && v !== 0);
        });
        assert.equal(visible, false, "Emergency stop must clear actual pixels");
      }
      await firstPage.reload();
      await expect(firstPage.locator("#scene")).toHaveAttribute(
        "data-connection",
        "waiting",
      );
      session = (
        await api(`${projectPath}/sessions`, "POST", {
          profile,
          expectedRevision: 1,
        })
      ).session;
      session = (
        await api(`${sessionPath()}/lease`, "POST", {
          kind: "claim",
          controllerId,
          expectedEpoch: session.lease.epoch,
        })
      ).session;
      await expect
        .poll(async () => (await read()).renderer?.restored)
        .toBe(true);
      await take();
      checks.push(
        `${label}: emergency stop persists blank across reload; same windows render the next session`,
      );
      await new PlayoutSessionStore(pool).stopOutputsAfterRestart(
        fixture.workspaceId,
      );
      await expect
        .poll(async () => (await read()).observed.snapshot.layers.length)
        .toBe(0);
      for (const page of pages)
        await expect(page.locator("body")).toHaveAttribute(
          "data-has-output",
          "false",
        );
      checks.push(`${label}: API startup stop reaches existing outputs`);
      await firstPage.screenshot({
        path: resolve(out, `${label.replaceAll(" ", "-")}-stopped.png`),
      });
    } finally {
      clearInterval(renew);
      await Promise.all(contexts.map((c) => c.close()));
    }
  }
  assert.deepEqual(errors, []);
  await writeFile(
    resolve(out, "result.json"),
    JSON.stringify({ checks, errors }, null, 2),
  );
  console.info(
    `Passed ${checks.length} actual-browser program output checks (HD/UHD).`,
  );
} finally {
  await browser?.close();
  await vite?.close();
  await app.close();

  await pool.end();
}
