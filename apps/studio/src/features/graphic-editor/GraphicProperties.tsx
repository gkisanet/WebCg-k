import {
  Blend,
  Download,
  ImagePlus,
  Layers,
  Maximize,
  MoveDown,
  MoveHorizontal,
  MoveRight,
  MoveVertical,
  RectangleEllipsis,
  RotateCw,
  Sparkles,
  Tag,
  Type,
} from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  InputGroupInput,
  InputGroupTextarea,
} from "../../components/ui/input-group";
import { tr, useLocale } from "../../i18n";
import { GraphicBroadcastPresets } from "./GraphicBroadcastPresets";
import { GraphicEffectsEditor } from "./GraphicEffectsEditor";
import { GraphicImageTools } from "./GraphicImageTools";
import { GraphicNumber } from "./GraphicNumber";
import { GraphicPaintEditor, PaintColor } from "./GraphicPaintEditor";
import { GraphicPropertyField } from "./GraphicPropertyField";
import { GraphicTextFormatDialog } from "./GraphicTextFormatDialog";
import { GraphicTypography } from "./GraphicTypography";
import { setGraphicAutoBoxSize } from "./graphic-auto-box";
import type {
  GraphicDocument,
  GraphicElement,
  GraphicProperty,
} from "./graphic-document";
import { rightFade } from "./graphic-production";
import {
  textFitMinimum,
  textFitMode,
  textOverflowMessage,
} from "./graphic-text";
import { useGraphicAutoBoxes, useGraphicText } from "./graphic-text-browser";
import type { GraphicEffectsController } from "./useGraphicEffects";
import type { GraphicPaintController } from "./useGraphicPaint";

