import { tr, useLocale } from "../i18n";
import { Badge } from "./ui/badge";

export function Status({ children }: { children: string }) {
  useLocale();
  const tone = /송출 중|on air|on-air/i.test(children)
    ? "live"
    : /대기|요청|점검|필요|안 읽음|넘침|미입력|그래픽 없음|연결 확인|waiting|pending|requested|check|needed|required|unread|overflow|missing|no graphics/i.test(
          children,
        )
      ? "warning"
      : /작성|준비 중|준비 전|작업 중|확인 중|리허설|미정|draft|preparing|in progress|rehearsal|unscheduled/i.test(
            children,
          )
        ? "neutral"
        : "positive";
  return (
    <Badge variant="outline" className={`status ${tone}`}>
      <span className="status-dot" />
      {tr(children)}
    </Badge>
  );
}
