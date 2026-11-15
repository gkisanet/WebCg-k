import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import {
  type HtmlPreviewControl,
  HtmlRuntimePreview,
  initialHtmlPreview,
} from "./HtmlRuntimePreview";
import type { HtmlDocument, HtmlValue } from "./html-graphic-document";
import "./html-cue.css";

export function HtmlPlayback({
  doc,
  values,
  step,
}: {
  doc: HtmlDocument;
  values: Record<string, HtmlValue>;
  step: string;
}) {
  useLocale();
  const control = useRef<HtmlPreviewControl | null>(null);
  const [status, setStatus] = useState(initialHtmlPreview);
  const appliedStart = useRef("");
  const ready = status.phase === "ready" && !status.busy && !status.outdated;
  const firstStep = doc.steps[0]?.id;
  useEffect(() => {
    const start = `${status.instance}:${step}`;
    if (ready && appliedStart.current !== start) {
      appliedStart.current = start;
      control.current?.run(step === firstStep ? "show" : "goto", { step });
    }
  }, [ready, status.instance, step, firstStep]);
  return (
    <div className="html-usage-preview">
      <HtmlRuntimePreview
        doc={doc}
        data={values}
        focused={false}
        guides={false}
        control={control}
        caption={tr("게시본 실행")}
        onStatus={setStatus}
      />
      <div className="html-playback-controls">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!ready}
          onClick={() =>
            control.current?.run(status.step === firstStep ? "show" : "goto", {
              step: status.step,
            })
          }
        >
          {tr("재생")}
        </Button>
        <select
          aria-label={tr("미리보기 단계")}
          value={status.step}
          disabled={!ready}
          onChange={(e) =>
            control.current?.run("goto", { step: e.target.value })
          }
        >
          {doc.steps.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </select>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={!ready}
          onClick={() => control.current?.run("out")}
        >
          {tr("퇴장")}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            appliedStart.current = "";
            control.current?.restart();
          }}
        >
          {tr("처음부터")}
        </Button>
      </div>
      {status.error && <p role="alert">{status.error}</p>}
    </div>
  );
}
