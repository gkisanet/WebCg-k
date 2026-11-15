/** Test-only clocks and network evidence; never retains query strings or credentials. */
import type { Page } from "@playwright/test";

export type ProbeRequest = {
  path: string;
  start: number;
  end: number;
  startMonotonic: number;
  endMonotonic: number;
  status: number;
  timingId: string | null;
  serverTiming: string | null;
};
export type LatencyProbe = {
  timeOrigin: number;
  keyAt: number;
  keyMonotonic: number;
  firstChangeAt: number;
  firstChangeMonotonic: number;
  completeAt: number;
  completeMonotonic: number;
  localFirstChangeAt: number;
  localFirstChangeMonotonic: number;
  localStartedAt: number;
  localStartedObservedMonotonic: number;
  watch: boolean;
  generation: number;
  requests: ProbeRequest[];
  longTasks: { start: number; monotonic: number; duration: number }[];
  clocks: { wall: number; monotonic: number }[];
  resources: Record<string, unknown>[];
};

// Passed to addInitScript: all runtime dependencies must live inside this function.
export function installLatencyProbe() {
  Reflect.set(window, "__name", new Function("value", "return value"));
  const probe: LatencyProbe = {
    timeOrigin: performance.timeOrigin,
    keyAt: 0,
    keyMonotonic: 0,
    firstChangeAt: 0,
    firstChangeMonotonic: 0,
    completeAt: 0,
    completeMonotonic: 0,
    localFirstChangeAt: 0,
    localFirstChangeMonotonic: 0,
    localStartedAt: 0,
    localStartedObservedMonotonic: 0,
    watch: false,
    generation: 0,
    requests: [],
    longTasks: [],
    clocks: [],
    resources: [],
  };
  Reflect.set(window, "latencyProbe", probe);
  const clock = () => {
    probe.clocks.push({ wall: Date.now(), monotonic: performance.now() });
    if (probe.clocks.length > 256) probe.clocks.shift();
  };
  clock();
  setInterval(clock, 50);
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      probe.longTasks.push({
        start: performance.timeOrigin + e.startTime,
        monotonic: e.startTime,
        duration: e.duration,
      });
      if (probe.longTasks.length > 256) probe.longTasks.shift();
    }
  }).observe({ type: "longtask", buffered: true });
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      const e = entry as PerformanceResourceTiming;
      const path = new URL(e.name, location.href).pathname;
      if (!path.startsWith("/api/v2/")) continue;
      probe.resources.push({
        path,
        initiatorType: e.initiatorType,
        startTime: e.startTime,
        duration: e.duration,
        fetchStart: e.fetchStart,
        domainLookupStart: e.domainLookupStart,
        domainLookupEnd: e.domainLookupEnd,
        connectStart: e.connectStart,
        connectEnd: e.connectEnd,
        requestStart: e.requestStart,
        responseStart: e.responseStart,
        responseEnd: e.responseEnd,
        transferSize: e.transferSize,
        serverTiming: e.serverTiming.map(({ name, duration }) => ({
          name,
          duration,
        })),
      });
      if (probe.resources.length > 256) probe.resources.shift();
    }
  }).observe({ type: "resource", buffered: true });
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.code === "Space") {
        probe.keyAt = Date.now();
        probe.keyMonotonic = performance.now();
      }
    },
    true,
  );
  new MutationObserver((changes) => {
    for (const change of changes) {
      const node = change.target as HTMLElement;
      if (
        node.matches(".playout-local-pgm > canvas") &&
        node.dataset.localStartedAt
      ) {
        probe.localStartedAt = Number(node.dataset.localStartedAt);
        probe.localStartedObservedMonotonic = performance.now();
      }
    }
  }).observe(document, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-local-started-at"],
  });
  const fetcher = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const start = Date.now(),
      startMonotonic = performance.now();
    const response = await fetcher(...args);
    const end = Date.now(),
      endMonotonic = performance.now();
    const path = new URL(
      typeof args[0] === "string"
        ? args[0]
        : args[0] instanceof URL
          ? args[0].href
          : args[0].url,
      location.href,
    ).pathname;
    if (path.startsWith("/api/v2/")) {
      probe.requests.push({
        path,
        start,
        end,
        startMonotonic,
        endMonotonic,
        status: response.status,
        timingId: response.headers.get("x-webcg-timing-id"),
        serverTiming: response.headers.get("server-timing"),
      });
      if (probe.requests.length > 1000) probe.requests.shift();
    }
    return response;
  };
}

export type ClockCalibration = {
  offsetMs: number;
  uncertaintyMs: number;
  pageMonotonic: number;
  coordinatorMonotonic: number;
  pageWall: number;
};

