import {
  Archive,
  AudioLines,
  Bell,
  Blocks,
  BookOpen,
  Bot,
  Boxes,
  Braces,
  Cable,
  CheckCheck,
  ClipboardList,
  Database,
  FileSpreadsheet,
  FolderKanban,
  Grid2X2,
  House,
  Image,
  KeyRound,
  Layers,
  LayoutGrid,
  type LucideIcon,
  Monitor,
  Palette,
  PencilRuler,
  Radio,
  ScanLine,
  Settings2,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Tags,
  Type,
  Users,
  Workflow,
} from "lucide-react";
import { tr } from "../i18n";

/** UI presets only. Product authorization is supplied by its API adapter. */
export type Role =
  | "production"
  | "design"
  | "editorial"
  | "playout"
  | "technical"
  | "admin";
export const roleNames: Record<Role, string> = {
  get production() {
    return tr("제작");
  },
  get design() {
    return tr("디자인");
  },
  get editorial() {
    return tr("PD·기자");
  },
  get playout() {
    return tr("송출");
  },
  get technical() {
    return tr("기술 운영");
  },
  get admin() {
    return tr("관리자");
  },
};
export type MenuPreferences = {
  favorites: string[];
  hidden: string[];
  order: string[];
};

/** Reorder the visible group without discarding preferences for pages whose
 * access is temporarily unavailable. Those IDs never grant page access. */
export function moveNavigationPreference(
  menu: MenuPreferences,
  ordered: PageDef[],
  index: number,
  direction: 1 | -1,
): MenuPreferences {
  const a = ordered[index],
    b = ordered[index + direction];
  if (!a || !b || a.group !== b.group) return menu;
  const ids = ordered.map((page) => page.id);
  ids[index] = b.id;
  ids[index + direction] = a.id;
  const visible = new Set(ids);
  let next = 0;
  const preserved = [...new Set(menu.order)].map((id) =>
    visible.has(id) ? (ids[next++] ?? id) : id,
  );
  return { ...menu, order: [...preserved, ...ids.slice(next)] };
}

