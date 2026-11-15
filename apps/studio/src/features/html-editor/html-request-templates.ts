import { tr } from "../../i18n";
import { type HtmlDocument, htmlTargets } from "./html-graphic-document.ts";

export const HTML_AI_REQUEST_MAX_LENGTH = 8000;
export const htmlRequestTemplates = [
  {
    id: "basic",
    get label() {
      return tr("기본 방송 그래픽");
    },
    summary: "이름·직함과 상세 내용을 두 단계로 보여주는 예시입니다.",
  },
  {
    id: "timer",
    get label() {
      return tr("토론 타이머");
    },
    summary: "발언자 선택·진행/일시정지·초기화 버튼이 있는 타이머 예시입니다.",
  },
  {
    id: "scoreboard",
    get label() {
      return tr("스코어보드");
    },
    summary: "점수 증감·경기 구간 선택·경기 종료 토글이 있는 예시입니다.",
  },
] as const;
export type HtmlRequestTemplateId = (typeof htmlRequestTemplates)[number]["id"];

export const htmlRequestScope = [
  {
    title: "색상·배치",
    text: "배경/글자/강조색을 #102B39처럼 지정하고, 투명 배경·정렬·여백·글자 크기를 설명하세요.",
  },
  {
    title: "IN · 등장 / OUT · 퇴장",
    text: "방향·이동 거리·시간·요소 순서를 요청하세요. 예: 아래에서 24px 이동하며 0.4초 등장, 0.25초 페이드 퇴장.",
  },
  {
    title: "CUT · 즉시 전환",
    text: "CUT은 모션 없이 즉시 표시·숨기는 동작입니다. 작업대의 ‘즉시 숨김’(CUT) 버튼은, 진행 중인 모션을 취소합니다.",
  },
  {
    title: "STEP · 단계",
    text: "최대 12단계의 표시 내용·유지할 요소·전환 모션을 번호로 적으세요. ‘다음’을 누르면 이동하고 완료된 모습은 유지합니다.",
  },
  {
    title: "입력값·조작 버튼",
    text: "문구·숫자·색상·선택값을 요청할 수 있습니다. 토글, 여러 옵션 중 선택, 숫자 증감, 여러 값 초기화를 조합하면 조작 UI가 만들어집니다.",
  },
  {
    title: "타이머·계산",
    text: "제한 시간, 시작/일시정지, 초기화, 0초일 때의 동작을 적으세요. 입력이 바뀔 때 유지할 시간·점수도 설명하세요.",
  },
] as const;

