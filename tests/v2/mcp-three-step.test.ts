import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalJson, htmlDocumentSchema } from "@webcg/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WebCgApi } from "../../apps/mcp/src/api-client";
import { parseConfig } from "../../apps/mcp/src/config";
import {
  namedGridArea,
  threeStepDocument,
  threeStepInput,
  threeStepPlan,
} from "../../apps/mcp/src/three-step-prepare";
import {
  threeStepWorkflow,
  writeWorkflowState,
} from "../../apps/mcp/src/three-step-workflow";
import { createHtmlDocument } from "../../apps/studio/src/features/html-editor/html-graphic-document";

vi.mock("node:child_process", () => ({ spawn: vi.fn() }));

const config = parseConfig({
  apiOrigin: "http://127.0.0.1:4280",
  allowLocalHttp: true,
  credentialFile: "/tmp/test-token",
  workspaceIds: ["w"],
  workflowRendererOrigin: "http://127.0.0.1:5277",
});
const input = threeStepInput.parse({
  workspaceId: "w",
  workflowId: "32bc1424-a3f5-4c14-8b2a-4b51d505bc81",
  gridName: "그리드",
  areaName: "1행 1열",
  steps: ["하나", "둘", "셋"],
});
const required = [
  "draft.read",
  "draft.edit",
  "graphic.publish",
  "cuesheet.edit",
  "playout.edit",
  "playout.rehearse",
];
const credential = async () => ({
  version: 1 as const,
  apiOrigin: config.apiOrigin,
  actorId: "actor",
  accessToken: "test",
  expiresAt: Date.now() + 60000,
});
const cleanup: string[] = [];
afterEach(async () => {
  vi.mocked(spawn).mockReset();
  for (const path of cleanup.splice(0))
    await rm(path, { recursive: true, force: true });
});
function apiFor(
  pages: { id: string; title: string }[][],
  capabilities = required,
  credentialFile = config.credentialFile,
  pagedContext = false,
) {
  const summary = (g: { id: string; title: string }) => ({
    ...g,
    workspaceId: "w",
    revision: 1,
    kind: "grid",
    width: 1920,
    height: 1080,
    updatedAt: "2026-10-21T00:00:00Z",
  });
  const fetcher = vi.fn<typeof fetch>(async (url, init) => {
    expect(init?.method).toBe("GET");
    const u = new URL(String(url));
    if (u.pathname === "/api/v2/session")
      return Response.json({
        actorId: "actor",
        workspaces:
          pagedContext && !u.searchParams.has("after")
            ? []
            : [{ id: "w", capabilities }],
        nextCursor:
          pagedContext && !u.searchParams.has("after") ? "scope-2" : null,
      });
    if (u.pathname.endsWith("/grid")) {
      const page = Number(u.searchParams.get("after") ?? 0);
      return Response.json({
        items: pages[page]?.map(summary) ?? [],
        nextCursor: page < pages.length - 1 ? String(page + 1) : null,
      });
    }
    const id = u.pathname.split("/").at(-1);
    const g = pages.flat().find((g) => g.id === id);
    return Response.json({
      id,
      workspaceId: "w",
      revision: 1,
      value: {
        kind: "grid",
        title: g?.title,
        description: "",
        width: 1920,
        height: 1080,
        columns: 2,
        rows: 1,
        safePercent: 5,
      },
    });
  });
  return {
    api: new WebCgApi({ ...config, credentialFile }, fetcher, credential),
    fetcher,
  };
}