export type PageDef = {
  id: string;
  title: string;
  path: string;
  group: string;
  icon: LucideIcon;
  roles: Role[];
  primary: Role[];
  description: string;
  kind?: "visual" | "people" | "settings";
  p: string;
  action?: string;
};
const all: Role[] = [
  "production",
  "design",
  "editorial",
  "playout",
  "technical",
  "admin",
];
const creative: Role[] = ["production", "design", "editorial", "playout"];
export const pages: PageDef[] = [
  {
    id: "dashboard",
    get title() {
      return tr("대시보드");
    },
    path: "/dashboard/",
    group: "워크스페이스",
    icon: House,
    roles: all,
    primary: all,
    get description() {
      return tr("오늘의 방송과 이어갈 작업");
    },
    p: "P03",
  },
  {
    id: "archive",
    get title() {
      return tr("아카이브");
    },
    path: "/archive/",
    group: "워크스페이스",
    icon: Archive,
    roles: all,
    primary: all,
    get description() {
      return tr("보관한 자료의 복원과 영구 삭제");
    },
    p: "공통",
  },
  {
    id: "programs",
    get title() {
      return tr("프로그램");
    },
    path: "/programs/",
    group: "제작",
    icon: FolderKanban,
    roles: creative,
    primary: ["production", "design", "editorial"],
    get description() {
      return tr("프로그램별 디자인과 방송 준비를 한곳에서 확인합니다.");
    },
    p: "P04",
    get action() {
      return tr("새 프로그램");
    },
  },
  {
    id: "cuesheets",
    get title() {
      return tr("큐시트");
    },
    path: "/cuesheets/",
    group: "제작",
    icon: ClipboardList,
    roles: creative,
    primary: ["production", "design", "editorial", "playout"],
    get description() {
      return tr("방송일과 프로그램으로 제작 큐시트를 찾습니다.");
    },
    p: "P05",
    get action() {
      return tr("새 큐시트");
    },
  },
  {
    id: "playout",
    get title() {
      return tr("송출 프로젝트");
    },
    path: "/playout/",
    group: "제작",
    icon: Radio,
    roles: ["production", "design", "editorial", "playout", "technical"],
    primary: ["production", "design", "editorial", "playout", "technical"],
    get description() {
      return tr("방송별 준비 상태와 출력 대상을 확인합니다.");
    },
    p: "P07",
  },
  {
    id: "review",
    get title() {
      return tr("검토함");
    },
    path: "/reviews/",
    group: "제작",
    icon: CheckCheck,
    roles: ["production", "design", "editorial"],
    primary: [],
    get description() {
      return tr("확인이 필요한 큐시트와 방송 그래픽");
    },
    p: "P41 · 검토 진입",
  },
  {
    id: "graphics",
    get title() {
      return tr("그래픽 원본");
    },
    path: "/graphics/",
    group: "라이브러리",
    icon: Layers,
    roles: creative,
    primary: ["design"],
    get description() {
      return tr("프로그램에 사용하는 방송 그래픽 원본을 찾습니다.");
    },
    p: "P13",
    kind: "visual",
  },
  {
    id: "html",
    get title() {
      return tr("HTML 그래픽");
    },
    path: "/html-graphics/",
    group: "라이브러리",
    icon: Braces,
    roles: ["design", "technical"],
    primary: ["design"],
    get description() {
      return tr("코드로 제작한 방송 그래픽을 확인합니다.");
    },
    p: "P15",
    kind: "visual",
  },
  {
    id: "bundles",
    get title() {
      return tr("그래픽 묶음");
    },
    path: "/bundles/",
    group: "라이브러리",
    icon: Blocks,
    roles: creative,
    primary: ["production", "design"],
    get description() {
      return tr("함께 사용하는 그래픽 구성을 탐색합니다.");
    },
    p: "P20",
    kind: "visual",
  },
  {
    id: "images",
    get title() {
      return tr("이미지·자산");
    },
    path: "/assets/",
    group: "라이브러리",
    icon: Image,
    roles: creative,
    primary: ["design"],
    get description() {
      return tr("프로그램별 이미지와 제작 자산");
    },
    p: "P24",
    kind: "visual",
  },
  {
    id: "fonts",
    get title() {
      return tr("폰트");
    },
    path: "/fonts/",
    group: "라이브러리",
    icon: Type,
    roles: ["production", "design", "technical"],
    primary: ["design"],
    get description() {
      return tr("방송 그래픽에 사용하는 서체와 이용 정보");
    },
    p: "P25",
    kind: "visual",
  },
  {
    id: "grids",
    get title() {
      return tr("그리드 가이드");
    },
    path: "/grids/",
    group: "라이브러리",
    icon: Grid2X2,
    roles: ["design"],
    primary: ["design"],
    get description() {
      return tr("출력 크기와 안전 영역의 기준");
    },
    p: "P17",
    kind: "visual",
  },
  {
    id: "newsroom",
    get title() {
      return tr("보도정보");
    },
    path: "/newsroom/",
    group: "제작 도구",
    icon: BookOpen,
    roles: ["production", "editorial"],
    primary: ["production", "editorial"],
    get description() {
      return tr("수신한 보도정보의 검토와 제작 준비");
    },
    p: "P08",
  },
  {
    id: "data-cuesheets",
    get title() {
      return tr("표 데이터");
    },
    path: "/tools/data-cuesheets/",
    group: "제작 도구",
    icon: FileSpreadsheet,
    roles: ["production"],
    primary: [],
    get description() {
      return tr("표에서 큐시트로 가져올 자료");
    },
    p: "P10",
  },
  {
    id: "ai-cuesheets",
    get title() {
      return tr("AI 큐시트");
    },
    path: "/tools/ai-cuesheets/",
    group: "제작 도구",
    icon: Sparkles,
    roles: ["production", "editorial"],
    primary: [],
    get description() {
      return tr("생성 요청과 검토할 초안");
    },
    p: "P11",
  },
  {
    id: "live-studio",
    get title() {
      return tr("라이브 퀵 스튜디오");
    },
    path: "/live-studio/",
    group: "제작 도구",
    icon: Radio,
    roles: ["production", "editorial", "design", "playout", "admin"],
    primary: [],
    get description() {
      return tr("카메라 구도·AI 자막 제안·승인 큐·OBS 원클릭 송출 허브");
    },
    p: "P11B",
  },
  {
    id: "show-builder",
    get title() {
      return tr("AI 쇼 빌더");
    },
    path: "/show-builder/",
    group: "제작 도구",
    icon: Workflow,
    roles: ["production", "editorial", "design", "playout", "admin"],
    primary: [],
    get description() {
      return tr(
        "대본 분할·테마 랜덤·지능형 레이아웃 기반 4단계 쇼 패키지 빌더",
      );
    },
    p: "P11C",
  },
  {
    id: "tagging",
    get title() {
      return tr("그래픽 태깅");
    },
    path: "/tools/tagging/",
    group: "제작 도구",
    icon: Tags,
    roles: ["design"],
    primary: [],
    get description() {
      return tr("의미와 입력 항목을 정리할 그래픽");
    },
    p: "P12",
  },
  {
    id: "whiteboards",
    get title() {
      return tr("판서");
    },
    path: "/whiteboards/",
    group: "제작 도구",
    icon: PencilRuler,
    roles: ["production", "design", "playout"],
    primary: [],
    get description() {
      return tr("설명과 해설에 사용할 판서 자료");
    },
    p: "P22",
    kind: "visual",
  },
  {
    id: "characters",
    get title() {
      return tr("캐릭터");
    },
    path: "/characters/",
    group: "제작 도구",
    icon: AudioLines,
    roles: ["design", "playout"],
    primary: [],
    get description() {
      return tr("프로그램별 캐릭터와 동작 목록");
    },
    p: "P26",
    kind: "visual",
  },
  {
    id: "datasources",
    get title() {
      return tr("데이터 소스");
    },
    path: "/settings/datasources/",
    group: "운영 관리",
    icon: Database,
    roles: ["technical"],
    primary: ["technical"],
    get description() {
      return tr("보도정보와 외부 데이터의 연결 상태");
    },
    p: "P27",
  },
  {
    id: "members",
    get title() {
      return tr("구성원·권한");
    },
    path: "/settings/members/",
    group: "운영 관리",
    icon: Users,
    roles: [],
    primary: [],
    get description() {
      return tr("작업공간 구성원과 맡은 업무");
    },
    p: "P28 · 구성원",
    kind: "people",
  },
  {
    id: "ai-settings",
    get title() {
      return tr("AI 작업 설정");
    },
    path: "/settings/ai/",
    group: "운영 관리",
    icon: Workflow,
    roles: ["technical"],
    primary: ["technical"],
    get description() {
      return tr("제작 지원 작업별 설정과 사용 현황");
    },
    p: "P28 · AI 설정",
  },
  {
    id: "ai-models",
    get title() {
      return tr("AI 모델 관리");
    },
    path: "/settings/ai-models/",
    group: "운영 관리",
    icon: Bot,
    roles: ["technical"],
    primary: ["technical"],
    get description() {
      return tr("AI 모델의 능력과 API 키 연결을 관리합니다.");
    },
    p: "P28 · AI 모델",
  },
  {
    id: "api-keys",
    get title() {
      return tr("API 키 관리");
    },
    path: "/settings/api-keys/",
    group: "운영 관리",
    icon: KeyRound,
    roles: ["technical"],
    primary: ["technical"],
    get description() {
      return tr("제공사별 API 키와 연결 모델을 관리합니다.");
    },
    p: "P28 · API 키",
  },
  {
    id: "devices",
    get title() {
      return tr("연동·출력 장비");
    },
    path: "/settings/devices/",
    group: "운영 관리",
    icon: Cable,
    roles: ["technical", "playout"],
    primary: ["technical", "playout"],
    get description() {
      return tr("출력 대상과 연결 상태");
    },
    p: "P28 · 장비",
  },
  {
    id: "diagnostics",
    get title() {
      return tr("기술 진단·기록");
    },
    path: "/settings/diagnostics/",
    group: "운영 관리",
    icon: ScanLine,
    roles: ["technical"],
    primary: ["technical"],
    get description() {
      return tr("연동 점검과 최근 작업 기록");
    },
    p: "P43",
  },
  {
    id: "marketplace",
    get title() {
      return tr("패키지 탐색");
    },
    path: "/marketplace/",
    group: "확장",
    icon: ShoppingBag,
    roles: ["design", "technical"],
    primary: [],
    get description() {
      return tr("공유된 방송 그래픽 패키지");
    },
    p: "P32",
    kind: "visual",
  },
  {
    id: "data-products",
    get title() {
      return tr("공식 데이터");
    },
    path: "/marketplace/data-products/",
    group: "확장",
    icon: Database,
    roles: ["production", "technical"],
    primary: [],
    get description() {
      return tr("활용할 수 있는 데이터 상품");
    },
    p: "P34",
  },
  {
    id: "installations",
    get title() {
      return tr("설치 관리");
    },
    path: "/installations/",
    group: "확장",
    icon: Boxes,
    roles: ["technical"],
    primary: ["technical"],
    get description() {
      return tr("설치한 패키지와 연결 현황");
    },
    p: "P36",
  },
  {
    id: "mobile",
    get title() {
      return tr("모바일 원격");
    },
    path: "/mobile-remote/",
    group: "확장",
    icon: Smartphone,
    roles: ["technical", "playout"],
    primary: [],
    get description() {
      return tr("원격 조작에 사용할 설치 목록");
    },
    p: "P29",
  },
  {
    id: "communication",
    get title() {
      return tr("알림·소통");
    },
    path: "/communication/",
    group: "워크스페이스",
    icon: Bell,
    roles: all,
    primary: all,
    get description() {
      return tr("나에게 온 알림과 팀의 이야기");
    },
    p: "P41",
  },
  {
    id: "preferences",
    get title() {
      return tr("개인 설정");
    },
    path: "/preferences/",
    group: "워크스페이스",
    icon: Settings2,
    roles: all,
    primary: [],
    get description() {
      return tr("나의 화면과 메뉴 구성");
    },
    p: "P42",
    kind: "settings",
  },
  {
    id: "workspaces",
    get title() {
      return tr("작업공간");
    },
    path: "/workspaces/",
    group: "워크스페이스",
    icon: LayoutGrid,
    roles: all,
    primary: [],
    get description() {
      return tr("함께 작업할 공간을 선택합니다.");
    },
    p: "P40",
  },
  {
    id: "all-pages",
    get title() {
      return tr("전체 메뉴");
    },
    path: "/pages/",
    group: "워크스페이스",
    icon: LayoutGrid,
    roles: all,
    primary: [],
    get description() {
      return tr("현재 사용자가 이용할 수 있는 페이지");
    },
    p: "화면 지도",
  },
];
export function allowed(page: PageDef, person: { roles: Role[] }) {
  return (
    person.roles.includes("admin") ||
    page.roles.some((role) => person.roles.includes(role))
  );
}
export function defaultMenu(page: PageDef, person: { roles: Role[] }) {
  return (
    allowed(page, person) &&
    (page.primary.some((role) => person.roles.includes(role)) ||
      (person.roles.includes("admin") &&
        ["제작", "운영 관리"].includes(page.group)))
  );
}
export const pageById = (id: string) =>
  pages.find((page) => page.id === id) ??
  (() => {
    throw new Error(`Unknown page: ${id}`);
  })();
