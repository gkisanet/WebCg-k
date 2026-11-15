import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { ProgramDesignVersion } from "@webcg/contracts";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "../../apps/studio/src/components/ui/tooltip";
import { GraphicMappingSurface } from "../../apps/studio/src/features/graphic-editor/GraphicMappingSurface";
import {
  type GraphicDesignCommand,
  GraphicDesignWrite,
  graphicDesignSaveBody,
  graphicDesignSaveResult,
  graphicMappingTheme,
} from "../../apps/studio/src/features/graphic-editor/graphic-mapping";
import {
  type GraphicApi,
  RequestError,
} from "../../apps/studio/src/services/api";

const design: ProgramDesignVersion = {
  id: "theme",
  programId: "program",
  title: "실제 디자인",
  revision: 7,
  publishedRevision: 3,
  mappings: [
    { key: "before", title: "이전", graphicId: "other", revision: 2 },
    {
      key: "headline",
      title: "저장된 용도 이름",
      graphicId: "graphic",
      revision: 4,
      variantId: "compact",
      fieldBindings: Object.fromEntries([
        ["__proto__", "headline"],
        ["constructor", "name"],
      ]),
    },
    {
      key: "after",
      title: "다음",
      graphicId: "different",
      revision: 9,
      variantId: "other-variant",
      fieldBindings: { field: "other-field" },
    },
  ],
  pendingMappings: [
    {
      key: "pending",
      title: "게시 대기",
      graphicId: "pending-graphic",
      revision: null,
    },
  ],
};
const command: GraphicDesignCommand = {
  kind: "link",
  programId: "program",
  themeId: "theme",
  slotId: "headline",
  graphicId: "graphic",
  revision: 5,
};
function result(body: ReturnType<typeof graphicDesignSaveBody>) {
  return {
    design: {
      ...design,
      title: body.title,
      revision: body.expectedRevision + 1,
      mappings: body.mappings,
      pendingMappings: body.pendingMappings,
    },
  };
}
it("changes only the selected role while preserving advanced mappings, publication head and source input", () => {
  const before = structuredClone(design);
  const body = graphicDesignSaveBody(design, command, "현재 프로그램 용도");
  expect(body.expectedRevision).toBe(7);
  expect(body.title).toBe(design.title);
  expect(body.mappings[0]).toEqual(design.mappings[0]);
  expect(body.mappings[2]).toEqual(design.mappings[2]);
  expect(body.pendingMappings).toEqual(design.pendingMappings);
  expect(body.mappings[1]).toEqual({ ...design.mappings[1], revision: 5 });
  expect(
    Object.hasOwn(body.mappings[1]?.fieldBindings ?? {}, "__proto__"),
  ).toBe(true);
  expect(design).toEqual(before);
  expect(design.publishedRevision).toBe(3);
});
it("moves the selected role to next-publication waiting without inventing revision zero or stripping hidden settings", () => {
  const body = graphicDesignSaveBody(
    design,
    { ...command, revision: null },
    "현재 용도",
  );
  expect(body.mappings).toEqual([design.mappings[0], design.mappings[2]]);
  expect(body.pendingMappings).toEqual([
    ...(design.pendingMappings ?? []),
    { ...design.mappings[1], revision: null },
  ]);
  // The server rejects a variant unsupported by pending publishing; the client
  // retains it for explicit review instead of silently changing the graphic.
  expect(body.pendingMappings?.[1]?.variantId).toBe("compact");
});
it("moves a pending role to a fixed publication and preserves its input bindings", () => {
  const input = structuredClone(design);
  const pending = input.pendingMappings?.[0];
  if (!pending) throw new Error("missing_fixture");
  pending.fieldBindings = { headline: "news-text" };
  const body = graphicDesignSaveBody(
    input,
    {
      ...command,
      slotId: "pending",
      graphicId: "pending-graphic",
      revision: 6,
    },
    "다른 표시 이름",
  );
  expect(body.pendingMappings).toEqual([]);
  expect(body.mappings.at(-1)).toEqual({ ...pending, revision: 6 });
  expect(body.mappings.slice(0, 3)).toEqual(input.mappings);
});
it("unlinks exactly the selected graphic role and refuses to delete a role now assigned to another graphic", () => {
  const body = graphicDesignSaveBody(
    design,
    { ...command, kind: "unlink", revision: null },
    "용도",
  );
  expect(body.mappings).toEqual([design.mappings[0], design.mappings[2]]);
  expect(body.pendingMappings).toEqual(design.pendingMappings);
  expect(() =>
    graphicDesignSaveBody(
      design,
      { ...command, kind: "unlink", graphicId: "changed" },
      "용도",
    ),
  ).toThrow("mapping_changed");
});
it("replaces an explicitly selected different graphic while retaining the role title and every other mapping", () => {
  const body = graphicDesignSaveBody(
    design,
    { ...command, graphicId: "replacement", revision: 1 },
    "새 이름",
  );
  expect(body.mappings[1]).toEqual({
    key: "headline",
    title: "저장된 용도 이름",
    graphicId: "replacement",
    revision: 1,
  });
  expect(body.mappings[2]).toEqual(design.mappings[2]);
});
it("rejects wrong design identity and duplicate roles across fixed and waiting maps", () => {
  expect(() =>
    graphicDesignSaveBody(
      design,
      { ...command, programId: "other-workflow" },
      "용도",
    ),
  ).toThrow("wrong_design");
  expect(() =>
    graphicDesignSaveBody(
      {
        ...design,
        pendingMappings: [
          {
            key: "headline",
            title: "중복",
            graphicId: "other",
            revision: null,
          },
        ],
      },
      command,
      "용도",
    ),
  ).toThrow("duplicate_mapping_role");
});
it("projects actual fixed and waiting role keys including own prototype-named IDs", () => {
  const projected = graphicMappingTheme({
    ...design,
    mappings: [
      { key: "__proto__", title: "원형 키", graphicId: "graphic", revision: 4 },
    ],
  });
  expect(Object.hasOwn(projected.bindings, "__proto__")).toBe(true);
  expect(
    Object.getOwnPropertyDescriptor(projected.bindings, "__proto__")?.value,
  ).toEqual({
    graphicId: "graphic",
    revision: 4,
  });
  expect(projected.bindings.pending).toEqual({
    graphicId: "pending-graphic",
    revision: null,
  });
});
it("does not accept a wrong design, stale revision or a receipt for a different selected graphic", () => {
  const body = graphicDesignSaveBody(design, command, "용도");
  const saved = result(body);
  expect(graphicDesignSaveResult(saved, command, 7)).toEqual(saved);
  expect(() =>
    graphicDesignSaveResult(
      { design: { ...saved.design, id: "other" } },
      command,
      7,
    ),
  ).toThrow("wrong_design_response");
  expect(() => graphicDesignSaveResult(saved, command, 8)).toThrow(
    "wrong_design_response",
  );
  expect(() =>
    graphicDesignSaveResult(saved, { ...command, graphicId: "other" }, 7),
  ).toThrow("wrong_mapping_response");
});
it("validates the entire preserved save snapshot while accepting reordered dictionary keys", () => {
  const body = graphicDesignSaveBody(design, command, "용도");
  const saved = result(body);
  const selected = saved.design.mappings[1];
  if (!selected?.fieldBindings) throw new Error("missing_fixture");
  selected.fieldBindings = Object.fromEntries(
    Object.entries(selected.fieldBindings).reverse(),
  );
  expect(graphicDesignSaveResult(saved, command, 7, body)).toEqual(saved);
  expect(() =>
    graphicDesignSaveResult(
      {
        design: {
          ...saved.design,
          mappings: saved.design.mappings.slice(0, 2),
        },
      },
      command,
      7,
      body,
    ),
  ).toThrow("wrong_design_snapshot_response");
});
function setup() {
  const caps = new Set(["draft.read", "draft.edit"]);
  const sent: { path: string; method: string; body: unknown; key?: string }[] =
    [];
  const reads: string[] = [];
  let write = async () =>
    result(graphicDesignSaveBody(design, command, "용도"));
  let lookup: () => Promise<unknown> = async () => ({ status: "unknown" });
  const api: Pick<GraphicApi, "allowed" | "json" | "request"> = {
    allowed: (cap = "draft.read") => caps.has(cap),
    json: async <T>(
      path: string,
      method: string,
      body: unknown,
      key?: string,
    ) => {
      sent.push({ path, method, body: structuredClone(body), key });
      return (await write()) as T;
    },
    request: async <T>(path: string) => {
      reads.push(path);
      return (await lookup()) as T;
    },
  };
  const holder = new GraphicDesignWrite(api);
  return {
    holder,
    caps,
    sent,
    reads,
    write: (next: typeof write) => {
      write = next;
    },
    lookup: (next: typeof lookup) => {
      lookup = next;
    },
  };
}
it("retains the same theme CAS body and key after lost response, unknown receipt, attempted replacement and identical replay", async () => {
  const s = setup();
  s.write(async () => {
    throw new TypeError("lost_response");
  });
  const input = structuredClone(command);
  expect(await s.holder.execute(design, input, "용도")).toBeNull();
  input.themeId = "new-choice";
  expect(
    await s.holder.execute(
      { ...design, revision: 999 },
      { ...command, slotId: "other" },
      "다른 입력",
    ),
  ).toBeNull();
  expect(s.sent).toHaveLength(1);
  expect(s.holder.target).toEqual(command);
  expect(await s.holder.writer.recover()).toBeNull();
  expect(s.reads).toEqual([
    `/operations/program.design.save/${s.sent[0]?.key}`,
  ]);
  expect(s.holder.writer.snapshot().recovery).toBe("retry");
  s.write(async () => result(graphicDesignSaveBody(design, command, "용도")));
  expect(await s.holder.writer.retry()).not.toBeNull();
  expect(s.sent[1]).toEqual(s.sent[0]);
  expect(s.sent[0]?.path).toBe("/programs/program/designs/theme");
  expect(s.sent[0]?.method).toBe("PUT");
  expect(s.holder.target).toBeNull();
});
it("uses draft.edit authority for theme saves and clears certain CAS conflicts for explicit fresh review", async () => {
  const s = setup();
  s.caps.delete("draft.edit");
  expect(await s.holder.execute(design, command, "용도")).toBeNull();
  expect(s.sent).toHaveLength(0);
  s.caps.add("draft.edit");
  s.write(async () => {
    throw new RequestError(409, "revision_conflict");
  });
  expect(await s.holder.execute(design, command, "용도")).toBeNull();
  expect(s.holder.writer.snapshot()).toMatchObject({
    pending: null,
    conflict: true,
  });
  s.caps.delete("draft.read");
  expect(await s.holder.execute(design, command, "용도")).toBeNull();
  expect(s.sent).toHaveLength(1);
});
it("recovers a committed theme receipt without issuing a second mutation", async () => {
  const s = setup();
  s.write(async () => {
    throw new TypeError("lost_response");
  });
  await s.holder.execute(design, command, "용도");
  s.lookup(async () => ({
    status: "committed",
    result: result(graphicDesignSaveBody(design, command, "용도")),
  }));
  expect(await s.holder.writer.recover()).not.toBeNull();
  expect(s.sent).toHaveLength(1);
  expect(s.holder.writer.snapshot().pending).toBeNull();
});

