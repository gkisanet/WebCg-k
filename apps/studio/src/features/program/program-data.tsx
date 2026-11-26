import type { ProgramSlotField } from "@webcg/contracts";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { validBroadcastDate } from "../../components/broadcast-date";
import {
  type BroadcastOutlet,
  broadcastOutlets,
  type Item,
  itemsFor,
  type PageDef,
  type Person,
  type PlayoutProject,
  pageById,
  people,
  playoutProjects,
  workspaces,
} from "../../model";
import { useMock } from "../../state";
import type { CommunicationData } from "../communication/communication-model";
import { validateCueEntry } from "../cuesheet/cue-library";
import type {
  GraphicAdjustments,
  GraphicDocument,
  GraphicInputs,
} from "../graphic-editor/graphic-document";
import {
  inputValue,
  publicationDocument,
  validateUsage,
} from "../graphic-editor/graphic-usage";
import { createGrid, type GridDocument, gridPresets } from "../grid/grid-model";
import {
  type HtmlGraphic,
  htmlCatalogKey,
  readHtmlCatalog,
  seedHtmlDocument,
  writeHtmlSession,
} from "../html-editor/html-graphic-document";

export type GraphicRef = {
  graphicId: string;
  revision: number | null;
  kind?: import("../../../../../packages/contracts/src/graphic-source").GraphicSourceReference["kind"];
};
export type ThemeRef = { themeId: string; revision: number };
export type Program = Item & {
  slots: { id: string; name: string; fields?: ProgramSlotField[] }[];
  defaultTheme: ThemeRef | null;
};
export type Theme = {
  id: string;
  programId: string;
  name: string;
  bindings: Record<string, GraphicRef>;
  publications: { revision: number; bindings: Record<string, GraphicRef> }[];
};
export type Graphic = Item & {
  programId: string;
  document?: GraphicDocument;
  publications: {
    revision: number;
    variant: number;
    fields: string[];
    document?: GraphicDocument;
  }[];
};
export type CueSection = {
  id: string;
  title: string;
  author: string;
  task: string;
  notes: string;
};
export type Cue = Item & {
  programId: string;
  sections?: CueSection[];
  workflow: {
    airDate: string;
    content: "작성 중" | "준비 완료";
    design: "대기" | "작업 중" | "완료" | "요청됨";
    requests: {
      id: string;
      author: string;
      body: string;
      time: string;
      sectionId?: string;
    }[];
  };
  theme: ThemeRef | null;
  entries: {
    id: string;
    slotId: string;
    ref: GraphicRef;
    headline: string;
    image: string;
    imageSource?: string;
    inputs?: GraphicInputs;
    adjustments?: GraphicAdjustments;
    modifiedAt?: string;
    modifiedBy?: string;
    sectionId?: string;
    /** Ordered graphic branch within a section, matching the v2 cuesheet tree. */
    parentId?: string | null;
    bundleSource?: { id: string; revision: number };
    htmlInputs?: Record<
      string,
      import("../html-editor/html-graphic-document").HtmlValue
    >;
    htmlStep?: string;
  }[];
};
export type CueSnapshot = {
  cueId: string;
  cueTitle: string;
  theme: ThemeRef | null;
  entries: Cue["entries"];
};
export type Project = PlayoutProject & {
  programId: string;
  source: CueSnapshot | null;
  previewEntryId: string | null;
};
export type ProgramData = {
  bundles?: import("../cuesheet/cue-library").CueBundle[];
  communication?: CommunicationData;
  programs: Program[];
  themes: Theme[];
  graphics: Graphic[];
  cues: Cue[];
  grids: (Item & { grid: GridDocument })[];
  htmlGraphics: HtmlGraphic[];
  projects: Project[];
};
export const newId = () => crypto.randomUUID();
export const programPath = (id: string) => `/programs/${id}/`;
export const editorPath = (id: string) => `/graphics/${id}/edit/`;
export const cuePath = (id: string) => `/cuesheets/${id}/`;

