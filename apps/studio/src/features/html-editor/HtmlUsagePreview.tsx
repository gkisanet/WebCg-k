import { tr, useLocale } from "../../i18n";
import { type Cue, usePrograms } from "../program/program-data";
import { HtmlPlayback } from "./HtmlPlayback";
import { htmlUsage } from "./html-publication";

export function HtmlUsagePreview({ entry }: { entry: Cue["entries"][number] }) {
  useLocale();
  const { data } = usePrograms();
  try {
    const { doc, values, step } = htmlUsage(data, entry);
    return (
      <div data-graphic-ref={`${entry.ref.graphicId}:r${entry.ref.revision}`}>
        <HtmlPlayback
          key={`${entry.id}:${entry.ref.graphicId}:${entry.ref.revision}`}
          doc={doc}
          values={values}
          step={step}
        />
      </div>
    );
  } catch (error) {
    return (
      <p role="alert">
        {error instanceof Error ? error.message : tr("HTML 입력을 확인하세요.")}
      </p>
    );
  }
}
