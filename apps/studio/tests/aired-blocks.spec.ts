import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  type PlayoutExecutionSession,
  playoutOutputSnapshotKey,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";

test("persisted aired history survives OUT and reload, resets across windows, and isolates output modes", async ({
  page,
  context,
}) => {
  const f = htmlTransitionFixture();
  const identity = {
    workspaceId: f.project.workspaceId,
    projectId: f.project.id,
    sessionId: "history-session",
    runId: "run",
    outputId: "output",
    kind: "rehearsal" as const,
    profile: "hd" as const,
    bindingRevision: 1,
  };
  const session = { identity, progress: 2 } as PlayoutExecutionSession;
  const serverSession = structuredClone(session);
  await context.route("**/aired-state", (route) =>
    route.fulfill({ json: serverSession }),
  );
  await context.addInitScript(
    (value) => {
      window.airedFixture = value;
    },
    { session, blockId: f.block.id },
  );
  const requests: string[] = [];
  let unavailable = true;
  await context.route("**/aired-api/**", (route) => {
    const url = new URL(route.request().url());
    requests.push(url.search);
    if (unavailable)
      return route.fulfill({ status: 503, json: { error: "unavailable" } });
    const other = url.pathname.includes("other-session");
    const through = Number(url.searchParams.get("throughSequence"));
    const older = url.searchParams.has("beforeSequence");
    const sequence = older ? 1 : through;
    const snapshot = older || through === 4 ? f.snapshot : f.blank;
    const command = {
      id: `command-${sequence}`,
      sequence,
      actorId: "editor",
      controllerId: "controller",
      epoch: 1,
      authorityRevision: 1,
      action: { kind: "cut" },
      status: "applied",
      acceptedAtMs: 1,
      expiresAtMs: 1000,
      appliedAtMs: 2,
      readyAtMs: 1,
      applyUntilMs: 1000,
      failedAtMs: null,
      reason: null,
      rendererBootId: "boot",
      rendererGeneration: 1,
      snapshot,
      snapshotHash: createHash("sha256")
        .update(playoutOutputSnapshotKey(snapshot))
        .digest("hex"),
    };
    return route.fulfill({
      json: {
        identity: other
          ? { ...identity, sessionId: "other-session", kind: "live" }
          : identity,
        sessionRevision: 3,
        latestCommandSequence: through,
        lastConfirmedCommandSequence: through,
        serverNowMs: 10,
        throughSequence: through,
        commands: other ? [] : [command],
        nextBeforeSequence: !other && !older && through === 2 ? 2 : null,
      },
    });
  });
  await context.route("**/aired-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html><body><div id="root"></div><script type="module" src="/tests/fixtures/aired-blocks.tsx"></script></body></html>',
    }),
  );
  await page.goto("/aired-fixture/");
  const label = page.getByLabel("송출 상태", { exact: true });
  await expect(label).toHaveText("이력 확인 중");
  unavailable = false;
  await expect(label).toHaveText("송출 완료", { timeout: 10000 });
  expect(requests.some((q) => q.includes("beforeSequence=2"))).toBe(true);
  requests.length = 0;
  await page.getByRole("button", { name: "다음 명령 완료" }).click();
  await expect(label).toHaveText("송출 완료");
  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toContain("throughSequence=3");
  await page.reload();
  await expect(label).toHaveText("송출 완료");
  // A confirmed reset is durable on the server, not a local clear of gray blocks.
  serverSession.progress = 3;
  serverSession.rehearsalStartSequence = 3;
  await page.getByRole("button", { name: "서버 상태 다시 읽기" }).click();
  await expect(label).toHaveText("미송출");
  await page.reload();
  await expect(label).toHaveText("미송출");
  const otherWindow = await context.newPage();
  await otherWindow.goto("/aired-fixture/");
  await expect(otherWindow.getByLabel("송출 상태", { exact: true })).toHaveText(
    "미송출",
  );
  // The same graphic can be marked aired again in the new rehearsal.
  serverSession.progress = 4;
  await page.getByRole("button", { name: "서버 상태 다시 읽기" }).click();
  await expect(label).toHaveText("송출 완료");
  await otherWindow.close();
  await page.getByRole("button", { name: "본방 전환" }).click();
  await expect(label).toHaveText("미송출");
});