export function collectionItems(
  data: ProgramData,
  page: PageDef,
  workspaceId: string,
  person: Person,
): Item[] {
  if (page.id === "programs") return data.programs;
  if (page.id === "cuesheets") return data.cues;
  if (page.id === "graphics") return data.graphics;
  if (page.id === "bundles")
    return (data.bundles ?? []).map((bundle) => ({
      id: bundle.id,
      title: bundle.title,
      program:
        data.programs.find((p) => p.id === bundle.programId)?.title ?? "공용",
      status: "게시됨",
      owner: bundle.owner ?? "제작팀",
      date:
        bundle.releases.at(-1)?.createdAt.slice(0, 10).replaceAll("-", ".") ??
        "미정",
      detail: `그래픽 ${bundle.releases.at(-1)?.entries.length ?? 0}개 · r${bundle.releases.at(-1)?.revision ?? 1}`,
      variant: 0,
    }));
  if (page.id === "grids") return data.grids;
  if (page.id === "html") return data.htmlGraphics;
  if (page.id === "playout") return data.projects;
  const originalPrograms =
    workspaces.find((space) => space.id === workspaceId)?.programs ?? [];
  return itemsFor(page, workspaceId, person).map((item) => {
    const index = originalPrograms.indexOf(item.program);
    const program = data.programs.find(
      (program) => program.id === `programs-${index}`,
    );
    return program ? { ...item, program: program.title } : item;
  });
}

function seed(workspaceId: string): ProgramData {
  const fixtures = (id: string) =>
    itemsFor(pageById(id), workspaceId, people[0]);
  const programs: Program[] = fixtures("programs").map((item) => ({
    ...item,
    slots: [
      { id: "primary", name: "주요 화면" },
      { id: "secondary", name: "보조 화면" },
    ],
    defaultTheme: { themeId: `${item.id}-base`, revision: 1 },
  }));
  const graphics: Graphic[] = fixtures("graphics").map((item) => ({
    ...item,
    programId: programs.find((p) => p.title === item.program)?.id ?? "",
    publications: [1, 2].map((revision) => ({
      revision,
      variant: revision === 1 ? item.variant : (item.variant + 1) % 4,
      fields: ["headline", "image"],
    })),
  }));
  const themes = programs.flatMap((p) =>
    ["2026 기본", "창사 기념"].map((name, i): Theme => {
      const own = graphics.filter((g) => g.programId === p.id);
      const bindings = Object.fromEntries(
        p.slots.flatMap((slot, index) => {
          const graphic = own[index];
          return graphic
            ? [[slot.id, { graphicId: graphic.id, revision: i + 1 }]]
            : [];
        }),
      );
      return {
        id: `${p.id}-${i ? "anniversary" : "base"}`,
        programId: p.id,
        name,
        bindings,
        publications: [{ revision: 1, bindings: structuredClone(bindings) }],
      };
    }),
  );
  const data: ProgramData = {
    programs,
    themes,
    graphics,
    htmlGraphics: readHtmlCatalog(
      workspaceId,
      fixtures("html").map((item) => ({
        ...item,
        version: 1,
        programId: programs.find((p) => p.title === item.program)?.id ?? "",
        document: seedHtmlDocument(item.title),
      })),
    ),
    cues: [],
    grids: fixtures("grids").map((item, index) => ({
      ...item,
      grid: createGrid(gridPresets[(index + 1) % gridPresets.length]?.id),
    })),
    projects: [],
  };
  data.cues = fixtures("cuesheets").map((item, index) => {
    const program = programs.find((p) => p.title === item.program);
    const cue = makeCue(data, program?.id ?? "", item, program?.defaultTheme);
    cue.workflow = {
      airDate:
        [
          "2026.09.26 · 14:00",
          "2026.09.26 · 18:00",
          "2026.09.27 · 20:30",
          "2026.09.25 · 14:00",
        ][index] ?? "미정",
      content: index === 4 ? "작성 중" : "준비 완료",
      design: index === 1 ? "작업 중" : index === 4 ? "대기" : "완료",
      requests: [],
    };
    return cue;
  });
  data.projects = playoutProjects(workspaceId).map((item) => {
    // An explicit project source is the single source of truth for both directions.
    const links: Record<string, string> = {
      "playout-0": "cuesheets-0",
      "playout-3": "cuesheets-0",
      "playout-5": "cuesheets-2",
    };
    const cueId = links[item.id];
    const cue = data.cues.find((c) => c.id === cueId);
    const source = cue ? captureCue(cue) : null;
    const entry = source?.entries[item.id === "playout-3" ? 1 : 0];
    const publication = data.graphics
      .find((g) => g.id === entry?.ref.graphicId)
      ?.publications.find((p) => p.revision === entry?.ref.revision);
    return {
      ...item,
      programId: programs.find((p) => p.title === item.program)?.id ?? "",
      source,
      previewEntryId: entry?.id ?? null,
      variant: publication?.variant ?? item.variant,
    };
  });
  data.bundles = fixtures("bundles").flatMap((item) => {
    const cue = data.cues.find(
      (c) => c.program === item.program && c.entries.length,
    );
    if (!cue) return [];
    return [
      {
        id: item.id,
        title: item.title,
        programId: cue.programId,
        owner: item.owner,
        releases: [
          {
            revision: 1,
            sectionTitle: item.title,
            createdAt: "2026-09-26T00:00:00.000Z",
            entries: cue.entries.map((entry) => ({
              ...structuredClone(entry),
              sectionId: undefined,
              headline: "",
              image: "",
              imageSource: undefined,
              inputs: {},
            })),
          },
        ],
      },
    ];
  });
  return data;
}

