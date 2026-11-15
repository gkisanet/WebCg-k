import type { ImageAssetData } from "./features/assets/image-quality";
import { type PageDef, type Role, roleNames } from "./shell/navigation-catalog";
import { roleThemes } from "./shell/role-theme";

export {
  allowed,
  defaultMenu,
  laterPages,
  type MenuPreferences,
  type PageDef,
  pageById,
  pages,
  type Role,
  roleHomes,
  roleNames,
} from "./shell/navigation-catalog";

export type Person = {
  id: string;
  name: string;
  roles: Role[];
  color: string;
  initials: string;
};
export const people: [Person, ...Person[]] = [
  {
    id: "producer",
    name: "김하늘",
    roles: ["production"],
    color: roleThemes.producer.light,
    initials: "하늘",
  },
  {
    id: "designer",
    name: "이지안",
    roles: ["design"],
    color: roleThemes.designer.light,
    initials: "지안",
  },
  {
    id: "reviewer",
    name: "박서윤",
    roles: ["editorial"],
    color: roleThemes.reporter.light,
    initials: "서윤",
  },
  {
    id: "operator",
    name: "최도현",
    roles: ["playout"],
    color: roleThemes.operator.light,
    initials: "도현",
  },
  {
    id: "engineer",
    name: "정민준",
    roles: ["technical"],
    color: roleThemes.engineer.light,
    initials: "민준",
  },
  {
    id: "admin",
    name: "한유진",
    roles: ["admin"],
    color: roleThemes.admin.light,
    initials: "유진",
  },
  {
    id: "hybrid",
    name: "오수빈",
    roles: ["production", "design"],
    color: roleThemes.producer.light,
    initials: "수빈",
  },
];
export const workspaces: [
  { id: string; name: string; short: string; programs: string[] },
  ...{ id: string; name: string; short: string; programs: string[] }[],
] = [
  {
    id: "news",
    name: "보도 제작팀",
    short: "NEWSROOM",
    programs: ["뉴스투데이", "이브닝 뉴스", "주말 브리핑"],
  },
  {
    id: "culture",
    name: "문화 제작팀",
    short: "CULTURE",
    programs: ["오늘의 문화", "주말 산책", "컬처 라이브"],
  },
  { id: "empty", name: "새 작업공간", short: "NEW WORKSPACE", programs: [] },
];
export type Item = {
  imageAsset?: ImageAssetData;
  id: string;
  archivedAt?: string;
  title: string;
  program: string;
  status: string;
  owner: string;
  date: string;
  detail: string;
  variant: number;
};
export const broadcastOutlets = ["1TV", "2TV"] as const;
export type BroadcastOutlet = (typeof broadcastOutlets)[number];
export type PlayoutProject = Item & {
  broadcastDate: string;
  outlet: BroadcastOutlet;
  time: string;
  resolution: string;
};

