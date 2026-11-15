import { lazy, Suspense } from "react";
import { GraphicPreview } from "../../components/ui";
import { tr, useLocale } from "../../i18n";
import { GraphicTextWarnings } from "../graphic-editor/GraphicTextWarnings";
import {
  type UsageEntry,
  usageDocument,
} from "../graphic-editor/graphic-usage";
import { usePrograms } from "../program/program-data";

const HtmlUsagePreview = lazy(() =>
  import("../html-editor/HtmlUsagePreview").then((m) => ({
    default: m.HtmlUsagePreview,
  })),
);

/** The item dialog, cue preview and captured project entries resolve the same pinned document. */
export function UsagePreview({
  entry,
  title,
}: {
  entry: UsageEntry;
  title: string;
}) {
  useLocale();
  const { data } = usePrograms();
  if (entry.ref.kind === "html")
    return (
      <Suspense fallback={<p>{tr("HTML 미리보기 준비 중")}</p>}>
        <HtmlUsagePreview entry={entry} />
      </Suspense>
    );
  try {
    const doc = usageDocument(data, entry);
    return (
      <div
        className="usage-preview"
        data-graphic-ref={`${entry.ref.graphicId}:r${entry.ref.revision}`}
      >
        <GraphicPreview title={title} document={doc} />
        <GraphicTextWarnings document={doc} />
      </div>
    );
  } catch {
    return <p role="alert">{tr("연결된 게시본을 찾을 수 없습니다.")}</p>;
  }
}
