import {
  canonicalJson,
  type EditorTextFormatting,
  type EditorTextStyle,
  editorTextStyleAt,
  formatEditorTextRange,
  rebaseEditorTextFormatting,
  snapTextRange,
} from "@webcg/contracts";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { InputGroupTextarea } from "../../components/ui/input-group";
import { tr, useLocale } from "../../i18n";
import { GraphicArtwork } from "./GraphicArtwork";
import { GraphicNumber } from "./GraphicNumber";
import { GraphicPropertyField } from "./GraphicPropertyField";
import type { GraphicElement } from "./graphic-document";
import { useGraphicFontFamilies } from "./graphic-font-context";
import { colorOpacity, withColorOpacity, withColorRgb } from "./graphic-paint";
import { graphicFont, graphicFontWeight } from "./graphic-typography";
import "./graphic-text-format.css";

export function GraphicTextFormatDialog({
  node,
  onClose,
  onApply,
  opener,
  readOnlyText = false,
  fontFaces,
}: {
  node: GraphicElement;
  onClose: () => void;
  onApply: (value: {
    text: string;
    textFormatting: EditorTextFormatting | null;
  }) => void;
  opener: HTMLElement | null;
  readOnlyText?: boolean;
  fontFaces?: readonly { family: string; weight: number }[];
}) {
  useLocale();
  const availableFamilies = useGraphicFontFamilies();
  const fontFamilies = fontFaces
    ? availableFamilies.flatMap((family) => {
        const weights = family.weights.filter((weight) =>
          fontFaces.some(
            (face) => face.family === family.id && face.weight === weight,
          ),
        );
        return weights.length ? [{ ...family, weights }] : [];
      })
    : availableFamilies;
  const [original] = useState(() => canonicalJson(node));
  const [text, setText] = useState(node.text);
  const [formatting, setFormatting] = useState<EditorTextFormatting | null>(
    node.textFormatting ?? null,
  );
  const [range, setRange] = useState({ start: 0, end: 0 });
  const [composing, setComposing] = useState(false);
  const [error, setError] = useState("");
  const input = useRef<HTMLTextAreaElement>(null);
  const current = snapTextRange(text, range.start, range.end);
  const selected = current.end > current.start && !composing;
  const stale = canonicalJson(node) !== original;
  const styles = [
    editorTextStyleAt(formatting, current.start),
    ...(formatting?.runs ?? []).flatMap((r) =>
      r.start > current.start && r.start < current.end ? [r.style] : [],
    ),
    ...(formatting?.runs ?? []).flatMap((r) =>
      r.end > current.start && r.end < current.end
        ? [editorTextStyleAt(formatting, r.end)]
        : [],
    ),
  ];
  const same = (key: keyof EditorTextStyle) =>
    styles.every(
      (s) =>
        canonicalJson(s[key] ?? null) ===
        canonicalJson(styles[0]?.[key] ?? null),
    );
  const style = styles[0] ?? {};
  const family = fontFamilies.find(
    (f) => f.id === (style.font?.family ?? graphicFont(node).id),
  ) ?? { ...graphicFont(node), weights: [] };
  const weight = style.font?.weight ?? graphicFontWeight(node);
  const change = (
    patch:
      | EditorTextStyle
      | null
      | ((style: EditorTextStyle) => EditorTextStyle),
  ) => {
    if (!selected || stale) return;
    try {
      setFormatting(
        formatEditorTextRange(
          text,
          formatting,
          current.start,
          current.end,
          patch,
        ),
      );
      setError("");
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "서식을 적용하지 못했습니다.",
      );
    }
  };
  const previewNode = {
    ...node,
    text,
    textFormatting: formatting,
    x: 0,
    y: 0,
    rotation: 0,
    hidden: false,
  };
  const changed =
    text !== node.text ||
    canonicalJson(formatting) !== canonicalJson(node.textFormatting ?? null);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="ga-text-format-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          opener?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("부분 문자 서식")}</DialogTitle>
          <DialogDescription>
            {readOnlyText
              ? tr(
                  "방송 문구에서 글자를 선택해 서식을 지정하세요. 이번 큐시트 항목에 적용됩니다.",
                )
              : tr(
                  "문구에서 글자를 선택해 서식을 지정하세요. 적용 전까지 제작 원본은 바뀌지 않습니다.",
                )}
          </DialogDescription>
        </DialogHeader>
        <div className="ga-text-format-body">
          <div className="ga-text-format-text">
            <GraphicPropertyField label={tr("서식 편집 문구")} multiline>
              {(control) => (
                <InputGroupTextarea
                  {...control}
                  ref={input}
                  value={readOnlyText ? undefined : text}
                  defaultValue={readOnlyText ? text : undefined}
                  readOnly={readOnlyText}
                  rows={5}
                  maxLength={4000}
                  onCompositionStart={() => setComposing(true)}
                  onCompositionEnd={() => setComposing(false)}
                  onSelect={(event) =>
                    setRange({
                      start: event.currentTarget.selectionStart,
                      end: event.currentTarget.selectionEnd,
                    })
                  }
                  onKeyUp={(event) =>
                    setRange({
                      start: event.currentTarget.selectionStart,
                      end: event.currentTarget.selectionEnd,
                    })
                  }
                  onPointerUp={(event) =>
                    setRange({
                      start: event.currentTarget.selectionStart,
                      end: event.currentTarget.selectionEnd,
                    })
                  }
                  onChange={(event) => {
                    const next = event.target.value;
                    setFormatting(
                      rebaseEditorTextFormatting(text, next, formatting),
                    );
                    setText(next);
                    setError("");
                  }}
                />
              )}
            </GraphicPropertyField>
            <div className="ga-text-format-selection">
              <Button
                variant="outline"
                size="sm"
                disabled={composing || !text.length}
                onClick={() => {
                  input.current?.focus();
                  input.current?.setSelectionRange(0, text.length);
                  setRange({ start: 0, end: text.length });
                }}
              >
                {tr("전체 글자 선택")}
              </Button>
              <span role="status">
                {selected
                  ? tr("선택한 글자: {{value0}}", {
                      value0: text.slice(current.start, current.end),
                    })
                  : composing
                    ? tr("문구 입력 중")
                    : tr("서식을 적용할 글자를 선택하세요.")}
              </span>
            </div>
            <div className="ga-text-format-preview">
              <GraphicArtwork
                document={{
                  width: Math.max(240, node.width),
                  height: Math.max(120, node.height),
                  elements: [previewNode],
                  groups: [],
                }}
                title={tr("부분 서식 결과")}
              />
            </div>
            {node.fieldId && (
              <p className="ga-hint">
                {tr("문구 변경 시 부분 서식 범위 확인")}
              </p>
            )}
          </div>
          <div className="ga-inspector ga-text-format-tools">
            <GraphicPropertyField label={tr("부분 서체")}>
              {(control) => (
                <select
                  {...control}
                  value={
                    !same("font") ? "mixed" : (style.font?.family ?? "inherit")
                  }
                  disabled={!selected || stale}
                  onChange={(event) => {
                    if (event.target.value === "inherit") {
                      change((current) => {
                        const next = { ...current };
                        delete next.font;
                        return next;
                      });
                      return;
                    }
                    const face = fontFamilies.find(
                      (f) => f.id === event.target.value,
                    );
                    if (!face) return;
                    const closest = face.weights.reduce((best, w) =>
                      Math.abs(w - weight) < Math.abs(best - weight) ? w : best,
                    );
                    change({
                      font: {
                        family: face.id as NonNullable<
                          EditorTextStyle["font"]
                        >["family"],
                        weight: closest,
                      },
                    });
                  }}
                >
                  <option value="inherit">{tr("요소 기본 서체")}</option>
                  <option value="mixed" disabled>
                    {tr("혼합")}
                  </option>
                  {fontFamilies.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              )}
            </GraphicPropertyField>
            <GraphicPropertyField label={tr("부분 굵기")}>
              {(control) => (
                <select
                  {...control}
                  value={same("font") ? weight : "mixed"}
                  disabled={!selected || stale || family.weights.length < 2}
                  onChange={(event) =>
                    change({
                      font: {
                        family: family.id as NonNullable<
                          EditorTextStyle["font"]
                        >["family"],
                        weight: Number(event.target.value),
                      },
                    })
                  }
                >
                  <option value="mixed" disabled>
                    {tr("혼합")}
                  </option>
                  {family.weights.map((w) => (
                    <option key={w} value={w}>
                      {w === 400
                        ? tr("보통")
                        : w === 500
                          ? tr("중간")
                          : tr("굵게")}
                    </option>
                  ))}
                </select>
              )}
            </GraphicPropertyField>
            <GraphicPropertyField label={tr("부분 글자 색")}>
              {(control) => (
                <input
                  {...control}
                  type="color"
                  value={(style.color ?? node.color).slice(0, 7)}
                  disabled={!selected || stale}
                  onChange={(event) =>
                    change((current) => ({
                      ...current,
                      color: withColorRgb(
                        current.color ?? node.color,
                        event.target.value,
                      ),
                    }))
                  }
                />
              )}
            </GraphicPropertyField>
            <GraphicNumber
              label={tr("부분 글자 색 알파 (%)")}
              shortLabel={tr("알파")}
              unit="%"
              min={0}
              max={100}
              value={colorOpacity(style.color ?? node.color)}
              disabled={!selected || stale}
              onChange={(opacity) =>
                change((current) => ({
                  ...current,
                  color: withColorOpacity(current.color ?? node.color, opacity),
                }))
              }
            />
            {!same("color") && (
              <p className="ga-hint">
                {tr("선택 범위의 글자 색이 서로 다릅니다.")}
              </p>
            )}
            <Button
              variant="outline"
              disabled={!selected || stale}
              aria-pressed={same("underline") && !!style.underline}
              onClick={() =>
                change({ underline: !same("underline") || !style.underline })
              }
            >
              {tr("밑줄")}
            </Button>
            <label className="ga-text-format-highlight">
              <input
                type="checkbox"
                checked={same("highlight") && !!style.highlight}
                disabled={!selected || stale}
                onChange={(event) =>
                  change({ highlight: event.target.checked ? "#ffe58a" : null })
                }
              />
              {tr("배경 강조")}
            </label>
            <GraphicPropertyField label={tr("부분 배경 색")}>
              {(control) => (
                <input
                  {...control}
                  type="color"
                  value={(style.highlight ?? "#ffe58a").slice(0, 7)}
                  disabled={!selected || stale || !style.highlight}
                  onChange={(event) =>
                    change((current) => ({
                      ...current,
                      highlight: withColorRgb(
                        current.highlight ?? "#ffe58a",
                        event.target.value,
                      ),
                    }))
                  }
                />
              )}
            </GraphicPropertyField>
            <GraphicNumber
              label={tr("부분 배경 색 알파 (%)")}
              shortLabel={tr("알파")}
              unit="%"
              min={0}
              max={100}
              value={colorOpacity(style.highlight ?? "#ffe58a")}
              disabled={!selected || stale || !style.highlight}
              onChange={(opacity) =>
                change((current) => ({
                  ...current,
                  highlight: withColorOpacity(
                    current.highlight ?? "#ffe58a",
                    opacity,
                  ),
                }))
              }
            />
            <Button
              variant="ghost"
              disabled={!selected || stale}
              onClick={() => change(null)}
            >
              {tr("선택 범위 서식 초기화")}
            </Button>
          </div>
        </div>
        {(error || stale) && (
          <p className="ga-text-format-error" role="alert">
            {stale
              ? tr(
                  "편집 중 원본이 변경되었습니다. 창을 닫고 새 원본을 확인하세요.",
                )
              : error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr("취소")}
          </Button>
          <Button
            disabled={!changed || composing || stale || !!error}
            onClick={() => {
              onApply({ text, textFormatting: formatting });
              onClose();
            }}
          >
            {tr("적용")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
