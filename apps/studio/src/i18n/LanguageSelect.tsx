import { Languages } from "lucide-react";
import { useState } from "react";
import { setLocale, tr, useLocale } from ".";
import "./language-select.css";

export function LanguageSelect() {
  const locale = useLocale();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="language-preference">
      <label className="language-select">
        <Languages size={16} aria-hidden="true" />
        <span>{tr("표시 언어")}</span>
        <select
          aria-label={tr("표시 언어")}
          aria-busy={busy}
          disabled={busy}
          value={locale}
          onChange={async (event) => {
            const next = event.target.value === "en" ? "en" : "ko";
            setBusy(true);
            setError("");
            try {
              const { saved } = await setLocale(next);
              if (!saved) setError("언어 설정은 현재 창에서만 유지됩니다.");
            } catch {
              setError("영어 번역을 불러오지 못했습니다. 다시 시도해 주세요.");
            } finally {
              setBusy(false);
            }
          }}
        >
          <option value="ko" lang="ko">
            한국어
          </option>
          <option value="en" lang="en">
            English
          </option>
        </select>
      </label>
      {error && <small role="status">{tr(error)}</small>}
    </div>
  );
}
