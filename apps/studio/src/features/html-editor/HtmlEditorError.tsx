import { type ErrorComponentProps, Link } from "@tanstack/react-router";
import { AlertCircle, RotateCcw } from "lucide-react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";

// Keep recovery outside the lazy editor module so it can render when that
// module fails to download. React.lazy retains a rejected import promise;
// resetting the route boundary alone cannot retry it reliably.
export function HtmlEditorError({ error }: ErrorComponentProps) {
  useLocale();
  return (
    <section
      className="missing-page hg-load-error"
      aria-labelledby="hg-load-title"
    >
      <AlertCircle size={34} strokeWidth={1.2} aria-hidden="true" />
      <h1 id="hg-load-title">{tr("HTML 에디터를 열지 못했습니다")}</h1>
      <p role="alert">
        {tr(
          "에디터를 다시 열어 주세요. 이 브라우저에 보관된 대화와 초안은 다시 불러옵니다.",
        )}
      </p>
      <div>
        <Button onClick={() => window.location.reload()}>
          <RotateCcw size={15} aria-hidden="true" />
          {tr("에디터 다시 열기")}
        </Button>
        <Button asChild variant="outline">
          <Link to="/html-graphics/">{tr("HTML 그래픽 목록")}</Link>
        </Button>
      </div>
      <details>
        <summary>{tr("오류 내용")}</summary>
        <pre>
          {error instanceof Error
            ? error.message
            : typeof error === "string"
              ? error
              : tr("오류 정보를 확인하지 못했습니다.")}
        </pre>
      </details>
    </section>
  );
}
