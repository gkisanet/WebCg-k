import { useId } from "react";
import { tr, useLocale } from "../../i18n";
import { type HtmlDocument, htmlTargets } from "./html-graphic-document";

// A lightweight saved-content illustration; list cards never run HTML or scripts.
export function HtmlGraphicThumbnail({
  doc,
  title,
}: {
  doc: HtmlDocument;
  title: string;
}) {
  useLocale();
  const id = useId();
  const targets = htmlTargets(doc.layout);
  const name = String(
    doc.values.personName ?? doc.values.headline ?? tr("HTML 그래픽"),
  );
  const detail = String(
    doc.values.jobTitle ?? doc.values.detail ?? tr("제작 전"),
  );
  const color = /--surface:\s*(#[0-9a-f]{6})/i.exec(doc.css)?.[1] ?? "#173b46";
  return (
    <svg
      className="hg-thumbnail"
      viewBox={`0 0 ${doc.layout.grid.width} ${doc.layout.grid.height}`}
      role="img"
      aria-label={tr("{{value0}} HTML 목업 예시 미리보기", { value0: title })}
    >
      <title>
        {tr("{{value0}} · 저장한 입력과 제작 영역", { value0: title })}
      </title>
      {targets.map((t, index) => (
        <g key={t.id}>
          <defs>
            <clipPath id={`${id}-${index}`}>
              <rect x={t.x} y={t.y} width={t.width} height={t.height} />
            </clipPath>
          </defs>
          <g clipPath={`url(#${id}-${index})`}>
            <rect
              x={t.x}
              y={t.y}
              width={t.width}
              height={t.height}
              fill={doc.html ? color : "#d0ded6"}
            />
            <rect
              x={t.x}
              y={t.y}
              width={Math.max(4, t.width * 0.008)}
              height={t.height}
              fill="#82dfca"
            />
            <text
              x={t.x + t.width * 0.07}
              y={t.y + t.height * 0.47}
              fill="#fff"
              fontSize={Math.min(t.width * 0.08, t.height * 0.25)}
              fontWeight="700"
            >
              {doc.html ? name : tr("제작 영역")}
            </text>
            <text
              x={t.x + t.width * 0.07}
              y={t.y + t.height * 0.68}
              fill="#c2dfd5"
              fontSize={Math.min(t.width * 0.035, t.height * 0.13)}
            >
              {detail.split("\n")[0]}
            </text>
          </g>
        </g>
      ))}
    </svg>
  );
}
