import { describe, expect, it } from "vitest";
import {
  bundleFromSection,
  instantiateCueBundle,
  libraryGraphics,
} from "../../apps/studio/src/features/cuesheet/cue-library";
import { changeCue } from "../../apps/studio/src/features/cuesheet/cue-work";
import { createGraphicDocument } from "../../apps/studio/src/features/graphic-editor/graphic-document";
import {
  applyUsageSession,
  createUsageSession,
} from "../../apps/studio/src/features/graphic-editor/graphic-usage";
import {
  createHtmlDocument,
  type HtmlGraphic,
  validHtmlPublications,
} from "../../apps/studio/src/features/html-editor/html-graphic-document";
import {
  appendHtmlPublication,
  htmlUsage,
  prepareHtmlPublication,
} from "../../apps/studio/src/features/html-editor/html-publication";
import {
  applyTheme,
  type Cue,
  captureCue,
  linkProjectCue,
  type ProgramData,
} from "../../apps/studio/src/features/program/program-data";
import { people } from "../../apps/studio/src/model";
import { graphicSourceReferenceSchema } from "../../packages/contracts/src/graphic-source";

function fixture() {
  const item = {
    title: "예시",
    program: "뉴스",
    status: "준비 중",
    owner: "제작",
    date: "오늘",
    detail: "",
    variant: 0,
  };
  const html: HtmlGraphic = {
    ...item,
    id: "html",
    programId: "program",
    version: 1,
    document: {
      ...createHtmlDocument(),
      html: '<h1 data-field="title"></h1>',
      fields: [
        { id: "f-title", key: "title", label: "제목", type: "text" },
        { id: "f-count", key: "count", label: "숫자", type: "number" },
        { id: "f-enabled", key: "enabled", label: "사용", type: "boolean" },
      ],
      values: { title: "기본 제목", count: 2, enabled: true },
      steps: [
        { id: "intro", label: "소개" },
        { id: "detail", label: "상세" },
      ],
    },
  };
  const native = {
    ...item,
    id: "native",
    programId: "program",
    publications: [
      {
        revision: 1,
        variant: 0,
        fields: ["headline", "image"],
        document: createGraphicDocument("person", 0),
      },
    ],
  };
  const cue: Cue = {
    ...item,
    id: "cue",
    programId: "program",
    theme: { themeId: "theme", revision: 1 },
    workflow: {
      airDate: "미정",
      content: "작성 중",
      design: "대기",
      requests: [],
    },
    sections: [
      {
        id: "section",
        title: "소식",
        author: "제작",
        task: "이번 회차 요청",
        notes: "전달사항",
      },
    ],
    entries: [
      {
        id: "n",
        sectionId: "section",
        slotId: "title",
        ref: { graphicId: "native", revision: 1 },
        headline: "원본 문구",
        image: "",
      },
    ],
  };
  const data: ProgramData = {
    programs: [
      {
        ...item,
        id: "program",
        slots: [{ id: "title", name: "제목" }],
        defaultTheme: null,
      },
    ],
    graphics: [native],
    htmlGraphics: [html],
    cues: [cue],
    themes: [
      {
        id: "theme",
        programId: "program",
        name: "기본",
        bindings: { title: { graphicId: "native", revision: 1 } },
        publications: [
          {
            revision: 1,
            bindings: { title: { graphicId: "native", revision: 1 } },
          },
        ],
      },
    ],
    grids: [],
    projects: [],
  };
  const producer =
    people.find((p) => p.roles.includes("production")) ?? people[0];
  const publish = () => {
    const release = prepareHtmlPublication(html);
    expect(appendHtmlPublication(html, release)).toBe(true);
    return release;
  };
  const insert = () => {
    publish();
    expect(
      changeCue(data, cue.id, producer, {
        type: "add-library",
        id: "h",
        libraryId: "html:html",
        sectionId: "section",
      }),
    ).toBe(true);
    return cue.entries[1] as Cue["entries"][number];
  };
  return { data, cue, html, publish, insert, producer };
}

