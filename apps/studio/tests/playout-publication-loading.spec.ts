import { performance } from "node:perf_hooks";
import { expect, type Page, type Route, test } from "@playwright/test";
import {
  buildPlayoutProjectSourceReview,
  createPlayoutSequence,
  playoutLayoutSchema,
} from "@webcg/contracts";
import { htmlTransitionFixture } from "../../../tests/v2/fixtures/html-transitions";
import { nativeMotionSessionFixture } from "../../../tests/v2/fixtures/native-motion-session";

type Kind = "scene" | "html";
function publications(kind: Kind) {
  const html = htmlTransitionFixture();
  const native = nativeMotionSessionFixture();
  const project = kind === "html" ? html.project : native.project;
  const fast = kind === "html" ? html.publication : native.staticPublication;
  const slow = structuredClone(fast);
  if ("definition" in slow) slow.definition.id = "slow-publication";
  else slow.id = "slow-publication";
  const usage = structuredClone(project.source.items[0]);
  if (!usage) throw Error("Missing publication fixture usage");
  const other = structuredClone(usage);
  other.id = "other-item";
  if ("instance" in other)
    other.instance.definitionRef = { id: "slow-publication", revision: 1 };
  else if ("ref" in other) other.ref = { id: "slow-publication", revision: 1 };
  else throw Error("Unexpected fixture section");
  let id = 0;
  const sequence = (item: typeof usage, title: string) =>
    createPlayoutSequence(
      [item],
      playoutLayoutSchema.parse({}),
      () => `loading-${++id}`,
      kind === "html" ? () => html.publication.document.steps : undefined,
      title,
    );
  // The slow publication belongs to another sequence, not the selected PVW
  // composition or its standby block. It must still be fetched eventually.
  project.sequences = [
    sequence(usage, "선택 시퀀스"),
    sequence(other, "다른 시퀀스"),
  ];
  project.source.items = [usage, other];
  return { project, fast, slow };
}

async function workspace(
  page: Page,
  kind: Kind,
  slowReply: (
    route: Route,
    value: ReturnType<typeof publications>["slow"],
  ) => Promise<void>,
  changeFast?: (value: ReturnType<typeof publications>["fast"]) => void,
  fastReply?: (
    route: Route,
    value: ReturnType<typeof publications>["fast"],
  ) => Promise<void>,
) {
  const { project, fast, slow } = publications(kind);
  const first = project.sequences[0];
  if (!first) throw Error("Missing selected sequence");
  changeFast?.(fast);
  const source = buildPlayoutProjectSourceReview(
    project,
    {
      workspaceId: project.workspaceId,
      cuesheetId: project.source.cuesheetId,
      revision: project.source.revision,
      items: project.source.items,
    },
    first.id,
  );
  const errors: string[] = [];
  const writes: string[] = [];
  const requests: string[] = [];
  let fastResponseAt = 0;
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript((project) => {
    window.playoutWorkspaceFixture = { project, canEdit: true, eligible: true };
  }, project);
  await page.route("**/workspace-api/**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && !path.endsWith("/presence"))
      writes.push(path);
    if (/\/(?:html-)?publications\//.test(path)) {
      requests.push(path);
      if (path.includes("/slow-publication/")) return slowReply(route, slow);
      if (fastReply) await fastReply(route, fast);
      else await route.fulfill({ json: fast });
      fastResponseAt = performance.now();
      return;
    }
    if (path.endsWith("/presence"))
      return route.fulfill({
        json: { serverNowMs: Date.now(), participants: [] },
      });
    if (path.endsWith("/source-review"))
      return route.fulfill({
        json: {
          review: source,
          token: "a".repeat(64),
          output: {
            blockIds: [],
            confirmed: false,
            serverNowMs: Date.now(),
            lastConfirmedAtMs: null,
          },
        },
      });
    if (path.endsWith("/playout-observations"))
      return route.fulfill({
        json: {
          workspaceId: project.workspaceId,
          outlet: project.outlet,
          serverNowMs: Date.now(),
          items: [],
          nextCursor: null,
        },
      });
    if (path.endsWith("/history"))
      return route.fulfill({ json: { items: [] } });
    if (path.endsWith("/program-output"))
      return route.fulfill({ json: { connections: [] } });
    if (path.endsWith("/controllers"))
      return route.fulfill({ json: { controllers: [] } });
    if (path.endsWith("/sessions"))
      return route.fulfill({ json: { sessions: [], serverNowMs: Date.now() } });
    if (path.endsWith(`/playout-projects/${project.id}`))
      return route.fulfill({
        json: { project, currentSourceRevision: project.source.revision },
      });
    return route.fulfill({
      status: 404,
      json: { error: { code: "not_found" } },
    });
  });
  await page.route("**/playout-workspace-fixture/", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><html lang="ko"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/playout-workspace.tsx"></script></body></html>',
    }),
  );
  await page.goto("/playout-workspace-fixture/");
  const preview = page.getByRole("img", {
    name: "프로젝트 PVW 합성 미리보기",
    exact: true,
  });
  await expect(preview).toBeVisible();
  await page
    .getByRole("button", { name: "미리보기 다음 위치", exact: true })
    .click();
  await expect(page.locator('.playout-block[data-pvw="true"]')).toHaveCount(1);
  return {
    preview,
    errors,
    writes,
    requests,
    fastResponseAt: () => fastResponseAt,
  };
}