export function captureCue(cue: Cue): CueSnapshot {
  return structuredClone({
    cueId: cue.id,
    cueTitle: cue.title,
    theme: cue.theme,
    entries: cue.entries,
  });
}

export function projectSourceChanged(project: Project, cue: Cue) {
  return JSON.stringify(project.source) !== JSON.stringify(captureCue(cue));
}

export function projectLinkIssues(
  data: ProgramData,
  project: Pick<Project, "status" | "programId" | "archivedAt">,
  cue: Cue,
) {
  if (project.archivedAt || cue.archivedAt)
    return ["보관된 항목은 복원한 뒤 연결할 수 있습니다."];
  if (!["준비 중", "리허설"].includes(project.status))
    return ["준비·리허설 상태에서만 큐시트를 연결할 수 있습니다."];
  if (!project.programId || cue.programId !== project.programId)
    return ["같은 프로그램의 큐시트를 선택하세요."];
  if (!cue.entries.length) return ["큐시트에 연결된 그래픽이 없습니다."];
  if (
    cue.theme &&
    !data.themes.some(
      (t) =>
        t.id === cue.theme?.themeId &&
        t.programId === project.programId &&
        t.publications.some((p) => p.revision === cue.theme?.revision),
    )
  )
    return ["적용된 디자인 테마 게시본을 찾을 수 없습니다."];
  if (
    cue.entries.some(
      (entry) =>
        entry.ref.kind !== "html" &&
        !data.graphics.some(
          (g) =>
            g.id === entry.ref.graphicId &&
            g.publications.some(
              (p) =>
                p.revision === entry.ref.revision &&
                (p.document ||
                  ["headline", "image"].every((field) =>
                    p.fields.includes(field),
                  )),
            ),
        ),
    )
  )
    return ["일부 그래픽의 호환되는 게시본을 찾을 수 없습니다."];
  try {
    for (const entry of cue.entries) validateCueEntry(data, entry);
  } catch (cause) {
    return [cause instanceof Error ? cause.message : "방송 입력을 확인하세요."];
  }
  return [];
}

// Keep the linked source independent of later cue/theme edits. Never change a live project.
export function linkProjectCue(
  data: ProgramData,
  projectId: string,
  cueId: string,
) {
  const project = data.projects.find((p) => p.id === projectId);
  const cue = data.cues.find((c) => c.id === cueId);
  if (!project || !cue || projectLinkIssues(data, project, cue).length)
    return false;
  assignProjectSource(data, project, cue);
  return true;
}

function assignProjectSource(data: ProgramData, project: Project, cue: Cue) {
  project.source = captureCue(cue);
  const entry = project.source.entries[0];
  project.previewEntryId = entry?.id ?? null;
  project.variant =
    data.graphics
      .find((g) => g.id === entry?.ref.graphicId)
      ?.publications.find((p) => p.revision === entry?.ref.revision)?.variant ??
    project.variant;
  project.date = "방금";
}

export function makeProject(
  data: ProgramData,
  input: {
    id: string;
    title: string;
    programId: string;
    outlet: BroadcastOutlet;
    cueId: string;
    owner: string;
    broadcastDate: string;
  },
): Project | null {
  const program = data.programs.find((p) => p.id === input.programId);
  if (
    !input.title.trim() ||
    !program ||
    !broadcastOutlets.includes(input.outlet) ||
    (!!input.broadcastDate && !validBroadcastDate(input.broadcastDate))
  )
    return null;
  const project: Project = {
    id: input.id,
    title: input.title.trim(),
    program: program.title,
    programId: program.id,
    outlet: input.outlet,
    status: "준비 중",
    owner: input.owner,
    date: "방금",
    time: "미정",
    broadcastDate: input.broadcastDate,
    resolution: "1920 × 1080",
    detail: "새 송출 프로젝트 예시",
    variant: 0,
    source: null,
    previewEntryId: null,
  };
  if (input.cueId) {
    const cue = data.cues.find((c) => c.id === input.cueId);
    if (!cue || projectLinkIssues(data, project, cue).length) return null;
    assignProjectSource(data, project, cue);
  }
  return project;
}

