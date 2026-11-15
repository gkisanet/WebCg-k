import { expect, test } from "@playwright/test";
import { cuesheetPreparationSchema } from "@webcg/contracts";

for (const width of [1440, 390]) {
  test(`preparation issue opens the hidden section detail at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 1000 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const cue = {
      schemaVersion: 1,
      workspaceId: "recovery-space",
      id: "recovery-cue",
      title: "회복 경로 점검",
      revision: 1,
      programId: null,
      airDate: null,
    };
    const items = ["first", "second"].map((id) => ({
      schemaVersion: 1,
      kind: "section",
      workspaceId: cue.workspaceId,
      cuesheetId: cue.id,
      id,
      revision: 1,
      title: id === "first" ? "첫 섹션" : "확인할 섹션",
      parentId: null,
    }));
    const preparation = cuesheetPreparationSchema.parse({
      workspaceId: cue.workspaceId,
      actorId: "recovery-editor",
      cue,
      items,
      stamp: "a".repeat(64),
      canUseAssets: false,
      tasks: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          title: "확인할 디자인 요청",
          sectionId: "second",
          entryId: null,
          status: "requested",
          revision: 1,
          needsReview: false,
          appliedItemIds: [],
        },
      ],
    });
    await page.addInitScript(() =>
      localStorage.setItem(
        'webcg:preferences:v1:cuesheet:["recovery-editor","recovery-space"]',
        JSON.stringify({
          version: 1,
          value: {
            hideLibrary: true,
            hideDetail: true,
            libraryWidth: 240,
            detailWidth: 420,
          },
        }),
      ),
    );
    await page.route("**/cue-recovery-api/**", (route) => {
      const path = new URL(route.request().url()).pathname;
      if (path.endsWith("/preparation"))
        return route.fulfill({ json: preparation });
      if (path.endsWith("/workflow"))
        return route.fulfill({ json: { sections: [], cuesheetRevision: 1 } });
      if (path.endsWith("/playout-status"))
        return route.fulfill({
          json: {
            workspaceId: cue.workspaceId,
            cuesheetId: cue.id,
            cuesheetRevision: 1,
            serverNowMs: Date.now(),
            sessions: [],
            nextCursor: null,
          },
        });
      if (path.endsWith(`/${cue.id}`))
        return route.fulfill({ json: { cuesheet: cue, items } });
      if (path.endsWith("/tasks"))
        return route.fulfill({
          json: {
            workspaceId: cue.workspaceId,
            actorId: "recovery-editor",
            items: [],
            nextCursor: null,
            canDesign: true,
          },
        });
      return route.fulfill({ json: { items: [], nextCursor: null } });
    });
    await page.route("**/cuesheets/recovery-cue", (route) =>
      route.request().isNavigationRequest()
        ? route.fulfill({
            contentType: "text/html",
            body: '<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/tests/fixtures/cuesheet-recovery.tsx"></script></body></html>',
          })
        : route.fallback(),
    );
    await page.goto("/cuesheets/recovery-cue");
    const readiness = page.getByLabel("그래픽 준비 상태", { exact: true });
    await readiness.locator("summary").click();
    const issue = readiness.getByRole("button", { name: /확인할 디자인 요청/ });
    await expect(issue).toBeVisible();
    await expect(page.getByLabel("섹션 이름", { exact: true })).toBeHidden();
    await issue.click();
    await expect(page.getByLabel("섹션 이름", { exact: true })).toBeVisible();
    await expect(page.getByLabel("섹션 이름", { exact: true })).toHaveValue(
      "확인할 섹션",
    );
    await expect(page).toHaveURL(/selection=second/);
    expect(errors).toEqual([]);
  });
}
