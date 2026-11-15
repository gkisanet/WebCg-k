/** Actual Auth/API/renderer checks; writes only a new project in the disposable execution fixture. */
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";
import type { HtmlGraphicPublication, PlayoutProject } from "@webcg/contracts";
import { isPlayoutControlPath } from "../../packages/contracts/src/playout-routing";
import { htmlTransitionFixture } from "./fixtures/html-transitions";
import {
  calibrateClock,
  captureNetwork,
  installLatencyProbe,
  type LatencyProbe,
  monotonicLatency,
} from "./playout-latency-probe";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const independent = process.env.WEBCG_LATENCY_INDEPENDENT_RENDERER === "1";
function localOrigin(name: string, fallback: string) {
  const url = new URL(process.env[name] ?? fallback);
  assert(
    url.protocol === "http:" &&
      url.hostname === "127.0.0.1" &&
      !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash,
    `${name}: explicit loopback origin required`,
  );
  return url.origin;
}
const apiOrigin = localOrigin(
  "WEBCG_LATENCY_API_ORIGIN",
  "http://127.0.0.1:4280",
);
const controlApiOrigin = localOrigin(
  "WEBCG_LATENCY_CONTROL_API_ORIGIN",
  apiOrigin,
);
const studioOrigin = localOrigin(
  "WEBCG_LATENCY_STUDIO_ORIGIN",
  "http://127.0.0.1:5278",
);
const rendererOrigin = localOrigin(
  "WEBCG_LATENCY_RENDERER_ORIGIN",
  "http://127.0.0.1:5277",
);
const measuredCount = Number(process.env.WEBCG_LATENCY_SAMPLES ?? 12);
const warmupCount = Number(process.env.WEBCG_LATENCY_WARMUP ?? 0);
assert(
  Number.isInteger(measuredCount) &&
    measuredCount >= 2 &&
    measuredCount <= 200 &&
    measuredCount % 2 === 0,
);
assert(
  Number.isInteger(warmupCount) &&
    warmupCount >= 0 &&
    warmupCount <= 20 &&
    warmupCount % 2 === 0,
);
const totalCount = measuredCount + warmupCount;
const fixturePath = resolve(
  process.env.WEBCG_LATENCY_FIXTURE ??
    ".local/v2/playout-execution/browser/fixture.json",
);
assert(
  fixturePath.startsWith(`${resolve(".local/v2")}/`),
  "Only local disposable fixtures are allowed",
);
const out = `.local/v2/playout-latency/${independent ? "live-independent" : "live"}/${new Date().toISOString().replaceAll(":", "-")}`;
await mkdir(out, { recursive: true });
console.log(JSON.stringify({ evidenceDirectory: out }));
const fixture = JSON.parse(await readFile(fixturePath, "utf8")) as {
  workspace: string;
  accounts: Record<"A" | "B", { email: string; password: string }>;
};
assert(/^execution-team-[a-f0-9]+$/.test(fixture.workspace));
const secrets = JSON.parse(
  await readFile(".local/v2/secrets.json", "utf8"),
) as { marker: string; jwt: string };
assert.equal(secrets.marker, "webcg-v2-local-v1");
const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
const jwt = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: Math.floor(Date.now() / 1000) + 3600 })}`;
const anon = `${jwt}.${createHmac("sha256", secrets.jwt).update(jwt).digest("base64url")}`;
const login = await fetch(
  "http://127.0.0.1:56441/auth/v1/token?grant_type=password",
  {
    method: "POST",
    headers: { apikey: anon, "content-type": "application/json" },
    body: JSON.stringify(fixture.accounts.A),
  },
);
assert(login.ok);
const authSession = (await login.json()) as {
  access_token: string;
  expires_in: number;
  expires_at?: number;
};
authSession.expires_at ??=
  Math.floor(Date.now() / 1000) + authSession.expires_in;
const token = authSession.access_token;
const base = `/api/v2/workspaces/${fixture.workspace}`;
async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
): Promise<T> {
  const origin = isPlayoutControlPath(`${base}${path}`)
    ? controlApiOrigin
    : apiOrigin;
  const response = await fetch(`${origin}${base}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(method === "GET" ? {} : { "idempotency-key": randomUUID() }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  assert(response.ok, `${method} ${path}: ${response.status}`);
  return response.json() as Promise<T>;
}
const id = `latency-${randomUUID().slice(0, 8)}`;
const htmlDocument = htmlTransitionFixture().publication.document;
const existingPublication = process.env.WEBCG_LATENCY_PUBLICATION_ID;
if (existingPublication)
  assert(/^latency-[a-f0-9]+$/.test(existingPublication));
