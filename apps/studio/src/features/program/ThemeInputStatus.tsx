import { tr, useLocale } from "../../i18n";

/** Inline status only; details remain collapsed until the operator asks for them. */
export function ThemeInputStatus({ issues }: { issues?: string[] }) {
  useLocale();
  if (!issues) return <small role="status">{tr("입력 확인 중")}</small>;
  if (!issues.length) return <small>{tr("입력 일치")}</small>;
  return (
    <details className="theme-input-status">
      <summary>
        {tr("입력 확인 필요")} · {issues.length}
      </summary>
      <ul>
        {issues.map((message) => (
          <li key={message}>{tr(message)}</li>
        ))}
      </ul>
      <p>
        {tr(
          "초안 저장은 가능합니다. 입력 연결 또는 원본을 수정한 뒤 게시하세요.",
        )}
      </p>
    </details>
  );
}
