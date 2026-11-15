/** Real ProjectWorkspace Space key -> real API/isolated DB/local service/renderer.
 * Fixture login only. rAF DOM observation is not physical pixel or SDI latency. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import { localOutputSystem } from "./fixtures/local-output-system";
import { calibrateClock } from "./playout-latency-probe";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const smoke = process.argv.includes("--smoke");
const count = smoke ? 1 : 10;
const out = `.local/v2/studio-local-take/${new Date().toISOString().replaceAll(":", "-")}${smoke ? "-smoke" : ""}`;
await mkdir(out, { recursive: true });
const sourcePaths = [
  "apps/studio/src/features/playout/usePlayoutExecution.ts",
  "apps/studio/src/features/playout/local-take-client.ts",
  "apps/studio/src/features/playout/ProjectWorkspace.tsx",
  "apps/studio/src/features/playout/ExecutionControls.tsx",
  "apps/output-client/src/renderer-relay.ts",
  "apps/output-client/src/server.ts",
  "apps/output-client/src/config.ts",
  "apps/api/src/playout-sessions.ts",
  "packages/contracts/src/playout-execution.ts",
  "apps/renderer/src/SessionRenderer.ts",
  "pnpm-lock.yaml",
  "tests/v2/studio-local-take.check.ts",
];
const fingerprint = async () =>
  Object.fromEntries(
    await Promise.all(
      sourcePaths.map(async (path) => [
        path,
        createHash("sha256")
          .update(await readFile(path))
          .digest("hex"),
      ]),
    ),
  );
const sources = await fingerprint();

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
const fixture = await localOutputSystem();
fixture.stopHeartbeat();
const initial = await fixture.refresh();
await fixture.api(`${fixture.sessionPath}/lease`, "POST", {
  kind: "release",
  controllerId: fixture.controllerId,
  expectedEpoch: initial.lease.epoch,
});
const [studioPort, localPort] = await Promise.all([freePort(), freePort()]);
const studioOrigin = `http://127.0.0.1:${studioPort}`,
  localOrigin = `http://127.0.0.1:${localPort}`;
const configFile = join(fixture.root, "client.json"),
  dataDir = join(fixture.root, "cache");
await writeFile(
  configFile,
  JSON.stringify({
    apiUrl: `${fixture.origin}/api/v2`,
    registrationKeyFile: fixture.registrationKeyFile,
    dataDir,
    port: localPort,
    rendererDir: fixture.rendererDir,
    operatorOrigin: studioOrigin,
  }),
  { mode: 0o600 },
);
const service = spawn(
  process.execPath,
  ["--import", "tsx", "src/main.ts", "--config", configFile],
  {
    cwd: join(process.cwd(), "apps/output-client"),
    stdio: ["ignore", "pipe", "pipe"],
  },
);
const studio = spawn(
  "corepack",
  [
    "pnpm",
    "exec",
    "vite",
    "--host",
    "127.0.0.1",
    "--port",
    String(studioPort),
    "--strictPort",
  ],
  {
    cwd: join(process.cwd(), "apps/studio"),
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WEBCG_V2_API_PROXY: fixture.origin },
  },
);
let logs = "";
for (const child of [service, studio])
  for (const stream of [child.stdout, child.stderr])
    stream?.on("data", (data) => {
      logs += String(data);
    });
let key = "";
async function local(path: string, body?: unknown) {
  const response = await fetch(localOrigin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  assert(response.ok, `${path}: ${response.status}`);
  return response.json();
}
const errors: string[] = [];
const samples: Record<string, unknown>[] = [];
const checks: Record<string, unknown> = {};
const responses: Array<{ path: string; status: number; error?: string }> = [];
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let outputBrowser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  await expect
    .poll(
      async () => {
        try {
          key = (await readFile(join(dataDir, "local.key"), "utf8")).trim();
          return (await local("/v1/status")).freshness;
        } catch {
          return "starting";
        }
      },
      { timeout: 30000 },
    )
    .toBe("recently-checked");
  await expect
    .poll(
      async () => {
        try {
          return (await fetch(studioOrigin)).status;
        } catch {
          return 0;
        }
      },
      { timeout: 30000 },
    )
    .toBe(200);
  browser = await chromium.launch({
    args: [
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
    ],
  });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  await context.grantPermissions(["local-network-access"], {
    origin: studioOrigin,
  });
  checks.browserLocalNetworkPermission =
    "granted for this disposable Studio origin";
  outputBrowser = await chromium.launch({
    args: [
      "--disable-background-timer-throttling",
      "--disable-renderer-backgrounding",
      "--disable-backgrounding-occluded-windows",
    ],
  });
  const renderer = await outputBrowser.newPage();
  checks.rendererProcess = "separate Chromium process on the same PC";
  renderer.on("pageerror", (e) => errors.push(`renderer:${e.message}`));
  await renderer.addInitScript(() => {
    Reflect.set(window, "__name", (v: unknown) => v);
    const p = { watch: false, first: 0 };
    Reflect.set(window, "takeProbe", p);
    const tick = () => {
      if (
        p.watch &&
        !p.first &&
        [...document.querySelectorAll<HTMLElement>("[data-output-layer]")].some(
          (n) =>
            Number(getComputedStyle(n).opacity) > 0.01 &&
            n.getBoundingClientRect().width > 0,
        )
      )
        p.first = performance.now();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const issued = await local("/v1/renderer-bootstrap", {});
  await renderer.goto(issued.rendererUrl);
  await expect
    .poll(async () => (await fixture.refresh()).renderer?.restored, {
      timeout: 30000,
    })
    .toBe(true);
  for (const [group, variant] of (smoke
    ? ["after"]
    : ["before", "after", "after", "before"]
  ).entries()) {
    const page = await context.newPage();
    page.on("pageerror", (e) => errors.push(`studio:${e.message}`));
    page.on("response", (response) => {
      if (response.request().method() !== "POST") return;
      const row = {
        path: new URL(response.url()).pathname,
        status: response.status(),
        error: undefined as string | undefined,
      };
      responses.push(row);
      if (response.status() >= 400)
        void response
          .json()
          .then((body) => {
            row.error = body?.error?.code;
          })
          .catch(() => {});
    });
    const requests: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST") requests.push(new URL(r.url()).pathname);
    });
    await page.addInitScript(() => {
      Reflect.set(window, "__name", (v: unknown) => v);
      Reflect.set(window, "keyAt", 0);
      const transport = { sent: 0, returned: 0 };
      Reflect.set(window, "takeTransport", transport);
      const original = window.fetch.bind(window);
      window.fetch = (...args) => {
        const input = args[0];
        const path = new URL(
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url,
          location.href,
        ).pathname;
        const command =
          (args[1]?.method ?? "GET").toUpperCase() === "POST" &&
          (path.endsWith("/commands") || path.endsWith("/commands/trigger"));
        if (command) transport.sent = performance.now();
        const response = original(...args);
        if (command)
          void response.then(
            () => {
              transport.returned = performance.now();
            },
            () => {},
          );
        return response;
      };
      document.addEventListener(
        "keydown",
        (e) => {
          if (e.code === "Space")
            Reflect.set(window, "keyAt", performance.now());
        },
        true,
      );
    });
    await page.route("**/local-take-fixture?*", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html><head>${variant === "after" ? `<meta name="webcg-output-client-url" content="${localOrigin}">` : ""}</head><body><div id="root"></div><script type="module" src="/tests/fixtures/local-take.tsx"></script></body></html>`,
      }),
    );
    await page.goto(
      `${studioOrigin}/local-take-fixture?workspace=${fixture.fixture.workspaceId}&project=${fixture.project.id}`,
    );
    console.info(JSON.stringify({ step: "studio-loaded", group, variant }));
    if (variant === "after")
      console.info(
        JSON.stringify({
          cors: await page.evaluate(async (origin) => {
            try {
              return (
                await fetch(`${origin}/v1/commands/trigger`, {
                  method: "POST",
                  headers: {
                    authorization: "Bearer invalid-token-fixture",
                    "content-type": "application/json",
                  },
                  body: "{}",
                  credentials: "omit",
                  cache: "no-store",
                })
              ).status;
            } catch (e) {
              return String(e);
            }
          }, localOrigin),
        }),
      );
    const claim = page.getByRole("button", { name: "조작하기", exact: true });
    await expect(claim).toBeEnabled({ timeout: 20000 });
    await claim.click();
    await expect(
      page.getByRole("button", { name: "조작 중", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".playout-timeline")).toBeFocused();
    const handle = page.locator(".playout-playhead-handle");
    await expect(handle).toBeVisible();
    await handle.press("ArrowRight");
    await expect(page.getByLabel("미리보기 위치", { exact: true })).toHaveValue(
      "1",
    );
    const readyForTake = async () => {
      await expect
        .poll(
          async () => {
            const status = await local("/v1/status");
            if (variant === "after") {
              const state = await fixture.refresh();
              // Initial GU 0 can already be armed while GU 1 is still staging.
              // Measure only the selected visible graphic, after its reservation.
              return (
                status.renderer?.localCommand?.phase === "armed" &&
                status.renderer.localCommand.id === state.pendingCommandId &&
                state.desired.snapshot.layers.length > 0
              );
            }
            return (
              typeof status.renderer?.prepared === "string" &&
              status.renderer.prepared !== status.renderer.active?.hash
            );
          },
          { timeout: 20000 },
        )
        .toBe(true);
      // The browser must also have received its ticket and finished any CUT.
      await expect(
        page.getByRole("radio", { name: "본방송", exact: true }),
      ).toBeEnabled();
    };
    for (let i = smoke ? 0 : -2; i < count; i++) {
      await readyForTake();
      if ((smoke || group === 1) && i === 0 && variant === "after") {
        const held = (await fixture.refresh()).pendingCommandId;
        await new Promise((resolve) =>
          setTimeout(resolve, smoke ? 1600 : 16_000),
        );
        assert.equal((await fixture.refresh()).pendingCommandId, held);
        checks.waitedBeforeTakeMs = smoke ? 1600 : 16_000;
      }
      const [sc, rc] = await Promise.all([
        calibrateClock(page),
        calibrateClock(renderer),
      ]);
      const before = await fixture.refresh(),
        at = requests.length;
      await renderer.evaluate(() => {
        const p = Reflect.get(window, "takeProbe");
        p.watch = true;
        p.first = 0;
      });
      await handle.press("Space");
      await expect
        .poll(async () => (await fixture.refresh()).progress, {
          timeout: 15000,
        })
        .toBeGreaterThan(before.progress);
      await renderer.waitForFunction(
        () => Reflect.get(window, "takeProbe").first > 0,
      );
      const keyAt = await page.evaluate(
        () => Reflect.get(window, "keyAt") as number,
      );
      const first = await renderer.evaluate(
        () => Reflect.get(window, "takeProbe").first as number,
      );
      const transport = await page.evaluate(
        () =>
          Reflect.get(window, "takeTransport") as {
            sent: number;
            returned: number;
          },
      );
      const commandRequests = requests
        .slice(at)
        .filter(
          (p) => p.endsWith("/commands") || p.endsWith("/commands/trigger"),
        );
      assert.deepEqual(
        commandRequests,
        variant === "after"
          ? ["/v1/commands/trigger"]
          : [`${fixture.fixture.base}${fixture.sessionPath}/commands`],
      );
      if (i >= 0)
        samples.push({
          group,
          variant,
          index: i,
          keyToRequestMs: transport.sent - keyAt,
          requestToResponseMs: transport.returned - transport.sent,
          requestToFirstLayerMs:
            first + rc.offsetMs - transport.sent - sc.offsetMs,
          keyToFirstLayerMs: first + rc.offsetMs - keyAt - sc.offsetMs,
          uncertaintyMs: rc.uncertaintyMs + sc.uncertaintyMs,
          commandRequests,
        });
      await renderer.evaluate(() => {
        Reflect.get(window, "takeProbe").watch = false;
      });
      if (i === 0)
        await page.screenshot({ path: join(out, `studio-${group}.png`) });
      await page
        .getByRole("button", { name: "송출 중단", exact: true })
        .click();
      await expect
        .poll(
          async () => {
            const s = await fixture.refresh();
            return (
              s.observed.snapshot.layers.length === 0 &&
              (!s.pendingCommandId ||
                (await local("/v1/status")).renderer?.localCommand?.id ===
                  s.pendingCommandId)
            );
          },
          { timeout: 15000 },
        )
        .toBe(true);
      console.info(
        JSON.stringify({
          group,
          variant,
          index: i,
          latency: i < 0 ? "warmup" : samples.at(-1)?.keyToFirstLayerMs,
        }),
      );
    }
    if (group === 2) {
      // Functional race, excluded from all latency samples: CUT must win over
      // a late local TAKE response in both the real output and the operator PGM.
      await readyForTake();
      let release!: () => void;
      const delayed = new Promise<void>((resolve) => {
        release = resolve;
      });
      let accepted!: () => void;
      const delivered = new Promise<void>((resolve) => {
        accepted = resolve;
      });
      await page.route(
        "**/v1/commands/trigger",
        async (route) => {
          const response = await route.fetch();
          accepted();
          await delayed;
          await route.fulfill({ response });
        },
        { times: 1 },
      );
      try {
        const before = await fixture.refresh();
        await handle.press("Space");
        await delivered;
        await expect
          .poll(async () => (await fixture.refresh()).progress)
          .toBeGreaterThan(before.progress);
        await page
          .getByRole("button", { name: "송출 중단", exact: true })
          .click();
        await expect
          .poll(
            async () =>
              (await fixture.refresh()).observed.snapshot.layers.length,
          )
          .toBe(0);
        const response = page.waitForResponse((r) =>
          r.url().endsWith("/v1/commands/trigger"),
        );
        release();
        await response;
        await page.evaluate(
          () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() =>
                requestAnimationFrame(() => resolve()),
              ),
            ),
        );
        await expect
          .poll(() =>
            page
              .locator(".playout-local-pgm [data-output-layer]")
              .evaluateAll((nodes) =>
                nodes.every(
                  (node) => Number(getComputedStyle(node).opacity) === 0,
                ),
              ),
          )
          .toBe(true);
        checks.cutWinsOverDelayedTriggerResponse = true;
      } finally {
        release();
      }
    }
    // Closing the page cancels speculative preparation. Release only this tab's lease.
    const last = await fixture.refresh();
    await page.close();
    if (last.lease.holder)
      await fixture.api(`${fixture.sessionPath}/lease`, "POST", {
        kind: "release",
        controllerId: last.lease.holder.controllerId,
        expectedEpoch: last.lease.epoch,
      });
  }
  await expect
    .poll(async () => (await fixture.refresh()).pendingCommandId, {
      timeout: 10000,
    })
    .toBeNull();
  const final = await fixture.refresh();
  assert.equal(final.observed.snapshot.layers.length, 0);
  assert.equal(final.pendingCommandId, null);
  assert.equal(final.lease.holder, null);
  assert.deepEqual(errors, []);
  assert.deepEqual(
    await fingerprint(),
    sources,
    "source changed during measurement",
  );
  await writeFile(
    join(out, "result.json"),
    JSON.stringify(
      {
        browser: browser.version(),
        sources,
        samples,
        checks,
        errors,
        final: {
          pending: final.pendingCommandId,
          layers: final.observed.snapshot.layers.length,
          lease: final.lease.holder,
        },
        boundary:
          "ProjectWorkspace Space key to renderer visible layer rAF; fixture auth; Vite source build; no physical output",
      },
      null,
      2,
    ),
  );
  console.info(JSON.stringify({ out, samples: samples.length, errors }));
} catch (error) {
  for (const [index, page] of (
    browser?.contexts()[0]?.pages() ?? []
  ).entries()) {
    await page
      .screenshot({ path: join(out, `failure-${index}.png`) })
      .catch(() => {});
    await writeFile(
      join(out, `failure-${index}.txt`),
      await page
        .locator("body")
        .innerText()
        .catch(() => "closed"),
    );
  }
  console.info(
    JSON.stringify({ out, local: await local("/v1/status").catch(() => null) }),
  );
  await writeFile(
    join(out, "failure.json"),
    JSON.stringify(
      {
        error: String(error),
        errors,
        samples,
        responses,
        session: await fixture.refresh(),
      },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await browser?.close();
  await outputBrowser?.close();
  service.kill("SIGTERM");
  if (studio.pid) process.kill(-studio.pid, "SIGTERM");
  await writeFile(join(out, "services.log"), logs);
  await fixture.close();
}
