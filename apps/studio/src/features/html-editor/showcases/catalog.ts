import {
  htmlElectionExample,
  htmlPhotoExample,
  htmlTickerExample,
} from "../html-operator-examples";
import { debateShowcase } from "./debate";
import { footballPlayerShowcase } from "./football-player";
import { footballTacticsShowcase } from "./football-tactics";
import { showcaseDocument } from "./shared";
import { tennisShowcase } from "./tennis";

export const htmlShowcases = [
  {
    id: "football-player",
    presentation: "full-frame",
    title: "축구 선수 소개",
    english: "PLAYER SPOTLIGHT",
    category: "FOOTBALL / 01",
    description:
      "선수 컷아웃, 초대형 타이포그래피, 프로필과 시즌 기록을 잇는 시네마틱 소개.",
    features: [
      "선수 사진·이름·소속·등번호·강조색을 바꿔 보세요.",
      "다음 단계에서 프로필과 시즌 기록이 나타납니다.",
      "포지션·주발 선택, 주장 토글, 득점·도움 버튼이 연결됩니다.",
    ],
    prompt:
      "축구 선수 소개. 전체 화면 1920×1080. 딥 네이비와 라임, 선수 컷아웃과 초대형 영문 이름으로 국제 스포츠 중계 수준의 화면을 만들어 주세요. 이름·사진·팀·등번호·국가·포지션·주발·득점·도움·최고 속도·강조색을 입력할 수 있게 해 주세요. 스텝은 히어로 소개 → 프로필 → 시즌 기록. 포지션·주발은 선택 버튼, 주장은 토글, 득점·도움은 증감 버튼으로 연결해 주세요. IN은 사진과 텍스트가 순서대로 등장, OUT은 짧은 페이드, CUT은 즉시 숨김. 모든 모션은 settle로 즉시 완성 상태를 표시하고 모션 줄이기 설정을 존중해 주세요.",
    create: footballPlayerShowcase,
  },
  {
    id: "football-tactics",
    presentation: "full-frame",
    title: "축구 전술 분석",
    english: "THE GAME PLAN",
    category: "FOOTBALL / 02",
    description:
      "11명 선수, 입체 피치, 포메이션 전환과 패스 동선으로 읽는 경기의 다음 장면.",
    features: [
      "4-3-3 / 4-2-3-1 / 3-4-3을 고르면 11명 위치가 전환됩니다.",
      "다음 단계에서 빌드업·전방 압박·역습과 패스 흐름을 비교하세요.",
      "공간 분석·패스 동선을 토글하고, 등번호로 키 플레이어를 지정하세요.",
    ],
    prompt:
      "축구 전술 분석. 전체 화면 1920×1080. 딥 틸과 라임, 입체 축구장과 11명 선수 마커, 대담한 에디토리얼 타이포그래피. 팀·감독·경기·11줄 선발 명단·주목 등번호·해설·강조색을 입력받으세요. 포메이션 선택 4-3-3/4-2-3-1/3-4-3에 따라 선수 위치를 실제로 전환하고, 빌드업/전방 압박/역습 선택으로 전진 위치와 동선을 바꿔 주세요. 공간 분석과 패스 동선은 토글. 스텝은 선발 배치 → 전술 동선 → 키 플레이어. IN은 피치와 제목 순차 등장, 포메이션 변경은 부드러운 위치 이동, OUT은 짧은 페이드. CUT/settle과 모션 줄이기를 지원해 주세요.",
    create: footballTacticsShowcase,
  },
  {
    id: "tennis",
    presentation: "overlay",
    title: "테니스 매치 보드",
    english: "EVERY POINT MATTERS",
    category: "TENNIS / 03",
    description:
      "경기 화면을 보존하는 투명 배경의 하단 점수판. 포인트·게임·세트·서브권을 간결하게 표시합니다.",
    features: [
      "포인트·게임·세트 기록을 수동 입력하며, 서브권과 점수 강조를 선택합니다.",
      "일반 포인트와 타이브레이크 점수, 브레이크·세트·매치 포인트를 표현합니다.",
      "다음 단계에서 에이스·첫 서브 통계와 선택한 승자의 결과 화면을 보세요.",
    ],
    prompt:
      "테니스 방송 오버레이. 1920×1080 투명 캔버스의 좌측 하단 안전 영역에 약620px 폭의 작은 점수판만 배치하세요. 전체 배경·큰 제목·웹페이지 패널·장식은 넣지 말고 중계 영상을 90% 이상 보존하세요. 딥 그린과 라임으로 작은 점수판 안에서 점수 위계를 표현하세요. 선수 이름·국가·시드·세트별 게임·현재 게임·포인트·경과 시간·에이스·첫 서브 성공률·해설·강조색을 입력받으세요. 공식 자동 판정 없이 운영자가 점수를 명시적으로 입력하는 구조. 일반 포인트는 0/15/30/40/AD 선택, 타이브레이크는 정수 증감. 서브권·경기 상황·승자는 선택 버튼, 해설 표시는 토글, 포인트 초기화는 일괄 버튼. 스텝은 스코어 → 통계 → 결과. IN 순차 등장, 점수 변경은 짧은 롤업, OUT 페이드, CUT 즉시 숨김. settle과 모션 줄이기 지원.",
    create: tennisShowcase,
  },
  {
    id: "debate",
    presentation: "overlay",
    title: "토론회 스피킹 클록",
    english: "THE FORUM",
    category: "PUBLIC DEBATE / 04",
    description:
      "얼굴을 가리지 않는 투명 하단 띠. 두 사람의 독립 시간·발언권·마감 경고를 표시합니다.",
    features: [
      "타이머 진행을 켜고 발언권 A/B를 전환하면 각자의 남은 시간을 유지합니다.",
      "배정 시간을 ±30초로 조정하고, 마감 경고 기준·이름·주제를 바꿔 보세요.",
      "두 사람/발언자만 배치를 선택합니다. 퇴장·CUT은 화면만 숨깁니다. 시간을 멈추려면 진행을 끄세요.",
    ],
    prompt:
      "토론회 스피킹 클록. 1920×1080 투명 캔버스 하단 안전 영역에 약150px 높이의 띠를 배치하고 얼굴과 상단80%를 비워 두세요. 이름40px·시간72px 이상, 주제26px·소속20px 정도로 크게 표시하세요. 두 발언자의 이름·소속·남은 시간, 한 줄 주제·현재 단계·진행 상태만 표시하고 영문 장식·직함·행사명·진행자 설명은 생략하세요. 두 사람/발언자만 배치, 발언권 A/B 선택, 진행/일시정지, 개별 배정 시간±30초, 두 시간 초기화를 제공하세요. timer-group으로 누적 시간·시작 시각을 함께 갱신하고 graphic.now() 기준으로 계산하세요. 주제 수정은 시간을 초기화하지 않습니다. 0에서 정지하고 마감 경고 기준 이하에서는 경고색을 표시하세요. 단계는 모두 발언 → 주제 토론 → 사용 시간. settle에서도 진행 입력을 반영하고 OUT/CUT은 화면만 숨깁니다. dispose에서 반복을 정리하고 모션 줄이기를 지원하세요.",
    create: debateShowcase,
  },
  {
    id: "news-ticker",
    presentation: "overlay",
    title: "하단 자동 스크롤 자막",
    english: "NEWS TICKER",
    category: "NEWS / 01",
    description:
      "문구 표와 속도·방향·교체 시점, 시작·정지·이어가기를 직접 조작합니다.",
    features: [
      "문구 행 추가·삭제·순서 변경·엑셀 붙여넣기 후 표 입력 적용.",
      "다음 반복에서 교체하거나 즉시 반영합니다. 정지 중 다음 반복 교체는 이어가기 후 반영됩니다.",
      "송출 화면에서 PVW 확인 후 PGM 갱신. 처음으로 버튼은 위치를 초기화하고 정지합니다.",
    ],
    prompt:
      "1920×1080. CUT은 즉시 숨김, settle은 IN 없이 표시하고 진행 입력에 따라 스크롤을 재생. 하단 자동 스크롤 자막의 기존 문구 표와 숫자 조건, 조작을 보존하세요.",
    create: () => showcaseDocument(htmlTickerExample()),
  },
  {
    id: "election-results",
    presentation: "full-frame",
    title: "지역별 투표 그래프",
    english: "ELECTION RESULTS",
    category: "NEWS / 02",
    description:
      "후보·정당·득표수·득표율·상태를 표로 입력하고 지역별로 표시합니다.",
    features: [
      "한 화면 최대 6명. 지역 이름을 입력해 표시할 지역을 선택하세요.",
      "지역별 득표율 합계 100% 초과, 음수·소수 득표수는 적용하지 않습니다.",
      "엑셀의 머리글·천 단위 쉼표·% 기호를 제외하고 열 순서대로 붙여넣으세요.",
    ],
    prompt:
      "1920×1080. CUT은 즉시 숨김, settle은 즉시 표시. 지역별 후보 표와 숫자·합계 검증을 보존한 투표 그래프를 수정하세요.",
    create: () => showcaseDocument(htmlElectionExample()),
  },
  {
    id: "news-photo",
    presentation: "full-frame",
    title: "사진·설명 방송 그래픽",
    english: "PHOTO STORY",
    category: "NEWS / 03",
    description:
      "자산함에서 사진을 선택하고 제목·설명·출처와 화면 맞춤을 조작합니다.",
    features: [
      "편집기와 큐시트·송출 준비 화면에서 같은 등록 사진을 재사용합니다.",
      "원본 전체/화면 채우기와 가로·세로 중심을 조절합니다.",
      "사진 변경은 PVW 확인 후 PGM에 적용합니다. 방송 중 원본 자산을 교체하지 않습니다.",
    ],
    prompt:
      "1920×1080 사진·설명 방송 그래픽. 기존 image 필드와 자산 연결을 유지하세요. CUT은 즉시 숨김, settle은 최종 상태를 표시하세요.",
    create: () => showcaseDocument(htmlPhotoExample()),
  },
] as const;

export type HtmlShowcaseId = (typeof htmlShowcases)[number]["id"];