const studioRequire = createRequire(
  new URL("../../apps/studio/package.json", import.meta.url),
);
const { createElement } = studioRequire("react") as typeof import("react");
const { renderToStaticMarkup: renderMarkup } = studioRequire(
  "react-dom/server",
) as typeof import("react-dom/server");
const renderToStaticMarkup = (node: import("react").ReactNode) =>
  renderMarkup(createElement(TooltipProvider, null, node));
const view = {
  graphic: {
    id: "graphic",
    programId: "program",
    publications: [{ revision: 4 }],
  },
  programs: [
    {
      id: "program",
      title: "실제 프로그램",
      slots: [{ id: "headline", name: "헤드라인" }],
    },
  ],
  themes: [graphicMappingTheme(design)],
  preferredTheme: "theme",
  preferredSlot: "headline",
  canDesign: true,
  inUse: false,
  renderProgramLink: () =>
    createElement(
      "a",
      {
        className: "quiet-link",
        href: "/programs/program/?tab=design&theme=theme",
      },
      "프로그램의 테마 관리 →",
    ),
  onProgramChange: vi.fn(),
  onLink: vi.fn(),
  onUnlink: vi.fn(),
};
it("keeps the promoted mapping panel, program/theme/role/publication selects and readonly presentation", () => {
  const html = renderToStaticMarkup(createElement(GraphicMappingSurface, view));
  for (const id of [
    "graphic-program",
    "graphic-theme",
    "graphic-slot",
    "graphic-publication",
  ])
    expect(html).toContain(`id="${id}"`);
  expect(html).toContain('class="graphic-mapping"');
  expect(html).toContain('class="graphic-theme-links"');
  expect(html).toContain("다음 게시 대기");
  expect(html).toContain("연결 해제");
  expect(html).toContain('aria-label="연결 변경 안내"');
  expect(html).toContain("테마 초안에 연결");
  const readOnly = renderToStaticMarkup(
    createElement(GraphicMappingSurface, {
      ...view,
      canDesign: false,
      inUse: true,
    }),
  );
  expect(readOnly).toMatch(/<select[^>]*id="graphic-program"[^>]*disabled=""/);
  expect(readOnly).not.toContain('id="graphic-theme"');
  expect(readOnly).not.toContain("초안 연결 해제");
  expect(readOnly).toContain('aria-label="프로그램 변경 안내"');
});
it("reuses the selected unlink button for recovery and the existing link button when the committed role disappears", () => {
  const recovery = {
    kind: "unlink" as const,
    themeId: "theme",
    slotId: "headline",
    label: "결과 확인",
    busy: false,
    run: vi.fn(),
  };
  const html = renderToStaticMarkup(
    createElement(GraphicMappingSurface, { ...view, recovery, disabled: true }),
  );
  expect(html).toContain('aria-label="결과 확인"');
  expect(html).toContain('id="graphic-theme" disabled=""');
  const empty = renderToStaticMarkup(
    createElement(GraphicMappingSurface, {
      ...view,
      themes: [],
      recovery,
      disabled: true,
    }),
  );
  expect(empty).toContain("결과 확인</button>");
  expect(
    empty.match(/<button(?![^>]*class="detail-hint")/g) ?? [],
  ).toHaveLength(1);
});
it("keeps the pure mapping panel and product adapter free of example providers or archived UI", async () => {
  for (const path of [
    "features/graphic-editor/GraphicMappingSurface.tsx",
    "features/graphic-editor/graphic-mapping.ts",
    "connected/graphic-editor/GraphicMapping.tsx",
  ]) {
    const source = await readFile(
      new URL(`../../apps/studio/src/${path}`, import.meta.url),
      "utf8",
    );
    expect(source).not.toMatch(
      /from ["'][^"']*(?:program-data|\/model|graphic-data|archive|graphic-usage)["']/,
    );
    expect(source).not.toMatch(/usePrograms|useStudio|useImageAssets/);
  }
});