export const roleHomes: Record<
  Role,
  {
    title: string;
    sub: string;
    primary: string;
    label: string;
    icon: LucideIcon;
  }
> = {
  production: {
    get title() {
      return tr("오늘의 방송, 함께 준비해요.");
    },
    sub: "방송 준비와 팀의 진행 상황을 확인하세요.",
    primary: "cuesheets",
    get label() {
      return tr("큐시트 보기");
    },
    icon: ClipboardList,
  },
  design: {
    get title() {
      return tr("좋은 화면을 만드는 시간.");
    },
    sub: "PD·기자가 준비한 방송 내용과 디자인 요청을 확인하세요.",
    primary: "graphics",
    get label() {
      return tr("그래픽 원본 보기");
    },
    icon: Palette,
  },
  editorial: {
    get title() {
      return tr("방송의 순서와 내용을 준비해요.");
    },
    sub: "큐시트 순서와 그래픽 문구를 준비하고 디자이너와 공유하세요.",
    primary: "cuesheets",
    get label() {
      return tr("큐시트 보기");
    },
    icon: ClipboardList,
  },
  playout: {
    get title() {
      return tr("오늘의 방송을 이어갑니다.");
    },
    sub: "송출 프로젝트와 준비 상태를 확인하세요.",
    primary: "playout",
    get label() {
      return tr("송출 프로젝트 보기");
    },
    icon: Radio,
  },
  technical: {
    get title() {
      return tr("안정적인 방송의 시작.");
    },
    sub: "출력 장비와 연동 점검을 확인하세요.",
    primary: "devices",
    get label() {
      return tr("장비 상태 보기");
    },
    icon: Monitor,
  },
  admin: {
    get title() {
      return tr("팀의 작업을 한눈에.");
    },
    sub: "구성원과 작업공간의 운영 현황을 확인하세요.",
    primary: "members",
    get label() {
      return tr("구성원 보기");
    },
    icon: Users,
  },
};

export const laterPages = [
  ["P06", "제작 큐시트 편집"],
  ["P09", "보도정보 상세"],
  ["P14", "원본 그래픽 편집"],
  ["P16", "HTML 코드 편집"],
  ["P18·19", "그리드 생성·편집"],
  ["P21", "묶음 편집"],
  ["P23", "판서 편집"],
  ["P30", "송출 컨트롤러"],
  ["P31", "일반 출력"],
  ["P33", "패키지 상세·설치"],
  ["P35", "공식 데이터 상세"],
  ["P37", "설치·링크 관리"],
  ["P38·39", "토큰 원격 조작·출력"],
  ["P01·02", "실제 로그인·가입"],
];