export function htmlRequestTemplate(
  document: Pick<HtmlDocument, "layout">,
  kind: HtmlRequestTemplateId = "basic",
) {
  const regions = htmlTargets(document.layout)
    .map((t, i) => `${i + 1}번 ${t.width} × ${t.height}px`)
    .join(", ");
  const purpose =
    kind === "timer"
      ? "토론회용 60초 카운트다운 타이머를 만들어 주세요."
      : kind === "scoreboard"
        ? "홈·원정 점수와 경기 구간을 보여주는 스포츠 스코어보드를 만들어 주세요."
        : "뉴스용 인물 소개 그래픽을 만들어 주세요. 차분하고 또렷한 분위기로 표현해 주세요.";
  const inputs =
    kind === "timer"
      ? "- 발언자: 찬성 / 반대 중 선택, 기본값 찬성\n- 제한 시간: 초 단위 숫자, 기본값 60초\n- 타이머: 기본값 일시정지, 00:00 형식으로 표시"
      : kind === "scoreboard"
        ? "- 홈 점수 / 원정 점수: 각각 숫자, 기본값 0\n- 경기 구간: 전반 / 후반 / 연장 중 선택, 기본값 전반\n- 경기 종료: 켜짐 / 꺼짐, 기본값 꺼짐"
        : "- 이름: 김민서 (방송 중 문구 변경 가능)\n- 직함: 경제부 기자 (방송 중 문구 변경 가능)\n- 상세 내용: 주요 경력 세 줄 (여러 줄 입력)";
  const steps =
    kind === "timer"
      ? "1. 대기: 발언자와 제한 시간 표시\n2. 발언: 같은 타이머를 크게 표시. 단계가 바뀌어도 경과 시간 유지\n- ‘다음’을 누를 때만 단계 이동. 0초가 되어도 자동으로 단계 이동하지 않기"
      : kind === "scoreboard"
        ? "1. 경기: 홈·원정 점수와 경기 구간 표시\n2. 결과: 같은 점수를 유지하며 경기 결과 제목 추가\n- ‘다음’을 누를 때만 단계 이동. 경기 종료 토글은 안내 문구만 변경"
        : "1. 소개: 이름과 직함 표시\n2. 상세: 이름과 직함은 유지하고 주요 경력 세 줄 추가\n- ‘다음’을 누를 때만 단계 이동. 내용 전환은 0.25초 페이드";
  const controls =
    kind === "timer"
      ? "- 발언자 선택 버튼: 찬성 / 반대\n- 진행 / 일시정지 토글: 멈춘 시점부터 이어서 진행\n- 시간 초기화 버튼: 진행을 멈추고 설정한 제한 시간으로 복원\n- 0초에서 멈추고 00:00 유지. 발언자나 단계 변경만으로 시간을 초기화하지 않기\n- 퇴장·CUT·실행 종료 시 시간 계산과 반복 작업 정리"
      : kind === "scoreboard"
        ? "- 홈 +1 / 홈 -1 / 원정 +1 / 원정 -1 버튼 (0~999 범위)\n- 경기 구간 선택 버튼: 전반 / 후반 / 연장\n- 경기 종료 토글: 켜면 ‘경기 종료’ 문구 표시\n- 점수 초기화 버튼: 두 점수를 동시에 0으로, 경기 종료는 꺼짐으로 변경"
        : "- 별도 조작 버튼은 만들지 않고 이름·직함·상세 내용 입력만 제공";
  return `[제작 목적]
${purpose}

[제작 영역]
- 현재 선택 영역 유지: ${regions}
- 영역 밖으로 나가지 않게 배치하고 긴 문구는 영역 안에서 읽히게 조정

[표시 내용·입력값]
${inputs}

[색상·배치]
- 배경: #102B39 (투명이 필요하면 ‘투명 배경’으로 변경)
- 글자: #FFFFFF / 강조색: #82DFCA
- 기본 서체 사용, 왼쪽 정렬, 영역 안쪽 여백 4%

[IN · 등장 모션]
- 아래에서 24px 이동하며 0.4초 페이드 인
- 배경 먼저, 문구는 0.1초 뒤 등장
- 완료한 모습은 다음 조작 전까지 유지

[STEP · 단계]
${steps}

[OUT · 퇴장 모션]
- 현재 단계에서 0.25초 페이드 아웃
- 퇴장 완료 후 화면에 남는 요소 없게 처리

[CUT · 즉시 전환]
- 모션 없이 즉시 표시·숨김, 진행 중인 모션 취소

[조작 버튼·계산 로직]
${controls}

[유지할 조건]
- 명시한 추가/변경 외에는 기존 입력 연결·기본값·단계와 수동 수정 유지
- 다른 입력 수정만으로 단계·시간·점수를 초기화하지 않기
- 외부 CDN·네트워크 요청 없이 동작
- 실제 송출의 자체 모션 사용 여부는 편집기 ‘단계’에서 별도로 선택`;
}

/** Preserve the user's text exactly and reject oversized additions without truncation. */
export function appendHtmlRequestTemplate(prompt: string, template: string) {
  const value = prompt ? `${prompt}\n\n${template}` : template;
  if (value.length > HTML_AI_REQUEST_MAX_LENGTH)
    throw new Error(
      "요청은 8,000자까지 작성할 수 있습니다. 기존 내용을 줄이거나 양식을 복사해 필요한 항목만 추가하세요.",
    );
  return value;
}