export function GraphicProperties({
  doc,
  selected,
  title,
  editable,
  onPatch,
  onDocument,
  onTitle,
  onImage,
  onSvg,
  endBatch,
  itemMode = false,
  allowedProperty: permittedProperty = () => true,
  previewDocument,
  paint,
  effects,
  fontOptions,
  modalTools = false,
  onAutoBox,
  autoBoxError,
  formatFontFaces,
}: {
  doc: GraphicDocument;
  selected: GraphicElement[];
  title: string;
  editable: boolean;
  onPatch: (patch: Partial<GraphicElement>, batch?: string) => void;
  onDocument: (doc: GraphicDocument) => void;
  onTitle: (title: string) => void;
  onImage: () => void;
  onSvg?: () => void;
  endBatch: () => void;
  itemMode?: boolean;
  allowedProperty?: (key: GraphicProperty) => boolean;
  previewDocument?: GraphicDocument;
  paint: GraphicPaintController;
  effects: GraphicEffectsController;
  fontOptions?: { families: readonly string[]; weights: readonly number[] };
  modalTools?: boolean;
  onAutoBox?: () => void;
  autoBoxError?: string | null;
  formatFontFaces?: readonly { family: string; weight: number }[];
}) {
  useLocale();
  const node = selected.length === 1 ? selected[0] : undefined;
  const selectedFill = node?.fill;
  const resolved = useGraphicAutoBoxes(doc);
  const automaticBackground =
    !itemMode && node
      ? doc.groups.find((g) => g.autoBox?.backgroundId === node.id)
      : undefined;
  const sizeNode = automaticBackground
    ? resolved.elements.find((n) => n.id === node?.id)
    : node;
  const automatic = selected.some((n) =>
    doc.groups.some((g) => g.id === n.groupId && (g.autoBox || g.flow)),
  );
  const allowedProperty = (key: GraphicProperty) =>
    permittedProperty(key) &&
    !(
      key === "textFormatting" &&
      selected.some((n) => doc.groups.some((g) => g.id === n.groupId && g.flow))
    ) &&
    !(
      automatic &&
      [
        "x",
        "y",
        "width",
        "height",
        "rotation",
        "textFit",
        "minFontSize",
        "maxLines",
      ].includes(key) &&
      !(automaticBackground && (key === "width" || key === "height"))
    );
  const [formatId, setFormatId] = useState("");
  const formatOpener = useRef<HTMLButtonElement | null>(null);
  const formatNode = doc.elements.find((n) => n.id === formatId);
  const disabled = !editable || selected.some((entry) => entry.locked);
  const text = useGraphicText(previewDocument ?? doc);
  const layout = node ? text.layouts.get(node.id) : undefined;
  const colorControl =
    selected.length && selected.every((n) => n.type !== "image") ? (
      <GraphicPaintEditor
        modal={modalTools}
        nodes={selected}
        controller={{
          ...paint,
          open: () => {
            effects.cancel();
            paint.open();
          },
        }}
        disabled={disabled}
        colorAllowed={allowedProperty("color")}
        fillAllowed={allowedProperty("fill")}
        onPatch={onPatch}
        endBatch={endBatch}
      />
    ) : null;
  return (
    <div className="ga-property-content ga-inspector">
      {!selected.length ? (
        itemMode ? (
          <p className="ga-hint">{tr("보정할 요소 선택")}</p>
        ) : (
          <>
            <h2>{tr("문서")}</h2>
            <GraphicPropertyField
              label={tr("그래픽 이름")}
              shortLabel={tr("이름")}
              icon={Tag}
            >
              {(control) => (
                <InputGroupInput
                  {...control}
                  value={title}
                  readOnly={!editable}
                  maxLength={160}
                  onChange={(event) => onTitle(event.target.value)}
                  onBlur={endBatch}
                />
              )}
            </GraphicPropertyField>
            <div className="ga-property-pair">
              <GraphicNumber
                label={tr("화면 너비")}
                icon={MoveHorizontal}
                shortLabel={tr("너비")}
                value={doc.width}
                min={240}
                max={7680}
                disabled={!editable}
                onChange={(width) => onDocument({ ...doc, width })}
              />
              <GraphicNumber
                label={tr("화면 높이")}
                icon={MoveVertical}
                shortLabel={tr("높이")}
                value={doc.height}
                min={240}
                max={7680}
                disabled={!editable}
                onChange={(height) => onDocument({ ...doc, height })}
              />
            </div>
            <PaintColor
              label={tr("화면 배경색")}
              value={doc.background ?? "#00000000"}
              allowAlpha
              disabled={!editable}
              onChange={(background) => onDocument({ ...doc, background })}
            />
          </>
        )
      ) : (
        <>
          {(!node || itemMode) && (
            <h2>
              {node
                ? node.name
                : tr("{{value0}}개 요소 선택", { value0: selected.length })}
            </h2>
          )}
          {selected.some((entry) => entry.locked) && (
            <p className="ga-hint">{tr("잠긴 요소 포함")}</p>
          )}
          {node ? (
            <>
              {!itemMode && (
                <GraphicPropertyField
                  label={tr("요소 이름")}
                  shortLabel={tr("요소")}
                  icon={Layers}
                >
                  {(control) => (
                    <InputGroupInput
                      {...control}
                      value={node.name}
                      disabled={disabled}
                      maxLength={80}
                      onChange={(event) =>
                        onPatch({ name: event.target.value }, "name")
                      }
                      onBlur={endBatch}
                    />
                  )}
                </GraphicPropertyField>
              )}
              <h3>{tr("배치")}</h3>
              <div className="ga-property-pair">
                <GraphicNumber
                  label="X"
                  icon={MoveRight}
                  value={node.x}
                  disabled={disabled || !allowedProperty("x")}
                  onChange={(x) => onPatch({ x })}
                />
                <GraphicNumber
                  label="Y"
                  icon={MoveDown}
                  value={node.y}
                  disabled={disabled || !allowedProperty("y")}
                  onChange={(y) => onPatch({ y })}
                />
                <GraphicNumber
                  label={tr("너비")}
                  icon={MoveHorizontal}
                  min={1}
                  value={sizeNode?.width ?? node.width}
                  disabled={disabled || !allowedProperty("width")}
                  onChange={(width) =>
                    automaticBackground
                      ? onDocument(
                          setGraphicAutoBoxSize(
                            doc,
                            automaticBackground.id,
                            "width",
                            width,
                          ),
                        )
                      : onPatch({ width })
                  }
                />
                <GraphicNumber
                  label={tr("높이")}
                  icon={MoveVertical}
                  min={1}
                  value={sizeNode?.height ?? node.height}
                  disabled={disabled || !allowedProperty("height")}
                  onChange={(height) =>
                    automaticBackground
                      ? onDocument(
                          setGraphicAutoBoxSize(
                            doc,
                            automaticBackground.id,
                            "height",
                            height,
                          ),
                        )
                      : onPatch({ height })
                  }
                />
                <GraphicNumber
                  label={tr("회전")}
                  icon={RotateCw}
                  unit="°"
                  min={-360}
                  max={360}
                  value={node.rotation}
                  disabled={disabled || !allowedProperty("rotation")}
                  onChange={(rotation) => onPatch({ rotation })}
                />
                <GraphicNumber
                  label={tr("불투명도 (%)")}
                  icon={Blend}
                  shortLabel={tr("알파")}
                  showLabel
                  unit="%"
                  min={0}
                  max={100}
                  value={node.opacity}
                  disabled={disabled || !allowedProperty("opacity")}
                  onChange={(opacity) => onPatch({ opacity })}
                />
              </div>
              {node.type === "text" && (
                <>
                  <h3>{tr("문자")}</h3>
                  {!itemMode && (
                    <GraphicPropertyField
                      label={tr("문구")}
                      icon={Type}
                      multiline
                    >
                      {(control) => (
                        <InputGroupTextarea
                          {...control}
                          value={node.text}
                          disabled={disabled}
                          rows={2}
                          maxLength={4000}
                          onChange={(event) =>
                            onPatch({ text: event.target.value }, "text")
                          }
                          onBlur={endBatch}
                        />
                      )}
                    </GraphicPropertyField>
                  )}
                  <GraphicTypography
                    node={node}
                    disabled={disabled}
                    allowed={allowedProperty}
                    onPatch={onPatch}
                    options={fontOptions}
                  />
                  <Button
                    ref={formatOpener}
                    variant="quiet"
                    size="sm"
                    className="ga-inspector-action"
                    disabled={
                      disabled ||
                      (itemMode && !allowedProperty("textFormatting"))
                    }
                    title={
                      itemMode && !allowedProperty("textFormatting")
                        ? tr(
                            "이 게시본은 부분 서식을 허용하지 않습니다. 원본을 다시 게시한 뒤 최신본을 적용하세요.",
                          )
                        : undefined
                    }
                    onClick={() => {
                      endBatch();
                      setFormatId(node.id);
                    }}
                  >
                    {tr("부분 서식")}
                  </Button>
                  {colorControl}
                  {!itemMode && !automatic && onAutoBox && (
                    <Button
                      variant="quiet"
                      size="sm"
                      className="ga-inspector-action"
                      disabled={disabled || !!autoBoxError}
                      title={
                        autoBoxError ??
                        tr("텍스트에 맞춰 늘어나는 배경을 만듭니다")
                      }
                      onClick={onAutoBox}
                    >
                      <RectangleEllipsis size={15} aria-hidden="true" />
                      {tr("자동 상자로 만들기")}
                    </Button>
                  )}
                  <section
                    className="ga-text-fit-controls"
                    aria-label={tr("방송 문구 자동 맞춤")}
                  >
                    <h3>{tr("문구 자동 맞춤")}</h3>
                    <GraphicPropertyField
                      label={tr("문구 맞춤 방식")}
                      icon={Maximize}
                      shortLabel={tr("방식")}
                    >
                      {(control) => (
                        <select
                          {...control}
                          title={
                            textFitMode(node) === "shrink"
                              ? tr(
                                  "입력한 줄바꿈을 한 줄로 표시하고, 길면 최소 크기까지 축소합니다.",
                                )
                              : undefined
                          }
                          value={textFitMode(node)}
                          disabled={disabled || !allowedProperty("textFit")}
                          onChange={(event) =>
                            onPatch({
                              textFit: event.target
                                .value as GraphicElement["textFit"],
                              ...(event.target.value !== "none" &&
                              (node.minFontSize ?? 24) > node.fontSize
                                ? { minFontSize: node.fontSize }
                                : {}),
                            })
                          }
                        >
                          <option value="none">{tr("직접 지정")}</option>
                          <option value="shrink">
                            {tr("한 줄 유지 · 축소")}
                          </option>
                          <option value="wrap">{tr("줄바꿈 · 축소")}</option>
                          <option value="scale-x">
                            {tr("한 줄 유지 · 높이 보존·자폭 맞춤")}
                          </option>
                        </select>
                      )}
                    </GraphicPropertyField>
                    {textFitMode(node) !== "none" && (
                      <div className="ga-property-pair">
                        <GraphicNumber
                          label={
                            node.textFit === "scale-x"
                              ? tr("최소 자폭 (%)")
                              : tr("최소 글자 크기")
                          }
                          shortLabel={tr("최소")}
                          min={
                            node.textFit === "scale-x"
                              ? Math.ceil(800 / node.fontSize)
                              : 8
                          }
                          max={node.textFit === "scale-x" ? 100 : node.fontSize}
                          value={
                            node.textFit === "scale-x"
                              ? Math.round(
                                  (100 * textFitMinimum(node)) / node.fontSize,
                                )
                              : textFitMinimum(node)
                          }
                          disabled={disabled || !allowedProperty("minFontSize")}
                          onChange={(value) =>
                            onPatch({
                              minFontSize:
                                node.textFit === "scale-x"
                                  ? (value * node.fontSize) / 100
                                  : value,
                            })
                          }
                        />
                        {textFitMode(node) === "wrap" && (
                          <GraphicNumber
                            label={tr("최대 줄 수")}
                            shortLabel={tr("최대")}
                            unit={tr("줄")}
                            min={1}
                            max={10}
                            value={node.maxLines ?? 2}
                            disabled={disabled || !allowedProperty("maxLines")}
                            onChange={(maxLines) => onPatch({ maxLines })}
                          />
                        )}
                      </div>
                    )}
                    {text.ready &&
                      layout &&
                      (layout.shrunk ||
                        layout.scaleX !== undefined ||
                        layout.lines.length > 1 ||
                        layout.overflow) && (
                        <p
                          className={`ga-text-fit-result ${layout.overflow ? "is-overflow" : ""}`}
                          role="status"
                          title={
                            layout.overflow
                              ? textOverflowMessage(node, layout)
                              : undefined
                          }
                        >
                          {tr("표시 ")}
                          {layout.fontSize}px · {layout.lines.length}
                          {tr("줄")}
                          {layout.scaleX !== undefined &&
                            tr(" · 자폭 {{value0}}%", {
                              value0: Math.round(layout.scaleX * 100),
                            })}
                          {layout.overflow &&
                            ` · ${layout.reason === "lines" ? "줄 수 초과" : layout.reason === "height" ? "높이 초과" : "너비 초과"}`}
                        </p>
                      )}
                  </section>
                  {!itemMode && !automatic && (
                    <GraphicBroadcastPresets
                      doc={doc}
                      ids={[node.id]}
                      disabled={disabled || !!autoBoxError}
                      onChange={onDocument}
                    />
                  )}
                </>
              )}
              {node.type === "rect" && (
                <>
                  <h3>{tr("도형")}</h3>
                  {colorControl}
                  {!itemMode && !node.compound && (
                    <section aria-label={tr("오른쪽 투명 페이드")}>
                      <Button
                        variant="quiet"
                        size="sm"
                        className="ga-inspector-action"
                        disabled={disabled || !allowedProperty("fill")}
                        onClick={() => onPatch({ fill: rightFade(node.color) })}
                      >
                        {tr("오른쪽 투명 페이드 적용")}
                      </Button>
                      {selectedFill?.edgeFade !== undefined && (
                        <GraphicNumber
                          label={tr("오른쪽 페이드 길이")}
                          unit="px"
                          value={selectedFill.edgeFade}
                          min={1}
                          max={7680}
                          disabled={disabled || !allowedProperty("fill")}
                          onChange={(edgeFade) =>
                            onPatch({ fill: { ...selectedFill, edgeFade } })
                          }
                        />
                      )}
                    </section>
                  )}
                </>
              )}
              {node.type === "rect" && !node.compound && (
                <GraphicNumber
                  label={tr("모서리")}
                  value={node.radius}
                  min={0}
                  max={500}
                  disabled={disabled || !allowedProperty("radius")}
                  onChange={(radius) => onPatch({ radius })}
                />
              )}
              {node.vector && (
                <>
                  <h3>{tr("SVG 벡터")}</h3>
                  {!itemMode && (
                    <Button
                      variant="quiet"
                      size="sm"
                      className="ga-inspector-action"
                      disabled={disabled || !onImage}
                      onClick={onImage}
                    >
                      {tr("SVG 바꾸기")}
                    </Button>
                  )}
                  {!itemMode && (
                    <Button
                      variant="quiet"
                      size="sm"
                      className="ga-inspector-action"
                      disabled={disabled || !onSvg}
                      onClick={onSvg}
                    >
                      <Sparkles size={15} aria-hidden="true" />
                      {tr("AI로 수정")}
                    </Button>
                  )}
                  <Button
                    variant="quiet"
                    size="sm"
                    className="ga-inspector-action"
                    onClick={() => {
                      const url = URL.createObjectURL(
                        new Blob([node.vector?.svg ?? ""], {
                          type: "image/svg+xml",
                        }),
                      );
                      const anchor = document.createElement("a");
                      anchor.href = url;
                      anchor.download = `${node.name || "graphic"}.svg`;
                      anchor.click();
                      setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                  >
                    <Download size={15} aria-hidden="true" />
                    {tr("SVG 다운로드")}
                  </Button>
                </>
              )}
              {node.type === "image" && !node.vector && (
                <>
                  <h3>{tr("이미지")}</h3>
                  {!itemMode && (
                    <Button
                      variant="quiet"
                      size="sm"
                      className="ga-inspector-action"
                      disabled={disabled}
                      onClick={onImage}
                    >
                      <ImagePlus size={16} />
                      {tr("이미지 바꾸기")}
                    </Button>
                  )}
                  <GraphicPropertyField
                    label={tr("이미지 맞춤")}
                    shortLabel={tr("맞춤")}
                    icon={Maximize}
                  >
                    {(control) => (
                      <select
                        {...control}
                        value={node.fit}
                        disabled={disabled || !allowedProperty("fit")}
                        onChange={(event) =>
                          onPatch({
                            fit: event.target.value as GraphicElement["fit"],
                          })
                        }
                      >
                        <option value="cover">{tr("영역 채우기")}</option>
                        <option value="contain">{tr("전체 보이기")}</option>
                      </select>
                    )}
                  </GraphicPropertyField>
                  <GraphicImageTools
                    key={node.id}
                    node={
                      previewDocument?.elements.find((n) => n.id === node.id) ??
                      node
                    }
                    disabled={disabled}
                    allowed={allowedProperty}
                    onPatch={onPatch}
                    beforeOpen={() => {
                      endBatch();
                      paint.cancel();
                      effects.cancel();
                    }}
                  />
                </>
              )}
            </>
          ) : (
            colorControl && (
              <>
                <h3>{tr("공통 채우기")}</h3>
                {colorControl}
              </>
            )
          )}
          <GraphicEffectsEditor
            modal={modalTools}
            nodes={selected}
            controller={effects}
            disabled={disabled}
            allowed={allowedProperty}
            onPatch={onPatch}
            beforeOpen={() => {
              endBatch();
              paint.cancel();
            }}
          />
        </>
      )}
      {formatNode?.type === "text" && node?.id === formatNode.id && (
        <GraphicTextFormatDialog
          key={formatNode.id}
          node={formatNode}
          readOnlyText={itemMode}
          fontFaces={formatFontFaces}
          opener={formatOpener.current}
          onClose={() => setFormatId("")}
          onApply={(value) =>
            onPatch(itemMode ? { textFormatting: value.textFormatting } : value)
          }
        />
      )}
    </div>
  );
}
