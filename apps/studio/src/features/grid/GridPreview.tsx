import { tr, useLocale } from "../../i18n";
import { type GridDocument, gridLayout } from "./grid-model";

export function GridPreview({
  grid,
  title,
}: {
  grid: GridDocument;
  title: string;
}) {
  useLocale();
  return (
    <div
      className="grid-preview"
      role="img"
      aria-label={tr("{{value0}} 그리드 예시 미리보기", { value0: title })}
    >
      <svg
        className="grid-preview-svg"
        viewBox={`0 0 ${grid.width} ${grid.height}`}
        preserveAspectRatio="xMidYMid meet"
        aria-hidden="true"
      >
        <g>
          <rect
            className="grid-preview-sheet"
            width={grid.width}
            height={grid.height}
            fill="#23332f"
          />
          {gridLayout(grid.root).areas.map((area, i) => (
            <g key={area.node.id}>
              <rect
                className="grid-preview-area"
                x={area.x * grid.width}
                y={area.y * grid.height}
                width={area.width * grid.width}
                height={area.height * grid.height}
                fill="none"
                stroke="#b0c8bc80"
                vectorEffect="non-scaling-stroke"
              />
              <text
                x={(area.x + area.width / 2) * grid.width}
                y={(area.y + area.height / 2) * grid.height}
                textAnchor="middle"
                dominantBaseline="middle"
                fill="#c6dace"
                fontSize={grid.height / 15}
              >
                {String(i + 1).padStart(2, "0")}
              </text>
            </g>
          ))}
          {grid.showSafe && (
            <rect
              className="grid-preview-safe"
              x={(grid.width * grid.safe) / 100}
              y={(grid.height * grid.safe) / 100}
              width={grid.width * (1 - grid.safe / 50)}
              height={grid.height * (1 - grid.safe / 50)}
              fill="none"
              stroke="#e4c68780"
              strokeDasharray="4 3"
              vectorEffect="non-scaling-stroke"
            />
          )}
        </g>
      </svg>
      <span className="grid-preview-size">
        {grid.width} × {grid.height}
      </span>
    </div>
  );
}
