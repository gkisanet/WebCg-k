import { get } from "node:http";
import { afterEach, expect, it, vi } from "vitest";
import { createWorkflowOutputLink } from "../../apps/mcp/src/workflow-output-link";

const close: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of close.splice(0)) await stop();
});

it("issues a short-lived bootstrap only on a valid link open and reuses it for concurrent requests", async () => {
  let waiting = true;
  const bootstrap = vi.fn(async () => ({
    bootstrapToken: "fixture-bootstrap",
    expiresAtMs: Date.now() + 60000,
  }));
  const link = await createWorkflowOutputLink({
    rendererOrigin: "http://127.0.0.1:5277",
    waiting: async () => waiting,
    bootstrap,
  });
  close.push(link.close);
  expect(bootstrap).not.toHaveBeenCalled();
  expect((await fetch(link.url, { method: "HEAD" })).status).toBe(405);
  expect((await fetch(`${link.url}-wrong`)).status).toBe(404);
  const foreignHost = await new Promise<number | undefined>(
    (resolve, reject) => {
      get(link.url, { headers: { host: "foreign.example" } }, (response) => {
        response.resume();
        resolve(response.statusCode);
      }).once("error", reject);
    },
  );
  expect(foreignHost).toBe(404);
  expect(bootstrap).not.toHaveBeenCalled();
  const replies = await Promise.all([
    fetch(link.url, { redirect: "manual" }),
    fetch(link.url, { redirect: "manual" }),
  ]);
  expect(bootstrap).toHaveBeenCalledTimes(1);
  for (const response of replies) {
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "http://127.0.0.1:5277/?mode=rehearsal#bootstrap=fixture-bootstrap",
    );
    expect(response.headers.get("cache-control")).toBe("no-store");
  }
  waiting = false;
  expect((await fetch(link.url, { redirect: "manual" })).status).toBe(410);
  expect(bootstrap).toHaveBeenCalledTimes(1);
});

it("returns a bounded failure without exposing upstream credentials", async () => {
  const link = await createWorkflowOutputLink({
    rendererOrigin: "http://127.0.0.1:5277",
    waiting: async () => true,
    bootstrap: async () => {
      throw new Error("private upstream token");
    },
  });
  close.push(link.close);
  const response = await fetch(link.url);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("private upstream token");
});