export function themeLabel(data: ProgramData, ref: ThemeRef | null) {
  if (!ref) return "테마 미지정";
  return `${data.themes.find((t) => t.id === ref.themeId)?.name ?? "찾을 수 없는 테마"} · v${ref.revision}`;
}

export function refLabel(data: ProgramData, ref: GraphicRef | undefined) {
  const graphic = (
    ref?.kind === "html" ? data.htmlGraphics : data.graphics
  ).find((g) => g.id === ref?.graphicId);
  return graphic
    ? `${graphic.title} · ${ref?.revision ? `r${ref.revision}` : "미게시"}`
    : "연결 필요";
}

export function themeIssues(
  data: ProgramData,
  theme: Theme,
  bindings = theme.bindings,
  cue?: Cue,
  adjustmentPolicy?: "keep" | "reset",
) {
  const program = data.programs.find((p) => p.id === theme.programId);
  if (!program) return ["프로그램을 찾을 수 없습니다."];
  if (cue && cue.programId !== program.id)
    return ["같은 프로그램의 테마만 적용할 수 있습니다."];
  const slots = cue
    ? cue.entries
        .filter((e) => e.slotId && (!e.ref.kind || e.ref.kind === "scene"))
        .map((e) => ({
          id: e.slotId,
          name: program.slots.find((s) => s.id === e.slotId)?.name ?? e.slotId,
        }))
    : program.slots;
  if (!slots.length && !cue)
    return [
      cue ? "적용할 그래픽이 없습니다." : "그래픽 용도를 먼저 추가하세요.",
    ];
  const issues = [
    ...new Set(
      slots.flatMap((slot) => {
        const ref = bindings[slot.id];
        const graphic = data.graphics.find((g) => g.id === ref?.graphicId);
        const publication = graphic?.publications.find(
          (p) => p.revision === ref?.revision,
        );
        if (!graphic || graphic.programId !== program.id || !publication)
          return [`${slot.name}: 게시된 그래픽 연결이 필요합니다.`];
        if (
          !publication.document &&
          !["headline", "image"].every((field) =>
            publication.fields.includes(field),
          )
        )
          return [`${slot.name}: 문구·이미지 입력이 호환되지 않습니다.`];
        return [];
      }),
    ),
  ];
  if (cue)
    for (const entry of cue.entries) {
      const ref = bindings[entry.slotId];
      if (
        !ref ||
        (ref.graphicId === entry.ref.graphicId &&
          ref.revision === entry.ref.revision)
      )
        continue;
      const publication = data.graphics
        .find((g) => g.id === ref.graphicId)
        ?.publications.find((p) => p.revision === ref.revision);
      if (!publication) continue;
      const adjusted = Object.keys(entry.adjustments ?? {}).length > 0;
      if (adjusted && !adjustmentPolicy) {
        issues.push("이번만 수정한 디자인을 유지할지 초기화할지 선택하세요.");
        continue;
      }
      try {
        const target = publicationDocument(publication);
        const oldPublication = data.graphics
          .find((g) => g.id === entry.ref.graphicId)
          ?.publications.find((p) => p.revision === entry.ref.revision);
        const before = oldPublication
          ? publicationDocument(oldPublication)
          : undefined;
        // A new compatible theme can repair a missing source. Stored inputs still need
        // valid destinations; design adjustments cannot be carried without the old nodes.
        const sourceFields = before?.fields ?? [
          { id: "headline", label: "방송 문구", type: "text" as const },
          { id: "image", label: "사진", type: "image" as const },
        ];
        for (const field of sourceFields) {
          const value = inputValue(before ?? target, entry, field);
          const populated =
            typeof value === "string"
              ? !!value
              : !!(value.name || value.source);
          if (
            populated &&
            !target.fields?.some(
              (next) => next.id === field.id && next.type === field.type,
            )
          )
            throw new Error(
              `${field.label} 입력을 새 테마에 연결할 수 없습니다.`,
            );
        }
        validateUsage(target, {
          ...entry,
          ref,
          adjustments: adjustmentPolicy === "reset" ? {} : entry.adjustments,
        });
        if (adjusted && adjustmentPolicy === "keep") {
          for (const id of Object.keys(entry.adjustments ?? {})) {
            const old = before?.elements.find((n) => n.id === id),
              next = target.elements.find((n) => n.id === id);
            if (
              !old ||
              !next ||
              old.type !== next.type ||
              old.fieldId !== next.fieldId
            )
              throw new Error(
                "기존 보정을 새 테마 요소에 연결할 수 없습니다. 새 테마 기준으로 초기화하세요.",
              );
          }
        }
      } catch (cause) {
        issues.push(
          cause instanceof Error
            ? cause.message
            : "새 테마와 입력이 호환되지 않습니다.",
        );
      }
    }
  return [...new Set(issues)];
}