// Shared by the dashboard, project list, and role summaries.
export function playoutProjects(workspaceId: string): PlayoutProject[] {
  const workspace =
    workspaces.find((w) => w.id === workspaceId) ?? workspaces[0];
  if (workspace.id === "empty") return [];
  const examples = [
    {
      program: 0,
      name: "본방송",
      outlet: "1TV",
      time: "14:00 — 14:40",
      status: "송출 중",
    },
    {
      program: 1,
      name: "현장 중계",
      outlet: "2TV",
      time: "14:10 — 14:50",
      status: "송출 중",
    },
    {
      program: 2,
      name: "특별 생방송",
      outlet: "1TV",
      time: "14:20 — 15:00",
      status: "송출 중",
    },
    {
      program: 0,
      name: "온라인 방송",
      outlet: "2TV",
      time: "14:00 — 15:00",
      status: "송출 중",
    },
    {
      program: 1,
      name: "저녁 본방송",
      outlet: "2TV",
      time: "18:00 — 18:40",
      status: "리허설",
    },
    {
      program: 2,
      name: "주말 본방송",
      outlet: "1TV",
      time: "20:30 — 21:00",
      status: "준비 중",
    },
  ];
  return examples.map((example, index): PlayoutProject => {
    const program = workspace.programs[example.program] ?? "";
    return {
      ...example,
      outlet: example.outlet === "2TV" ? "2TV" : "1TV",
      id: `playout-${index}`,
      broadcastDate: index === 5 ? "2026-09-27" : "2026-09-26",
      title: `${program} · ${example.name}`,
      program,
      owner: index % 2 ? "오수빈" : "최도현",
      date: "오늘 14:32",
      detail: `${workspace.name}의 송출 프로젝트 예시입니다.`,
      variant: index % 4,
      resolution: "1920 × 1080",
    };
  });
}
const titles: Record<string, string[]> = {
  cuesheets: [
    "09.26 토요일 본방송",
    "09.26 저녁 종합뉴스",
    "09.27 일요일 브리핑",
    "09.25 금요일 본방송",
    "추석 특집 사전 제작",
  ],
  graphics: [
    "헤드라인 · 두 줄 자막",
    "인터뷰 · 이름 자막",
    "경제 지표 · 비교 차트",
    "오프닝 · 프로그램 타이틀",
    "날씨 · 주간 예보",
    "속보 · 알림 띠",
  ],
  html: ["실시간 경제 지표", "날씨 정보 보드", "개표 현황"],
  bundles: ["뉴스 오프닝 세트", "인터뷰 기본 구성", "주간 경제 브리핑"],
  images: [
    "서울 전경",
    "방송국 스튜디오",
    "경제 브리핑 배경",
    "주말 날씨 배경",
  ],
  fonts: ["SUIT", "SUIT Bold"],
  grids: ["뉴스 기본 · 1920 × 1080", "4K 안전 영역", "세로형 · 1080 × 1920"],
  newsroom: ["오후 뉴스 수신 자료", "경제부 주요 기사", "주말 브리핑 원고"],
  review: [
    "이름 자막 · 표기 확인",
    "오늘 본방송 · 최종 검토",
    "경제 지표 · 수치 확인",
  ],
  "data-cuesheets": ["경제 지표 09월 26일", "주간 날씨 자료"],
  "ai-cuesheets": ["주말 주요 뉴스 요약", "경제 브리핑 초안"],
  tagging: ["헤드라인 · 의미 분류", "인터뷰 · 입력 필드"],
  whiteboards: ["주간 경제 해설", "태풍 이동 경로"],
  characters: ["날씨 안내 캐릭터", "프로그램 마스코트"],
  datasources: ["보도정보 시스템", "기상 정보", "경제 지표"],
  devices: ["메인 출력 · A", "백업 출력 · B", "미리보기 모니터"],
  "ai-settings": ["원고 요약", "방송 문구 교정", "그래픽 입력 연결"],
  diagnostics: [
    "메인 출력 정기 점검",
    "외부 데이터 수신 점검",
    "폰트 준비 검사",
  ],
  marketplace: ["뉴스 기본 패키지", "스포츠 스코어보드", "날씨 인포그래픽"],
  "data-products": ["전국 날씨", "국내 주요 경제 지표"],
  installations: ["뉴스 기본 패키지 · 1TV", "스포츠 스코어 · 2TV"],
  mobile: ["1TV 원격", "2TV 원격"],
  communication: [
    "오늘 방송 큐시트 검토 요청",
    "뉴스 디자인 업데이트 안내",
    "이름 자막 줄바꿈 확인",
    "폰트 이용 정보 확인 예정",
  ],
};
export function itemsFor(
  page: PageDef,
  workspaceId: string,
  person: Person,
): Item[] {
  const workspace =
    workspaces.find((w) => w.id === workspaceId) ?? workspaces[0];
  if (workspace.id === "empty") return [];
  if (page.id === "playout") return playoutProjects(workspaceId);
  let names = titles[page.id] ?? [];
  if (page.id === "programs") names = workspace.programs;
  if (page.id === "members") names = people.map((p) => p.name);
  const states: Record<string, string[]> = {
    programs: ["운영 중", "운영 중", "준비 중"],
    cuesheets: [
      "송출 중",
      "디자인 작업 중",
      "준비 완료",
      "방송 완료",
      "작성 중",
    ],
    review: ["검토 대기", "수정 요청", "검토 대기"],
    graphics: [
      "검토 대기",
      "팀 게시",
      "작성 중",
      "팀 게시",
      "팀 게시",
      "작성 중",
    ],
    devices: ["연결됨", "점검 필요", "연결됨"],
    datasources: ["연결됨", "연결됨", "점검 필요"],
    communication: ["안 읽음", "공지", "문의", "안 읽음"],
    diagnostics: ["정상", "점검 필요", "정상"],
  };
  return names.map((title, i) => ({
    id: `${page.id}-${i}`,
    title:
      workspaceId === "culture"
        ? title.replaceAll("뉴스", "문화").replaceAll("경제", "문화")
        : title,
    program: workspace.programs[i % workspace.programs.length] ?? "",
    status:
      states[page.id]?.[i] ?? (page.id === "members" ? "활성" : "준비 완료"),
    owner:
      page.id === "members"
        ? (people[i]?.roles.map((r) => roleNames[r]).join(" · ") ?? "")
        : page.id === "cuesheets"
          ? i % 2
            ? (people[2] ?? people[0]).name
            : people[0].name
          : i === 0
            ? person.name
            : (people[i % 6] ?? people[0]).name,
    date:
      ["오늘 14:32", "오늘 14:18", "오늘 13:45", "어제 18:20"][i % 4] ?? "오늘",
    detail:
      page.id === "communication"
        ? ([
            "본방송 준비를 위한 최종 확인을 요청했습니다.",
            "이번 주 프로그램 디자인이 업데이트되었습니다.",
            "긴 이름이 들어갈 때 자막 줄바꿈을 확인해 주세요.",
            "SUIT 이용 정보를 확인할 시점입니다. 목업용 알림입니다.",
          ][i] ?? "팀 알림")
        : `${workspace.name}의 ${page.title} 예시 항목입니다.`,
    variant: i % 4,
  }));
}