describe("one-tool three-step workflow", () => {
  it("finds an exact grid name across pages and preserves only the named area", async () => {
    const { api } = apiFor([
      [{ id: "other", title: "다른" }],
      [{ id: "target", title: "그리드" }],
    ]);
    const result = await namedGridArea(
      api,
      input,
      new AbortController().signal,
    );
    expect(result.gridId).toBe("target");
    expect(result.selectedIds).toEqual(["row-1-column-1"]);
    expect(result.cells).toHaveLength(1);
    expect(result.layout.grid.root.cells).toHaveLength(2);
  });
  it("rejects duplicate names on later pages instead of selecting the first", async () => {
    const { api } = apiFor([
      [{ id: "one", title: "그리드" }],
      [{ id: "two", title: "그리드" }],
    ]);
    await expect(
      namedGridArea(api, input, new AbortController().signal),
    ).rejects.toThrow("grid_name_ambiguous");
  });
  it("rejects missing grid and area names without writes", async () => {
    const { api } = apiFor([[{ id: "one", title: "그리드" }]]);
    await expect(
      namedGridArea(
        api,
        { ...input, gridName: "없음" },
        new AbortController().signal,
      ),
    ).rejects.toThrow("grid_name_not_found");
    await expect(
      namedGridArea(
        api,
        { ...input, areaName: "없음" },
        new AbortController().signal,
      ),
    ).rejects.toThrow("area_name_not_found");
  });
  it("creates three content steps, three complete cycles, and a real OUT before every repeat", () => {
    const plan = threeStepPlan("block", 1.25);
    expect(plan.map((e) => e.action)).toEqual(
      Array.from({ length: 3 }, () => ["take", "next", "next", "out"]).flat(),
    );
    expect(plan.map((e) => e.delayMs)).toEqual(
      Array.from({ length: 3 }, () => [0, 1250, 1250, 1250]).flat(),
    );
    expect(new Set(plan.map((e) => e.id)).size).toBe(12);
    const attack = "<img src=x onerror=alert(1)>";
    const doc = threeStepDocument(
      htmlDocumentSchema.parse(createHtmlDocument()).layout,
      { ...input, steps: [attack, "둘", "셋"] },
    );
    expect(doc.steps.map((s) => s.id)).toEqual(["step-1", "step-2", "step-3"]);
    expect(doc.values.text1).toBe(attack);
    expect(doc.html + doc.js + doc.css).not.toContain(attack);
    expect(doc.html).toContain('data-step="step-3"');
    expect(
      threeStepInput.safeParse({ ...input, steps: ["하나", "둘"] }).success,
    ).toBe(false);
    expect(
      threeStepInput.safeParse({ ...input, steps: ["하나", "둘", "셋", "넷"] })
        .success,
    ).toBe(false);
  });
  it.each([
    "http://remote.test",
    "https://127.0.0.1:5277",
    "http://127.0.0.1:5277/path",
    "http://user:pass@127.0.0.1:5277",
  ])("rejects untrusted renderer %s", (workflowRendererOrigin) => {
    expect(() => parseConfig({ ...config, workflowRendererOrigin })).toThrow(
      "invalid_config",
    );
  });
  it("requires operator opt-in and scopes output to the workflow's own project", () => {
    expect(() =>
      new WebCgApi({
        ...config,
        workflowRendererOrigin: undefined,
      }).workflowProject("w", input.workflowId),
    ).toThrow("workflow_rehearsal_not_enabled");
    const scoped = new WebCgApi(config).workflowProject("w", input.workflowId);
    expect(() =>
      scoped.assertRehearsalProject("w", `${input.workflowId}-project`),
    ).not.toThrow();
    expect(() =>
      scoped.assertRehearsalProject("w", "existing-user-project"),
    ).toThrow();
    expect(() =>
      scoped.assertRehearsalProject("other", `${input.workflowId}-project`),
    ).toThrow();
  });
  it("checks current output permissions before creating a job", async () => {
    const root = await mkdtemp(join(tmpdir(), "webcg-three-step-"));
    cleanup.push(root);
    const { api } = apiFor(
      [],
      required.filter((c) => c !== "playout.rehearse"),
      join(root, "token"),
    );
    await expect(
      threeStepWorkflow(api, input, new AbortController().signal),
    ).rejects.toThrow("workflow_permissions_required");
    expect(await readdir(root)).toEqual([]);
  });
  it.each(["completed", "needs_attention"])(
    "reads a durable %s result without reissuing playback and rejects changed input",
    async (status) => {
      const root = await mkdtemp(join(tmpdir(), "webcg-three-step-"));
      cleanup.push(root);
      const { api, fetcher } = apiFor([], required, join(root, "token"), true);
      const dir = `${api.config.credentialFile}.workflows`;
      await mkdir(dir, { mode: 0o700 });
      const identity = createHash("sha256")
        .update(
          canonicalJson([config.apiOrigin, "actor", "w", input.workflowId]),
        )
        .digest("hex");
      const fingerprint = createHash("sha256")
        .update(canonicalJson(input))
        .digest("hex");
      await writeFile(
        join(dir, `${identity}.request.json`),
        JSON.stringify({ fingerprint }),
        { mode: 0o600 },
      );
      const result = {
        status,
        outputEnded: true,
        appliedCommands: 13,
      };
      await writeFile(
        join(dir, `${identity}.state.json`),
        JSON.stringify(result),
        { mode: 0o600 },
      );
      expect(
        await threeStepWorkflow(api, input, new AbortController().signal),
      ).toEqual(result);
      expect(fetcher).toHaveBeenCalledTimes(2);
      expect(spawn).not.toHaveBeenCalled();
      await expect(
        threeStepWorkflow(
          api,
          { ...input, steps: ["변경", "둘", "셋"] },
          new AbortController().signal,
        ),
      ).rejects.toThrow("workflow_id_conflict");
    },
  );
  it("publishes one complete request and starts only one worker under concurrent calls", async () => {
    const root = await mkdtemp(join(tmpdir(), "webcg-three-step-"));
    cleanup.push(root);
    const { api } = apiFor([], required, join(root, "token"));
    vi.mocked(spawn).mockImplementation((_command, args) => {
      const requestPath = (args as string[]).at(-1);
      expect(requestPath).toBeTruthy();
      void (async () => {
        const request = JSON.parse(await readFile(String(requestPath), "utf8"));
        expect(request.input).toEqual(input);
        await writeWorkflowState(request.statePath, {
          status: "completed",
          workflowId: input.workflowId,
          outputEnded: true,
        });
      })();
      return Object.assign(new EventEmitter(), {
        unref: () => undefined,
      }) as unknown as ReturnType<typeof spawn>;
    });
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        threeStepWorkflow(api, input, AbortSignal.timeout(3000)),
      ),
    );
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(results.every((result) => result.status === "completed")).toBe(true);
    expect(
      (await readdir(`${api.config.credentialFile}.workflows`)).some((name) =>
        name.endsWith(".tmp"),
      ),
    ).toBe(false);
  });
});