if (!existingPublication)
  await api("/catalog/html", "POST", {
    id,
    scope: "private",
    value: {
      kind: "html",
      title: "전환 검증 HTML",
      description: "",
      width: 1920,
      height: 1080,
      html: htmlDocument.html,
      document: htmlDocument,
    },
  });
const publication = existingPublication
  ? await api<HtmlGraphicPublication>(
      `/html-publications/${existingPublication}/revisions/1`,
    )
  : await api<HtmlGraphicPublication>(
      `/catalog/html/${id}/publications`,
      "POST",
      { expectedRevision: 1, programId: null },
    );
assert.deepEqual(
  { ...publication.document, revision: htmlDocument.revision },
  htmlDocument,
  "Reuse requires identical test graphics",
);
await api("/cuesheets", "POST", {
  id,
  title: "전환 검증 큐시트",
  airDate: null,
});
const usage = {
  ...htmlTransitionFixture().block.usage,
  workspaceId: fixture.workspace,
  cuesheetId: id,
  ref: { id: publication.id, revision: publication.revision },
};
await api(`/cuesheets/${id}`, "PUT", {
  expectedRevision: 1,
  title: "전환 검증 큐시트",
  airDate: null,
  items: [
    usage,
    {
      ...usage,
      id: "child-html",
      parentId: usage.id,
      title: "두 번째 트랙 HTML",
    },
  ],
});
let project = (
  await api<{ project: PlayoutProject }>("/playout-projects", "POST", {
    id,
    title: "송출 흐름 검증 · 예시 화면",
    outlet: "1TV",
    cuesheet: { id, expectedRevision: 2 },
    layout: {},
  })
).project;
for (const item of project.sequences[0]?.blocks ?? []) {
  project = (
    await api<{ project: PlayoutProject }>(
      `/playout-projects/${project.id}/commands`,
      "POST",
      {
        expectedRevision: project.revision,
        edit: {
          kind: "block.transitions",
          sequenceId: project.sequences[0]?.id,
          blockId: item.id,
          transitions: {
            in: { kind: "fade", durationMs: 300 },
            out: { kind: "fade", durationMs: 300 },
          },
        },
      },
    )
  ).project;
}

const sequence = project.sequences[0];
const first = sequence?.blocks[0];
const child = sequence?.blocks.find((b) => b.parentBlockId);
assert(sequence && first && child);
assert.equal(Math.min(...sequence.blocks.map((b) => b.startGu)), 1);
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
const preauthenticated = process.env.WEBCG_LATENCY_AUTH_SESSION === "1";
if (preauthenticated)
  await context.addInitScript((session) => {
    localStorage.setItem(
      "webcg-v2:127.0.0.1:56441:auth",
      JSON.stringify(session),
    );
  }, authSession);
