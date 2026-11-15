import type { PlayoutExecute } from "@webcg/contracts";

/** All execution surfaces describe the same accepted command. */
export const playoutCommandLabels = {
  take: "내보내기",
  out: "종료",
  next: "다음 단계",
  "html-control": "HTML 조작",
  whiteboard: "판서 출력",
  update: "현재 출력 갱신",
  cut: "즉시 끄기",
  position: "현재 위치 송출",
} satisfies Record<PlayoutExecute["command"]["kind"], string>;
