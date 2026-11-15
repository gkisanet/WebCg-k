import { TriangleAlert } from "lucide-react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import type { GraphicDocument } from "./graphic-document";
import { textOverflowMessage } from "./graphic-text";
import { useGraphicText } from "./graphic-text-browser";

export function GraphicTextWarnings({
  document: doc,
  onSelect,
}: {
  document: GraphicDocument;
  onSelect?: (id: string) => void;
}) {
  useLocale();
  const text = useGraphicText(doc);
  if (text.formattingError)
    return (
      <div className="ga-text-warning" role="status">
        {tr(
          "문구가 변경되어 부분 서식의 적용 범위를 다시 확인해야 합니다. 제작 원문과 서식은 보존됩니다.",
        )}
      </div>
    );
  if (text.measurementError)
    return (
      <div className="ga-text-warning" role="status">
        {tr("이 브라우저에서는 자간을 포함한 문구 맞춤을 확인할 수 없습니다.")}
      </div>
    );
  if (
    text.fontError &&
    doc.elements.some((node) => node.type === "text" && !node.hidden)
  )
    return (
      <div className="ga-text-warning" role="status">
        {tr("서체를 불러오지 못해 문구 맞춤을 확인할 수 없습니다.")}
        <Button variant="ghost" size="sm" onClick={text.retryFonts}>
          {tr("서체 다시 불러오기")}
        </Button>
      </div>
    );
  if (!text.ready)
    return (
      <div className="ga-text-warning" role="status">
        {tr("서체를 불러오는 중입니다.")}
      </div>
    );
  const flow = doc.groups.find((g) => {
    const frame = g.frame;
    return (
      g.flow &&
      frame &&
      doc.elements.some(
        (n) =>
          n.groupId === g.id &&
          (n.x + n.width > frame.baseWidth + 0.01 ||
            (text.layouts.get(n.id)?.lines.length ?? 0) > 1),
      )
    );
  });
  if (flow)
    return (
      <div className="ga-text-warning" role="status">
        <TriangleAlert size={15} />
        <button type="button" onClick={() => onSelect?.(flow.id)}>
          {tr("가로 자동 배치 넘침 · 문구의 줄바꿈과 그룹 너비를 확인하세요.")}
        </button>
      </div>
    );
  const problems = doc.elements.flatMap((node) => {
    const layout = text.layouts.get(node.id);
    return text.ready && layout?.overflow
      ? [{ id: node.id, message: textOverflowMessage(node, layout) }]
      : [];
  });
  const first = problems[0];
  if (!first) return null;
  return (
    <div
      className="ga-text-warning"
      role="status"
      title={problems.map((p) => p.message).join("\n")}
    >
      <TriangleAlert size={15} aria-hidden="true" />
      {onSelect ? (
        <button
          type="button"
          aria-label={tr("넘치는 문구 선택: {{value0}}", {
            value0: first.message,
          })}
          onClick={() => onSelect(first.id)}
        >
          {tr("문구 넘침 {{value0}}개 · {{value1}}", {
            value0: problems.length,
            value1: first.message,
          })}
        </button>
      ) : (
        <span>
          {tr("문구 넘침 {{value0}}개 · {{value1}}", {
            value0: problems.length,
            value1: first.message,
          })}
        </span>
      )}
    </div>
  );
}
