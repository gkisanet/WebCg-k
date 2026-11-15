import { describe, expect, it } from "vitest";
import {
  bundleFromSection,
  instantiateCueBundle,
  libraryGraphics,
} from "../../apps/studio/src/features/cuesheet/cue-library";
import { changeCue } from "../../apps/studio/src/features/cuesheet/cue-work";
import {
  applyTheme,
  type Cue,
  type ProgramData,
} from "../../apps/studio/src/features/program/program-data";
import { people } from "../../apps/studio/src/model";
import {
  copyGraphicItems,
  graphicSourceReferenceSchema,
} from "../../packages/contracts/src/graphic-source";

function fixture() {
  const item = {
    title: "자료",
    program: "뉴스",
    status: "게시됨",
    owner: "제작",
    date: "오늘",
    detail: "",
    variant: 0,
  };
  const cue: Cue = {
    ...item,
    id: "cue",
    programId: "news",
    theme: { themeId: "theme", revision: 1 },
    sections: [
      {
        id: "section",
        title: "현장 연결",
        author: "기자",
        task: "작업 요청",
        notes: "전달사항",
      },
    ],
    workflow: {
      airDate: "미정",
      content: "작성 중",
      design: "대기",
      requests: [],
    },
    entries: [
      {
        id: "entry",
        sectionId: "section",
        slotId: "title",
        ref: { graphicId: "bound", revision: 1 },
        headline: "현장의 실제 문구",
        image: "사진",
      },
    ],
  };
  const data: ProgramData = {
    programs: [
      {
        ...item,
        id: "news",
        slots: [{ id: "title", name: "제목" }],
        defaultTheme: null,
      },
      {
        ...item,
        title: "교양",
        id: "culture",
        slots: [{ id: "title", name: "제목" }],
        defaultTheme: null,
      },
    ],
    graphics: ["bound", "unbound", "outside"].map((id) => ({
      ...item,
      id,
      title: id,
      programId: id === "outside" ? "culture" : "news",
      publications: [1, 2].map((revision) => ({
        revision,
        variant: 0,
        fields: ["headline", "image"],
      })),
    })),
    themes: [
      {
        id: "theme",
        programId: "news",
        name: "기본",
        bindings: { title: { graphicId: "bound", revision: 1 } },
        publications: [
          {
            revision: 1,
            bindings: { title: { graphicId: "bound", revision: 1 } },
          },
          {
            revision: 2,
            bindings: { title: { graphicId: "bound", revision: 2 } },
          },
        ],
      },
    ],
    cues: [cue],
    grids: [],
    projects: [],
    htmlGraphics: [],
  };
  return {
    data,
    cue,
    person: people.find((p) => p.roles.includes("production")) ?? people[0],
  };
}

describe("큐시트 프로그램 검색과 기존 묶음 계약 연결", () => {
  it("테마에 없는 프로그램 그래픽도 검색하고 테마 연결만 고정 버전을 유지한다", () => {
    const { data, cue } = fixture();
    const normal = libraryGraphics(data, cue);
    expect(normal.map((g) => g.title)).toEqual(["bound", "unbound"]);
    expect(normal.map((g) => g.ref.revision)).toEqual([1, 2]);
    expect(libraryGraphics(data, cue, true).at(-1)).toMatchObject({
      title: "outside",
      slotId: "",
      programId: "culture",
    });
  });
  it("전체 검색의 직접 참조를 담고 테마 전환 뒤에도 원래 게시본과 보정을 유지한다", () => {
    const { data, cue, person } = fixture();
    const source = libraryGraphics(data, cue, true).find(
      (g) => g.title === "outside",
    );
    expect(
      changeCue(data, cue.id, person, {
        type: "add-library",
        id: "free",
        libraryId: source?.id ?? "",
        sectionId: "section",
      }),
    ).toBe(true);
    const before = structuredClone(cue.entries[1]);
    expect(
      applyTheme(data, cue.id, { themeId: "theme", revision: 2 }, "reset"),
    ).toBe(true);
    expect(cue.entries[0]?.ref.revision).toBe(2);
    expect(cue.entries[1]).toEqual(before);
  });
  it("회차 협업 정보를 제외하고 입력 포함 여부를 선택하며 복사본을 분리한다", () => {
    const { data, cue } = fixture();
    const empty = bundleFromSection(data, cue, "section", false);
    const release = bundleFromSection(data, cue, "section", true);
    expect(empty.entries[0]).toMatchObject({
      headline: "",
      image: "",
      inputs: {},
    });
    expect(empty).not.toHaveProperty("task");
    expect(release.entries[0]?.headline).toBe("현장의 실제 문구");
    let i = 0;
    const bundle = {
      id: "bundle",
      title: "현장",
      programId: "news",
      releases: [release],
    };
    const first = instantiateCueBundle(
      data,
      cue,
      bundle,
      release,
      "one",
      () => `new-${i++}`,
    );
    const second = instantiateCueBundle(
      data,
      cue,
      bundle,
      release,
      "two",
      () => `new-${i++}`,
    );
    if (first[0]) first[0].headline = "첫 회차 수정";
    expect(second[0]?.headline).toBe("현장의 실제 문구");
    expect(release.entries[0]?.headline).toBe("현장의 실제 문구");
    expect(first[0]?.id).not.toBe(second[0]?.id);
  });
  it("누락 게시본과 충돌 ID는 섹션·항목을 일부 추가하지 않는다", () => {
    const { data, cue, person } = fixture();
    const release = bundleFromSection(data, cue, "section", true);
    data.bundles = [
      { id: "bundle", title: "현장", programId: "news", releases: [release] },
    ];
    if (release.entries[0]) release.entries[0].ref.revision = 999;
    const before = structuredClone(cue);
    expect(
      changeCue(data, cue.id, person, {
        type: "add-bundle",
        id: "new",
        bundleId: "bundle",
        revision: 1,
        sectionId: "section-new",
        ids: ["new"],
        section: {
          id: "section-new",
          title: "새 섹션",
          author: "",
          task: "",
          notes: "",
        },
      }),
    ).toBe(false);
    expect(cue).toEqual(before);
    if (release.entries[0]) release.entries[0].ref.revision = 1;
    expect(
      changeCue(data, cue.id, person, {
        type: "add-bundle",
        id: "entry",
        bundleId: "bundle",
        revision: 1,
        sectionId: "section",
        ids: ["entry"],
      }),
    ).toBe(false);
    expect(cue).toEqual(before);
  });
  it("v2 부모 관계의 ID를 재연결하고 원본·입력 객체를 수정하지 않는다", () => {
    const source = [
      { id: "parent", parentId: null, values: { caption: "원문" } },
      { id: "child", parentId: "parent", values: { caption: "자식" } },
    ];
    let i = 0;
    const copy = copyGraphicItems(source, () => `copy-${i++}`);
    expect(copy[1]?.parentId).toBe(copy[0]?.id);
    if (copy[1]) copy[1].values.caption = "수정";
    expect(source[1]?.values.caption).toBe("자식");
    expect(() => copyGraphicItems(source, () => "parent")).toThrow(
      "bundle_identity_collision",
    );
    expect(() =>
      copyGraphicItems([{ id: "child", parentId: "missing" }], () => "fresh"),
    ).toThrow("bundle_identity_missing");
    expect(
      graphicSourceReferenceSchema.safeParse({
        kind: "html",
        publication: { id: "html-1", revision: null },
      }).success,
    ).toBe(false);
  });
});