const page = await context.newPage();
const samples: Array<Record<string, number | boolean>> = [];
const monotonicSamples: Array<Record<string, number | boolean>> = [];
const networks: {
  label: string;
  trace: Awaited<ReturnType<typeof captureNetwork>>;
}[] = [];
const coordinatorClocks: { wall: number; monotonic: number }[] = [];
const heartbeat = setInterval(() => {
  coordinatorClocks.push({ wall: Date.now(), monotonic: performance.now() });
  if (coordinatorClocks.length > 20000) coordinatorClocks.shift();
}, 50);
await context.addInitScript(installLatencyProbe);
let outputBrowser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  if (!preauthenticated) {
    await page.goto(`${studioOrigin}/login/`);
    await page
      .getByLabel("이메일", { exact: true })
      .fill(fixture.accounts.A.email);
    await page
      .getByLabel("비밀번호", { exact: true })
      .fill(fixture.accounts.A.password);
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await page.getByRole("heading", { name: "워크스페이스 확인" }).waitFor();
  }
  await page.goto(
    `${studioOrigin}/playout/${project.id}/?workspace=${fixture.workspace}`,
  );
  await page.getByRole("button", { name: "조작하기", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "조작 중", exact: true }),
  ).toBeVisible();
  let output: import("@playwright/test").Page;
  if (independent) {
    const state = await api<{
      sessions: import("@webcg/contracts").PlayoutExecutionSession[];
    }>(`/playout-projects/${project.id}/sessions`);
    const session = state.sessions.find((s) => s.identity.kind === "rehearsal");
    assert(session?.lease.holder);
    const bootstrap = await api<{ bootstrapToken: string }>(
      `/playout-projects/${project.id}/sessions/${session.identity.sessionId}/renderer-bootstrap`,
      "POST",
      {
        controllerId: session.lease.holder.controllerId,
        epoch: session.lease.epoch,
      },
    );
    outputBrowser = await chromium.launch();
    const rendererContext = await outputBrowser.newContext({
      viewport: { width: 1440, height: 1000 },
    });
    await rendererContext.addInitScript(installLatencyProbe);
    output = await rendererContext.newPage();
    await output.goto(
      `${rendererOrigin}/?output=program&mode=rehearsal#bootstrap=${bootstrap.bootstrapToken}`,
    );
  } else {
    const popup = context.waitForEvent("page");
    await page
      .getByRole("button", { name: "출력창 메뉴", exact: true })
      .click();
    await page
      .getByRole("menuitem", { name: "출력 창 열기", exact: true })
      .click();
    output = await popup;
    await expect.poll(() => new URL(output.url()).origin).toBe(rendererOrigin);
  }
  await expect(output.locator("#scene")).toHaveAttribute(
    "data-output",
    "committed",
    { timeout: 20000 },
  );
  await page.bringToFront();
  networks.push(
    { label: "studio", trace: await captureNetwork(page) },
    { label: "renderer", trace: await captureNetwork(output) },
  );
  const clocks = {
    input: await calibrateClock(page),
    output: await calibrateClock(output),
  };
  for (let i = 0; i < totalCount; i++) {
    const entering = i % 2 === 0;
    const targetGu = entering ? first.startGu : 0;
    const preparations = new Set<string>();
    const receipts = new Set<string>();
    const recordPreparation = (r: import("@playwright/test").Response) => {
      if (
        r.url().endsWith("/output-preparations") &&
        r.status() === 201 &&
        r.request().postDataJSON().positionGu === targetGu
      )
        void r
          .json()
          .then((body) => preparations.add(body.preparation.id))
          .catch(() => {});
    };
    const recordReady = (r: import("@playwright/test").Response) => {
      if (r.url().endsWith("/stage-ready") && r.status() === 200)
        receipts.add(r.request().postDataJSON().preparationId);
    };
    page.on("response", recordPreparation);
    output.on("response", recordReady);
    const field = page.getByRole("spinbutton", {
      name: "미리보기 위치",
      exact: true,
    });
    await field.fill(String(entering ? first.startGu : 0));
    await field.press("Enter");
    await expect
      .poll(() => [...preparations].some((id) => receipts.has(id)), {
        timeout: 15000,
      })
      .toBe(true);
    page.off("response", recordPreparation);
    output.off("response", recordReady);
    await expect(
      page.getByRole("button", { name: "조작 중", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".playout-local-pgm > canvas")).toHaveAttribute(
      "data-candidate",
      "ready",
      { timeout: 15000 },
    );
    await output.evaluate((entering) => {
      const probe = Reflect.get(window, "latencyProbe");
      Object.assign(probe, {
        watch: true,
        entering,
        firstChangeAt: 0,
        firstChangeMonotonic: 0,
        completeAt: 0,
        completeMonotonic: 0,
        resources: [],
        requests: [],
      });
      const generation = ++probe.generation;
      const tick = () => {
        if (!probe.watch || probe.generation !== generation) return;
        const opacity = [
          ...document.querySelectorAll<HTMLElement>("[data-output-layer]"),
        ].map((n) => Number(getComputedStyle(n).opacity));
        if (
          !probe.firstChangeAt &&
          (entering
            ? opacity.some((n) => n > 0)
            : !opacity.length || opacity.some((n) => n < 1))
        ) {
          probe.firstChangeAt = Date.now();
          probe.firstChangeMonotonic = performance.now();
        }
        if (
          probe.firstChangeAt &&
          document.querySelector<HTMLCanvasElement>("#scene")?.dataset
            .output === "committed" &&
          (entering ? opacity.some((n) => n === 1) : !opacity.length)
        ) {
          if (!probe.completeAt) {
            probe.completeAt = Date.now();
            probe.completeMonotonic = performance.now();
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, entering);
    await page.locator(".playout-workspace").evaluate((node) => {
      const element = node as HTMLElement;
      element.tabIndex = -1;
      element.focus();
      Object.assign(Reflect.get(window, "latencyProbe"), {
        keyAt: 0,
        keyMonotonic: 0,
        localStartedAt: 0,
        localStartedObservedMonotonic: 0,
        resources: [],
        requests: [],
      });
    });
    await page.evaluate((entering) => {
      const probe = Reflect.get(window, "latencyProbe");
      probe.localFirstChangeAt = 0;
      probe.localFirstChangeMonotonic = 0;
      const generation = ++probe.generation;
      const tick = () => {
        if (probe.localFirstChangeAt || probe.generation !== generation) return;
        if (probe.keyAt) {
          const opacity = [
            ...document.querySelectorAll<HTMLElement>(
              ".playout-local-pgm [data-output-layer]",
            ),
          ].map((n) => Number(getComputedStyle(n).opacity));
          if (
            entering
              ? opacity.some((n) => n > 0)
              : !opacity.length || opacity.some((n) => n < 1)
          ) {
            probe.localFirstChangeAt = Date.now();
            probe.localFirstChangeMonotonic = performance.now();
            return;
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, entering);
    await page.keyboard.press("Space");
    await output.waitForFunction(
      () => Reflect.get(window, "latencyProbe").completeAt > 0,
      undefined,
      { timeout: 15000 },
    );
    await output.waitForFunction(
      () =>
        Reflect.get(window, "latencyProbe").requests.some(
          (request: { path: string; status: number }) =>
            request.path.endsWith("/started") && request.status === 200,
        ),
      undefined,
      { timeout: 5000 },
    );
    const input = (await page.evaluate(() => ({
      ...Reflect.get(window, "latencyProbe"),
      localStartedAt: Number(
        document.querySelector<HTMLElement>(".playout-local-pgm > canvas")
          ?.dataset.localStartedAt ?? 0,
      ),
    }))) as LatencyProbe;
    const frame = (await output.evaluate(() => {
      const p = Reflect.get(window, "latencyProbe");
      p.watch = false;
      return p;
    })) as LatencyProbe;
    const command = input.requests.find((r) => r.path.endsWith("/commands"));
    const started = frame.requests.find((r) => r.path.endsWith("/started"));
    assert(command && command.status === 202);
    assert(started && started.status === 200);
    assert(input.keyAt > 0 && frame.firstChangeAt >= input.keyAt);
    assert(input.localFirstChangeAt >= input.keyAt, "Local PGM did not change");
    samples.push({
      entering,
      inputToLocalPgmMs: input.localFirstChangeAt - input.keyAt,
      inputToLocalActivationMs: input.localStartedAt - input.keyAt,
      inputToCommandRequestMs: command.start - input.keyAt,
      commandRoundTripMs: command.end - command.start,
      inputToFirstStyleFrameMs: frame.firstChangeAt - input.keyAt,
      inputToTransitionCompleteMs: frame.completeAt - input.keyAt,
      inputToStartedReportMs: started.start - input.keyAt,
      startedReportRoundTripMs: started.end - started.start,
      startedReceiptBeforeCompleteMs: frame.completeAt - started.end,
      readyRequests: frame.requests.filter((r) => r.path.endsWith("/ready"))
        .length,
    });
    monotonicSamples.push({
      entering,
      ...monotonicLatency(input, frame, clocks),
    });
    await writeFile(
      `${out}/sample-${i}.json`,
      JSON.stringify(
        {
          sample: samples.at(-1),
          monotonic: monotonicSamples.at(-1),
          input,
          frame,
        },
        null,
        2,
      ),
    );
    console.log(JSON.stringify({ sample: i, ...samples.at(-1) }));
    if (i === 0) await page.screenshot({ path: `${out}/local-pgm.png` });
    if (process.env.WEBCG_LATENCY_ALLOW_LOCAL_MISMATCH !== "1")
      await expect(page.locator(".playout-local-pgm")).toHaveAttribute(
        "data-local-pgm",
        "confirmed",
        { timeout: 15000 },
      );
  }
  const clocksAfter = {
    input: await calibrateClock(page),
    output: await calibrateClock(output),
  };
  await page.getByRole("button", { name: "조작 중", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "조작권 내려놓기", exact: true })
    .click();
  const sessions = await api<{
    sessions: import("@webcg/contracts").PlayoutExecutionSession[];
  }>(`/playout-projects/${project.id}/sessions`);
  const measured = sessions.sessions.find(
    (session) => session.identity.kind === "rehearsal",
  );
  assert(measured);
  const history = await api<
    import("@webcg/contracts").PlayoutExecutionHistoryPage
  >(
    `/playout-projects/${project.id}/sessions/${measured.identity.sessionId}/commands?limit=25`,
  );
  let before = history.nextBeforeSequence;
  while (before !== null) {
    const next = await api<
      import("@webcg/contracts").PlayoutExecutionHistoryPage
    >(
      `/playout-projects/${project.id}/sessions/${measured.identity.sessionId}/commands?limit=25&throughSequence=${history.throughSequence}&beforeSequence=${before}`,
    );
    history.commands.push(...next.commands);
    before = next.nextBeforeSequence;
  }
  assert.equal(history.commands.length, totalCount);
  const starts = history.commands.map((command) => {
    assert(
      command.status === "applied" &&
        command.startedAtMs != null &&
        command.appliedAtMs != null &&
        command.readyAtMs != null,
    );
    assert(
      command.readyAtMs <= command.startedAtMs &&
        command.startedAtMs <= command.appliedAtMs,
    );
    return {
      commandId: command.id,
      sequence: command.sequence,
      startedAtMs: command.startedAtMs,
      appliedAtMs: command.appliedAtMs,
      startToAppliedMs: command.appliedAtMs - command.startedAtMs,
    };
  });
  await writeFile(
    `${out}/started-ledger.json`,
    JSON.stringify(starts, null, 2),
  );
  const measuredSamples = samples.slice(warmupCount);
  const measuredMonotonic = monotonicSamples.slice(warmupCount);
  const stats = (key: string, source = measuredSamples) => {
    const values = source.map((s) => Number(s[key])).sort((a, b) => a - b);
    return {
      min: values[0],
      p50:
        ((values[Math.floor((values.length - 1) / 2)] ?? 0) +
          (values[Math.floor(values.length / 2)] ?? 0)) /
        2,
      p95: values[
        Math.min(values.length - 1, Math.ceil(values.length * 0.95) - 1)
      ],
      max: values.at(-1),
    };
  };
  const result = {
    scope:
      "same-host real Auth/API/Studio/independent renderer, warmed HTML, 300ms fade; rAF computed-style observation, not physical display pixels",
    independentRendererProcess: independent,
    clocks: {
      before: clocks,
      after: clocksAfter,
      inputOffsetChangeMs: clocksAfter.input.offsetMs - clocks.input.offsetMs,
      outputOffsetChangeMs:
        clocksAfter.output.offsetMs - clocks.output.offsetMs,
    },
    clockNote:
      "Legacy sample/summary use wall time. Monotonic values align page clocks via minimum RTT midpoint; local activation is MutationObserver delivery, not the callback itself.",
    projectId: project.id,
    origins: {
      api: apiOrigin,
      control: controlApiOrigin,
      studio: studioOrigin,
      renderer: rendererOrigin,
    },
    warmupSamples: samples.slice(0, warmupCount),
    samples: measuredSamples,
    monotonicSamples: measuredMonotonic,
    clockDiscontinuity: {
      thresholdMs: 20,
      measuredSampleIndexes: measuredMonotonic.flatMap((sample, index) =>
        Math.max(
          Math.abs(Number(sample.wallMinusMonotonicFirstStyleMs)),
          Math.abs(Number(sample.wallMinusMonotonicCompletionMs)),
        ) > Math.max(20, Number(sample.crossPageUncertaintyMs) * 4)
          ? [index + warmupCount]
          : [],
      ),
      note: "Flagged rows are retained in both summaries. A clock discontinuity alone does not distinguish wall-clock adjustment from host suspension.",
    },
    monotonicSummary: Object.fromEntries(
      Object.keys(measuredMonotonic[0] ?? {})
        .filter((key) => key !== "entering")
        .map((key) => [key, stats(key, measuredMonotonic)]),
    ),
    summary: Object.fromEntries(
      [
        "inputToLocalPgmMs",
        "inputToLocalActivationMs",
        "inputToCommandRequestMs",
        "commandRoundTripMs",
        "inputToFirstStyleFrameMs",
        "inputToTransitionCompleteMs",
        "inputToStartedReportMs",
        "startedReportRoundTripMs",
        "startedReceiptBeforeCompleteMs",
        "readyRequests",
      ].map((key) => [key, stats(key)]),
    ),
  };
  await writeFile(`${out}/result.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result.summary, null, 2));
} catch (error) {
  const diagnostic = await Promise.all(
    context.pages().map(async (p, index) => {
      await p
        .screenshot({ path: `${out}/failure-${index}.png` })
        .catch(() => {});
      return {
        page: index,
        probe: await p
          .evaluate(() => Reflect.get(window, "latencyProbe"))
          .catch(() => null),
        output: await p
          .locator("#scene")
          .evaluate((n) => ({ ...(n as HTMLElement).dataset }))
          .catch(() => null),
      };
    }),
  );
  await writeFile(
    `${out}/failure.json`,
    JSON.stringify({ diagnostic, samples }, null, 2),
  );
  throw error;
} finally {
  clearInterval(heartbeat);
  try {
    await writeFile(
      `${out}/coordinator-clocks.json`,
      JSON.stringify(coordinatorClocks),
    );
    for (const { label, trace } of networks) {
      await writeFile(
        `${out}/${label}-network.json`,
        JSON.stringify(trace.snapshot(), null, 2),
      );
      await trace.close().catch(() => {});
    }
    if (process.env.WEBCG_LATENCY_REQUEST_TRACE === "1") {
      const trace = await fetch(`${controlApiOrigin}/latency-request-trace`, {
        signal: AbortSignal.timeout(5000),
      }).then((r) => {
        assert(r.ok);
        return r.json();
      });
      await writeFile(
        `${out}/server-requests.json`,
        JSON.stringify(trace, null, 2),
      );
    }
  } finally {
    await Promise.all([outputBrowser?.close(), browser.close()]);
  }
}