export function makeCue(
  data: ProgramData,
  programId: string,
  item: Item,
  initialTheme?: ThemeRef | null,
): Cue {
  const theme = data.themes.find((t) => t.id === initialTheme?.themeId);
  const publication = theme?.publications.find(
    (p) => p.revision === initialTheme?.revision,
  );
  const sectionId = newId();
  return {
    ...item,
    programId,
    workflow: {
      airDate: "미정",
      content: "작성 중",
      design: "대기",
      requests: [],
    },
    theme: initialTheme ? { ...initialTheme } : null,
    sections:
      publication && Object.keys(publication.bindings).length
        ? [
            {
              id: sectionId,
              title: "주요 소식",
              author: item.owner,
              task: "",
              notes: "",
            },
          ]
        : [],
    entries: Object.entries(publication?.bindings ?? {}).map(
      ([slotId, ref], index) => ({
        id: newId(),
        sectionId,
        slotId,
        ref: { ...ref },
        headline: index
          ? "현장의 이야기를 전합니다"
          : "오늘의 주요 소식을 전합니다",
        image: "서울 전경",
      }),
    ),
  };
}

// Apply one complete plan. Text, images, order and entry IDs stay untouched.
export function applyTheme(
  data: ProgramData,
  cueId: string,
  ref: ThemeRef,
  adjustmentPolicy?: "keep" | "reset",
): boolean {
  const cue = data.cues.find((c) => c.id === cueId);
  const theme = data.themes.find((t) => t.id === ref.themeId);
  const publication = theme?.publications.find(
    (p) => p.revision === ref.revision,
  );
  if (
    !cue ||
    cue.archivedAt ||
    !theme ||
    !publication ||
    themeIssues(data, theme, publication.bindings, cue, adjustmentPolicy).length
  )
    return false;
  cue.entries = cue.entries.map((entry) => ({
    ...entry,
    ref: {
      ...(entry.ref.kind === "html"
        ? entry.ref
        : (publication.bindings[entry.slotId] ?? entry.ref)),
    },
    ...(adjustmentPolicy === "reset" &&
    entry.ref.kind !== "html" &&
    publication.bindings[entry.slotId]
      ? { adjustments: {} }
      : {}),
  }));
  cue.theme = { ...ref };
  return true;
}

const ProgramContext = createContext<{
  data: ProgramData;
  update: (change: (draft: ProgramData) => void) => void;
  htmlStorageUnavailable: boolean;
} | null>(null);

export function ProgramProvider({ children }: { children: ReactNode }) {
  const { workspace } = useMock();
  const [spaces, setSpaces] = useState(() =>
    Object.fromEntries(workspaces.map((w) => [w.id, seed(w.id)])),
  );
  const data = spaces[workspace.id] ?? {
    programs: [],
    themes: [],
    graphics: [],
    cues: [],
    grids: [],
    htmlGraphics: [],
    projects: [],
  };
  const [htmlStorageUnavailable, setHtmlStorageUnavailable] = useState(false);
  useEffect(() => {
    setHtmlStorageUnavailable(
      !writeHtmlSession(htmlCatalogKey(workspace.id), data.htmlGraphics),
    );
  }, [workspace.id, data.htmlGraphics]);
  const update = (change: (draft: ProgramData) => void) => {
    setSpaces((current) => {
      const draft = structuredClone(current[workspace.id] ?? data);
      change(draft);
      return { ...current, [workspace.id]: draft };
    });
  };
  return (
    <ProgramContext.Provider value={{ data, update, htmlStorageUnavailable }}>
      {children}
    </ProgramContext.Provider>
  );
}

export function usePrograms() {
  const context = useContext(ProgramContext);
  if (!context) throw new Error("ProgramProvider required");
  const { person } = useMock();
  return {
    ...context,
    canDesign: person.roles.some((r) => r === "design" || r === "admin"),
    canContent: person.roles.some((r) =>
      ["production", "editorial", "admin"].includes(r),
    ),
    canLinkPlayout: person.roles.some((r) =>
      ["production", "playout", "admin"].includes(r),
    ),
  };
}
