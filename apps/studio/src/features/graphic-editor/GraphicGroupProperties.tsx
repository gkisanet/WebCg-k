import { InputGroupInput } from "../../components/ui/input-group";
import { tr, useLocale } from "../../i18n";
import { GraphicAutoBoxProperties } from "./GraphicAutoBoxProperties";
import { GraphicBroadcastPresets } from "./GraphicBroadcastPresets";
import { GraphicNumber } from "./GraphicNumber";
import { GraphicPropertyField } from "./GraphicPropertyField";
import {
  patchGraphicAutoBoxFrame,
  setGraphicAutoBoxSize,
} from "./graphic-auto-box";
import type { GraphicDocument, GraphicGroup } from "./graphic-document";
import {
  graphicGroupFrame,
  groupIsLocked,
  patchGraphicGroup,
} from "./graphic-groups";
import { measuredLayout, useGraphicAutoBoxes } from "./graphic-text-browser";
import type { GraphicPaintController } from "./useGraphicPaint";

const anchors = [
  [0, 0, "왼쪽 위"],
  [0.5, 0, "위 가운데"],
  [1, 0, "오른쪽 위"],
  [0, 0.5, "왼쪽 가운데"],
  [0.5, 0.5, "가운데"],
  [1, 0.5, "오른쪽 가운데"],
  [0, 1, "왼쪽 아래"],
  [0.5, 1, "아래 가운데"],
  [1, 1, "오른쪽 아래"],
] as const;

/** Group controls live in the reviewed inspector; leaf properties stay on their own layers. */
export function GraphicGroupProperties({
  doc,
  group,
  editable,
  onChange,
  endBatch,
  paint,
}: {
  doc: GraphicDocument;
  group: GraphicGroup;
  editable: boolean;
  onChange: (doc: GraphicDocument, batch?: string) => void;
  endBatch: () => void;
  paint: GraphicPaintController;
}) {
  useLocale();
  const resolved = useGraphicAutoBoxes(doc);
  const frame = graphicGroupFrame(resolved, group.id);
  const flow = group.flow;
  const disabled = !editable || groupIsLocked(doc, group.id);
  const patch = (delta: Partial<typeof frame>) =>
    onChange(patchGraphicAutoBoxFrame(doc, group.id, delta, measuredLayout));
  const size = (axis: "width" | "height", value: number) => {
    if (group.autoBox && group.frame) {
      const base = axis === "width" ? "baseWidth" : "baseHeight";
      onChange(
        setGraphicAutoBoxSize(
          doc,
          group.id,
          axis,
          (value * group.frame[base]) / group.frame[axis],
        ),
      );
    } else patch({ [axis]: value });
  };
  const origin = (
    <div className="ga-group-origin-row">
      <h3 title={tr("그룹 이동·회전의 기준점")}>{tr("기준점")}</h3>
      <fieldset className="ga-group-anchors" aria-label={tr("그룹 기준점")}>
        {anchors.map(([x, y, name]) => (
          <button
            key={name}
            type="button"
            disabled={disabled}
            aria-label={tr("기준점 {{value0}}", { value0: name })}
            title={tr(name)}
            aria-pressed={frame.origin.x === x && frame.origin.y === y}
            onClick={() => patch({ origin: { x, y } })}
          >
            <span className="ga-group-anchor-dot" />
          </button>
        ))}
      </fieldset>
    </div>
  );
  return (
    <section
      className={`ga-property-content ga-inspector ga-group-properties${group.autoBox ? " ga-auto-group" : ""}`}
      aria-label={tr("그룹 속성")}
    >
      <h2 className={group.autoBox ? "sr-only" : undefined}>
        {group.autoBox ? tr("자동 상자") : tr("그룹")}
      </h2>
      <div className={group.autoBox ? "ga-auto-heading" : undefined}>
        <GraphicPropertyField label={tr("그룹 이름")} shortLabel={tr("그룹")}>
          {(control) => (
            <InputGroupInput
              {...control}
              value={group.name}
              maxLength={160}
              disabled={disabled}
              onChange={(event) =>
                onChange(
                  patchGraphicGroup(doc, group.id, {
                    name: event.target.value,
                  }),
                  "group-name",
                )
              }
              onBlur={endBatch}
            />
          )}
        </GraphicPropertyField>
        {group.autoBox && (
          <GraphicBroadcastPresets
            compact
            doc={doc}
            ids={[group.id]}
            disabled={disabled}
            onChange={onChange}
          />
        )}
      </div>
      {group.autoBox ? (
        <GraphicAutoBoxProperties
          doc={doc}
          group={group}
          disabled={disabled}
          onChange={onChange}
          endBatch={endBatch}
          paint={paint}
        >
          {origin}
        </GraphicAutoBoxProperties>
      ) : (
        origin
      )}
      <h3>{tr("배치")}</h3>
      {flow && (
        <section aria-label={tr("가로 자동 배치 설정")}>
          <GraphicNumber
            label={tr("자동 배치 간격")}
            unit="px"
            min={0}
            max={1000}
            value={flow.gap}
            disabled={disabled}
            onChange={(gap) =>
              onChange(
                patchGraphicGroup(doc, group.id, {
                  flow: { ...flow, gap },
                }),
              )
            }
          />
          <GraphicPropertyField label={tr("자동 배치 정렬")}>
            {(control) => (
              <select
                {...control}
                value={flow.align}
                disabled={disabled}
                onChange={(e) =>
                  onChange(
                    patchGraphicGroup(doc, group.id, {
                      flow: {
                        ...flow,
                        align: e.target.value as NonNullable<
                          GraphicGroup["flow"]
                        >["align"],
                      },
                    }),
                  )
                }
              >
                <option value="top">{tr("위쪽")}</option>
                <option value="middle">{tr("가운데")}</option>
                <option value="bottom">{tr("아래쪽")}</option>
                <option value="baseline">{tr("글자 기준선")}</option>
              </select>
            )}
          </GraphicPropertyField>
        </section>
      )}
      <div className="ga-property-pair">
        <GraphicNumber
          label={tr("그룹 X")}
          shortLabel="X"
          value={frame.x}
          disabled={disabled}
          onChange={(x) => patch({ x })}
        />
        <GraphicNumber
          label={tr("그룹 Y")}
          shortLabel="Y"
          value={frame.y}
          disabled={disabled}
          onChange={(y) => patch({ y })}
        />
        <GraphicNumber
          label={tr("그룹 너비")}
          shortLabel={tr("너비")}
          min={1}
          max={7680}
          value={frame.width}
          disabled={disabled}
          onChange={(width) => size("width", width)}
        />
        <GraphicNumber
          label={tr("그룹 높이")}
          shortLabel={tr("높이")}
          min={1}
          max={7680}
          value={frame.height}
          disabled={disabled}
          onChange={(height) => size("height", height)}
        />
        <GraphicNumber
          label={tr("그룹 회전")}
          shortLabel={tr("회전")}
          min={-360}
          max={360}
          unit="°"
          value={frame.rotation}
          disabled={disabled}
          onChange={(rotation) => patch({ rotation })}
        />
        <GraphicNumber
          label={tr("그룹 불투명도")}
          shortLabel={tr("불투명도")}
          min={0}
          max={100}
          unit="%"
          value={frame.opacity}
          disabled={disabled}
          onChange={(opacity) => patch({ opacity })}
        />
      </div>
    </section>
  );
}