/** Midpoint of the lowest RTT; origins from different processes are never subtracted directly. */
export async function calibrateClock(page: Page): Promise<ClockCalibration> {
  const attempts: ClockCalibration[] = [];
  for (let i = 0; i < 7; i++) {
    const before = performance.now();
    const remote = await page.evaluate(() => ({
      wall: Date.now(),
      monotonic: performance.now(),
    }));
    const after = performance.now();
    const midpoint = (before + after) / 2;
    attempts.push({
      offsetMs: midpoint - remote.monotonic,
      uncertaintyMs: (after - before) / 2,
      pageMonotonic: remote.monotonic,
      coordinatorMonotonic: midpoint,
      pageWall: remote.wall,
    });
  }
  return attempts.sort(
    (a, b) => a.uncertaintyMs - b.uncertaintyMs,
  )[0] as ClockCalibration;
}

export function monotonicLatency(
  input: LatencyProbe,
  frame: LatencyProbe,
  clocks: { input: ClockCalibration; output: ClockCalibration },
) {
  const command = input.requests.find((r) => r.path.endsWith("/commands"));
  const started = frame.requests.find((r) => r.path.endsWith("/started"));
  if (!command || !started) throw Error("Missing measured requests");
  const originDelta = clocks.output.offsetMs - clocks.input.offsetMs;
  const outputSinceKey = (value: number) =>
    value + originDelta - input.keyMonotonic;
  const wallMinusMonotonicFirstStyleMs =
    frame.firstChangeAt -
    input.keyAt -
    outputSinceKey(frame.firstChangeMonotonic);
  const wallMinusMonotonicCompletionMs =
    frame.completeAt - input.keyAt - outputSinceKey(frame.completeMonotonic);
  return {
    inputToLocalPgmMs: input.localFirstChangeMonotonic - input.keyMonotonic,
    inputToLocalActivationObservedMs:
      input.localStartedObservedMonotonic - input.keyMonotonic,
    inputToCommandRequestMs: command.startMonotonic - input.keyMonotonic,
    commandRoundTripMs: command.endMonotonic - command.startMonotonic,
    inputToFirstStyleFrameMs: outputSinceKey(frame.firstChangeMonotonic),
    inputToTransitionCompleteMs: outputSinceKey(frame.completeMonotonic),
    inputToStartedReportMs: outputSinceKey(started.startMonotonic),
    startedReportRoundTripMs: started.endMonotonic - started.startMonotonic,
    startedReceiptBeforeCompleteMs:
      frame.completeMonotonic - started.endMonotonic,
    crossPageUncertaintyMs:
      clocks.input.uncertaintyMs + clocks.output.uncertaintyMs,
    wallMinusMonotonicFirstStyleMs,
    wallMinusMonotonicCompletionMs,
    inputWallClockDriftMs:
      command.end -
      command.start -
      (command.endMonotonic - command.startMonotonic),
    outputWallClockDriftMs:
      frame.completeAt -
      frame.firstChangeAt -
      (frame.completeMonotonic - frame.firstChangeMonotonic),
  };
}

/** CDP timestamps stay in their own monotonic domain; join fetch/server records by timingId. */
export async function captureNetwork(page: Page) {
  const client = await page.context().newCDPSession(page);
  const pending = new Map<string, Record<string, unknown>>();
  const rows: Record<string, unknown>[] = [];
  let dropped = 0;
  client.on("Network.requestWillBeSent", (event) => {
    const path = new URL(event.request.url).pathname;
    if (!path.startsWith("/api/v2/")) return;
    const row = {
      path,
      method: event.request.method,
      start: event.timestamp,
      wall: event.wallTime,
      coordinator: performance.now(),
    };
    pending.set(event.requestId, row);
    rows.push(row);
    if (rows.length > 8192) {
      rows.shift();
      dropped++;
    }
  });
  client.on("Network.responseReceived", (event) => {
    const row = pending.get(event.requestId);
    if (!row) return;
    const headers = Object.fromEntries(
      Object.entries(event.response.headers).map(([k, v]) => [
        k.toLowerCase(),
        v,
      ]),
    );
    Object.assign(row, {
      response: event.timestamp,
      status: event.response.status,
      timing: event.response.timing,
      timingId: headers["x-webcg-timing-id"],
      serverTiming: headers["server-timing"],
      responseCoordinator: performance.now(),
    });
  });
  client.on("Network.loadingFinished", (event) => {
    const row = pending.get(event.requestId);
    if (row)
      Object.assign(row, {
        finished: event.timestamp,
        bytes: event.encodedDataLength,
        finishedCoordinator: performance.now(),
      });
    pending.delete(event.requestId);
  });
  client.on("Network.loadingFailed", (event) => {
    const row = pending.get(event.requestId);
    if (row)
      Object.assign(row, { failed: event.timestamp, canceled: event.canceled });
    pending.delete(event.requestId);
  });
  await client.send("Network.enable");
  return {
    snapshot: () => ({
      clock: "cdp-monotonic-seconds",
      dropped,
      requests: structuredClone(rows),
    }),
    close: () => client.detach(),
  };
}
