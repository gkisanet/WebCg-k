/** Real Chromium validation of request correlation and a controlled wall-clock jump. */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { chromium } from "@playwright/test";
import {
  calibrateClock,
  captureNetwork,
  installLatencyProbe,
  type LatencyProbe,
  monotonicLatency,
} from "./playout-latency-probe";

const server = createServer((request, response) => {
  if (request.url?.startsWith("/api/v2/")) {
    response.writeHead(request.url.includes("commands") ? 202 : 200, {
      "content-type": "application/json",
      "x-webcg-timing-id": "fixture-timing",
      "server-timing": "total;dur=1",
    });
    response.end("{}");
  } else {
    response.writeHead(200, { "content-type": "text/html" });
    response.end("<html><body>Clock probe fixture</body></html>");
  }
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const address = server.address();
assert(address && typeof address === "object");
const origin = `http://127.0.0.1:${address.port}`;
const browsers = [await chromium.launch(), await chromium.launch()];
try {
  const pages = [];
  for (const browser of browsers) {
    const context = await browser.newContext();
    await context.addInitScript(installLatencyProbe);
    const page = await context.newPage();
    await page.goto(origin);
    pages.push(page);
  }
  const [input, output] = pages;
  assert(input && output);
  const clocks = {
    input: await calibrateClock(input),
    output: await calibrateClock(output),
  };
  const network = await captureNetwork(input);
  await input.keyboard.press("Space");
  await input.evaluate(async () => {
    await fetch("/api/v2/commands?token=private-token").then((r) => r.json());
  });
  await output.evaluate(async () => {
    const probe = Reflect.get(window, "latencyProbe") as LatencyProbe;
    probe.firstChangeAt = Date.now();
    probe.firstChangeMonotonic = performance.now();
    const realNow = Date.now.bind(Date);
    Date.now = () => realNow() + 2800;
    await fetch("/api/v2/started").then((r) => r.json());
    await new Promise((resolve) => setTimeout(resolve, 50));
    probe.completeAt = Date.now();
    probe.completeMonotonic = performance.now();
  });
  const a = (await input.evaluate(() =>
    Reflect.get(window, "latencyProbe"),
  )) as LatencyProbe;
  const b = (await output.evaluate(() =>
    Reflect.get(window, "latencyProbe"),
  )) as LatencyProbe;
  const timings = monotonicLatency(a, b, clocks);
  assert(Math.abs(timings.outputWallClockDriftMs - 2800) < 2);
  assert(
    Math.abs(
      b.completeAt - a.keyAt - timings.inputToTransitionCompleteMs - 2800,
    ) <
      5 + timings.crossPageUncertaintyMs,
  );
  assert.equal(a.requests[0]?.timingId, "fixture-timing");
  assert.equal(a.requests[0]?.path, "/api/v2/commands");
  assert(a.resources.some((r) => r.path === "/api/v2/commands"));
  const trace = network.snapshot();
  assert(
    trace.requests.some((r) => r.timingId === "fixture-timing" && r.finished),
  );
  assert(!JSON.stringify({ a, b, trace }).includes("private-token"));
  console.log(
    JSON.stringify({
      passed: true,
      independentBrowserClocks: true,
      controlledWallJumpMs: 2800,
      observedDriftMs: timings.outputWallClockDriftMs,
      crossPageUncertaintyMs: timings.crossPageUncertaintyMs,
    }),
  );
  await network.close();
} finally {
  await Promise.all(browsers.map((browser) => browser.close()));
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