describe("HTML 고정 게시본과 큐시트", () => {
  it("고정 복사와 순차 버전·저장 충돌을 검사하고 OGraf를 지원 형식에서 제외한다", () => {
    const { html, publish } = fixture();
    const first = publish();
    html.document.values.title = "바뀐 기본값";
    expect(first.document.values.title).toBe("기본 제목");
    expect(html.publications?.[0]?.document.values.title).toBe("기본 제목");
    expect(() => prepareHtmlPublication(html)).toThrow(/이미 게시/);
    html.document.revision = "new";
    html.version++;
    const next = prepareHtmlPublication(html);
    html.version++;
    expect(appendHtmlPublication(html, next)).toBe(false);
    expect(validHtmlPublications([{ ...first, revision: 2 }])).toBe(false);
    expect(
      graphicSourceReferenceSchema.safeParse({
        kind: "ograf",
        publication: { id: "g", revision: 1 },
      }).success,
    ).toBe(false);
  });
  it("게시한 HTML만 프로그램 또는 전체 검색에 포함한다", () => {
    const { data, cue, html, publish } = fixture();
    expect(libraryGraphics(data, cue)).toHaveLength(1);
    publish();
    expect(libraryGraphics(data, cue)).toHaveLength(2);
    html.programId = "other";
    expect(libraryGraphics(data, cue)).toHaveLength(1);
    expect(libraryGraphics(data, cue, true).at(-1)?.ref).toMatchObject({
      kind: "html",
      revision: 1,
    });
  });
  it("필드 ID별 타입·단계를 검사하고 이름/숫자/불리언을 실제 키로 해석한다", () => {
    const { data, insert } = fixture();
    const entry = insert();
    entry.htmlInputs = {
      "f-title": "이번 제목",
      "f-count": 4,
      "f-enabled": false,
    };
    entry.htmlStep = "detail";
    expect(htmlUsage(data, entry)).toMatchObject({
      values: { title: "이번 제목", count: 4, enabled: false },
      step: "detail",
    });
    expect(() =>
      htmlUsage(data, { ...entry, htmlInputs: { "f-count": "4" } }),
    ).toThrow(/숫자/);
    expect(() =>
      htmlUsage(data, { ...entry, htmlInputs: { unknown: "no" } }),
    ).toThrow(/unknown/);
    expect(() => htmlUsage(data, { ...entry, htmlStep: "missing" })).toThrow(
      /단계/,
    );
    expect(() => htmlUsage(data, { ...entry, htmlStep: "" })).toThrow(/단계/);
    expect(() =>
      htmlUsage(data, { ...entry, ref: { ...entry.ref, revision: 999 } }),
    ).toThrow(/게시본/);
  });
  it("입력 권한과 실패 원자성·원본/이전 게시본 독립성을 유지한다", () => {
    const { data, cue, html, insert, producer } = fixture();
    const entry = insert();
    const before = structuredClone(cue);
    const operator = people.find((p) => p.id === "operator") ?? people[0];
    expect(
      changeCue(data, cue.id, operator, {
        type: "html-input",
        id: entry.id,
        inputs: { "f-title": "변경" },
        step: "intro",
      }),
    ).toBe(false);
    expect(
      changeCue(data, cue.id, producer, {
        type: "html-input",
        id: entry.id,
        inputs: { "f-count": "bad" },
        step: "intro",
      }),
    ).toBe(false);
    expect(cue).toEqual(before);
    expect(
      changeCue(data, cue.id, producer, {
        type: "html-input",
        id: entry.id,
        inputs: { "f-title": "이번 문구" },
        step: "detail",
      }),
    ).toBe(true);
    expect(entry.headline).toBe("이번 문구");
    expect(html.publications?.[0]?.document.values.title).toBe("기본 제목");
    expect(html.document.values.title).toBe("기본 제목");
  });
  it("혼합 묶음의 입력 포함/제외와 반복 삽입을 독립 복사한다", () => {
    const { data, cue, insert } = fixture();
    const entry = insert();
    entry.htmlInputs = { "f-title": "포함 문구" };
    entry.htmlStep = "detail";
    const clean = bundleFromSection(data, cue, "section", false),
      kept = bundleFromSection(data, cue, "section", true);
    expect(clean.entries[1]?.htmlInputs).toBeUndefined();
    expect(clean.entries[1]?.htmlStep).toBe("detail");
    const bundle = {
      id: "bundle",
      title: "혼합",
      programId: cue.programId,
      releases: [kept],
    };
    let i = 0;
    const copy = instantiateCueBundle(
      data,
      cue,
      bundle,
      kept,
      "copy",
      () => `copy-${i++}`,
    );
    if (copy[1]?.htmlInputs) copy[1].htmlInputs["f-title"] = "독립 변경";
    expect(kept.entries[1]?.htmlInputs?.["f-title"]).toBe("포함 문구");
    expect(entry.htmlInputs["f-title"]).toBe("포함 문구");
  });
  it("테마 전환과 원본 이번만 편집이 같은 섹션의 HTML을 보존한다", () => {
    const { data, cue, insert, producer } = fixture();
    insert();
    const before = structuredClone(cue.entries[1]);
    expect(
      applyTheme(data, cue.id, { themeId: "theme", revision: 1 }, "reset"),
    ).toBe(true);
    expect(cue.entries[1]).toEqual(before);
    const session = createUsageSession(cue, "n");
    expect(session.drafts).toHaveLength(1);
    if (session.drafts[0]) session.drafts[0].headline = "원본만 수정";
    const updated = applyUsageSession(data, cue, session, producer);
    expect(updated[1]).toEqual(before);
    expect(updated[0]?.headline).toBe("원본만 수정");
  });
  it("프로젝트 적용본은 나중의 HTML 입력·게시 변경에서 분리한다", () => {
    const { data, cue, html, insert, producer } = fixture();
    const entry = insert();
    data.projects = [
      {
        id: "project",
        title: "방송",
        program: "뉴스",
        programId: "program",
        outlet: "1TV",
        status: "준비 중",
        owner: "제작",
        date: "오늘",
        time: "미정",
        broadcastDate: "",
        resolution: "1920 × 1080",
        detail: "",
        variant: 0,
        source: null,
        previewEntryId: null,
      },
    ];
    expect(linkProjectCue(data, "project", cue.id)).toBe(true);
    const snapshot = captureCue(cue);
    changeCue(data, cue.id, producer, {
      type: "html-input",
      id: entry.id,
      inputs: { "f-title": "변경" },
      step: "detail",
    });
    html.document.revision = "new";
    html.version++;
    html.document.values.title = "새 기본값";
    appendHtmlPublication(html, prepareHtmlPublication(html));
    expect(data.projects[0]?.source).toEqual(snapshot);
    expect(entry.ref.revision).toBe(1);
  });
});