async function retryPublications(page: Page) {
  await page
    .getByRole("alert")
    .filter({ hasText: /게시본 조회:/ })
    .getByRole("button", { name: "다시 확인", exact: true })
    .click();
}

for (const kind of ["scene", "html"] as const) {
  test(`${kind}: selected PVW is ready while another publication is still pending`, async ({
    page,
  }, info) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let slowStarted = false;
    let slowFinished = false;
    const fixture = await workspace(page, kind, async (route, value) => {
      slowStarted = true;
      await gate;
      await route.fulfill({ json: value });
      slowFinished = true;
    });
    try {
      await expect.poll(() => slowStarted).toBe(true);
      await expect.poll(fixture.fastResponseAt).toBeGreaterThan(0);
      await expect(fixture.preview).toHaveAttribute("data-status", "ready");
      const selectedReadyMsAfterFastResponse = Math.round(
        performance.now() - fixture.fastResponseAt(),
      );
      expect(slowFinished).toBe(false);
      await info.attach("publication-order", {
        body: JSON.stringify({
          kind,
          selectedReadyMsAfterFastResponse,
          slowFinishedAtSelectedReady: slowFinished,
        }),
        contentType: "application/json",
      });
      console.log(
        JSON.stringify({
          kind,
          selectedReadyMsAfterFastResponse,
          slowFinishedAtSelectedReady: slowFinished,
        }),
      );
    } finally {
      release();
      await expect.poll(() => slowFinished).toBe(true);
    }
    await expect(fixture.preview).toHaveAttribute("data-status", "ready");
    expect(fixture.requests).toHaveLength(2);
    expect(fixture.errors).toEqual([]);
    expect(fixture.writes).toEqual([]);
  });

  test(`${kind}: unrelated publication failure preserves selected PVW and retries`, async ({
    page,
  }) => {
    let fail = true;
    const fixture = await workspace(page, kind, async (route, value) => {
      await route.fulfill(
        fail
          ? {
              status: 503,
              json: { error: { code: "temporarily_unavailable" } },
            }
          : { json: value },
      );
    });
    await expect(page.getByText(/^게시본 조회:/)).toBeVisible();
    await expect(fixture.preview).toHaveAttribute("data-status", "ready");
    fail = false;
    await retryPublications(page);
    await expect.poll(() => fixture.requests.length).toBe(4);
    await expect(page.getByText(/^게시본 조회:/)).toHaveCount(0);
    await expect(fixture.preview).toHaveAttribute("data-status", "ready");
    expect(fixture.errors).toEqual([]);
    expect(fixture.writes).toEqual([]);
  });

  for (const field of ["workspace", "id", "revision"] as const) {
    test(`${kind}: rejects a publication with mismatched ${field}`, async ({
      page,
    }) => {
      const fixture = await workspace(
        page,
        kind,
        (route, value) => route.fulfill({ json: value }),
        (value) => {
          if (field === "workspace") value.workspaceId = "another-workspace";
          else {
            const ref = "definition" in value ? value.definition : value;
            if (field === "id") ref.id = "another-publication";
            else ref.revision++;
          }
        },
      );
      await expect(page.getByText(/^게시본 조회:/)).toBeVisible();
      await expect(fixture.preview).toHaveAttribute("data-status", "waiting");
      expect(fixture.requests).toHaveLength(2);
      expect(fixture.errors).toEqual([]);
      expect(fixture.writes).toEqual([]);
    });
  }

  test(`${kind}: retry aborts the previous load and ignores its late response`, async ({
    page,
  }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let slowRequests = 0;
    let lateFinished = false;
    let restoreFast!: () => void;
    const aborted: string[] = [];
    page.on("requestfailed", (request) => {
      if (request.url().includes("/slow-publication/"))
        aborted.push(request.url());
    });
    const fixture = await workspace(
      page,
      kind,
      async (route, value) => {
        slowRequests++;
        if (slowRequests === 1) {
          await gate;
          // A retired request must not introduce this error after the retry succeeds.
          await route.fulfill({
            json: { ...value, workspaceId: "retired-workspace" },
          });
          lateFinished = true;
        } else await route.fulfill({ json: value });
      },
      (value) => {
        const workspaceId = value.workspaceId;
        restoreFast = () => {
          value.workspaceId = workspaceId;
        };
        value.workspaceId = "invalid-first-response";
      },
    );
    try {
      await expect.poll(() => slowRequests).toBe(1);
      await expect(page.getByText(/^게시본 조회:/)).toBeVisible();
      restoreFast();
      await retryPublications(page);
      await expect.poll(() => slowRequests).toBe(2);
      await expect.poll(() => aborted.length).toBe(1);
      await expect(fixture.preview).toHaveAttribute("data-status", "ready");
    } finally {
      release();
      await expect.poll(() => lateFinished).toBe(true);
    }
    await expect(page.getByText(/^게시본 조회:/)).toHaveCount(0);
    await expect(fixture.preview).toHaveAttribute("data-status", "ready");
    expect(fixture.errors).toEqual([]);
    expect(fixture.writes).toEqual([]);
  });

  for (const failure of ["403", "mismatched response"] as const) {
    test(`${kind}: retry ${failure} removes the old publication without blocking another`, async ({
      page,
    }) => {
      let retried = false;
      const fixture = await workspace(
        page,
        kind,
        async (route, value) => {
          await route.fulfill(
            retried
              ? { json: value }
              : {
                  status: 503,
                  json: { error: { code: "temporarily_unavailable" } },
                },
          );
        },
        undefined,
        async (route, value) => {
          if (!retried) return route.fulfill({ json: value });
          await route.fulfill(
            failure === "403"
              ? { status: 403, json: { error: { code: "forbidden" } } }
              : { json: { ...value, workspaceId: "another-workspace" } },
          );
        },
      );
      await expect(page.getByText(/^게시본 조회:/)).toBeVisible();
      await expect(fixture.preview).toHaveAttribute("data-status", "ready");
      retried = true;
      await retryPublications(page);
      await expect.poll(() => fixture.requests.length).toBe(4);
      await expect(fixture.preview).toHaveAttribute("data-status", "waiting");
      await expect(page.getByText(/^게시본 조회:/)).toBeVisible();
      await page.getByRole("tab", { name: "다른 시퀀스", exact: true }).click();
      await page
        .getByRole("button", { name: "미리보기 다음 위치", exact: true })
        .click();
      await expect(page.locator('.playout-block[data-pvw="true"]')).toHaveCount(
        1,
      );
      await expect(fixture.preview).toHaveAttribute("data-status", "ready");
      // Switching back must not recover a cached render of the rejected value.
      await page.getByRole("tab", { name: "선택 시퀀스", exact: true }).click();
      await page
        .getByRole("button", { name: "미리보기 다음 위치", exact: true })
        .click();
      await expect(page.locator('.playout-block[data-pvw="true"]')).toHaveCount(
        1,
      );
      await expect(fixture.preview).toHaveAttribute("data-status", "waiting");
      expect(fixture.errors).toEqual([]);
      expect(fixture.writes).toEqual([]);
    });
  }
}
