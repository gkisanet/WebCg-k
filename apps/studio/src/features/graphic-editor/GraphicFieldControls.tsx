import type { SvgImageSource } from "@webcg/contracts";
import { RotateCcw } from "lucide-react";
import { type ComponentType, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
export type GraphicImageDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onApply: (
    source: string,
    name: string,
    vector?: SvgImageSource,
  ) => void | Promise<void>;
};

import { GraphicImagePreview } from "./GraphicImageSource";
import { GraphicPropertyField } from "./GraphicPropertyField";
import type {
  GraphicDocument,
  GraphicField,
  GraphicInputs,
} from "./graphic-document";
import { graphicInputValue } from "./graphic-input";

export function GraphicInputFormView({
  ImageDialog,
  doc,
  values,
  onChange,
  disabled = false,
  trial = false,
  onReset,
}: {
  ImageDialog: ComponentType<GraphicImageDialogProps>;
  doc: GraphicDocument;
  values: GraphicInputs;
  onChange: (field: GraphicField, value: GraphicInputs[string]) => void;
  disabled?: boolean;
  trial?: boolean;
  onReset?: () => void;
}) {
  useLocale();
  const [imageId, setImageId] = useState("");
  const imageOpener = useRef<HTMLButtonElement | null>(null);
  const image = doc.fields?.find((f) => f.id === imageId);
  return (
    <section
      className={`ga-inputs${trial ? " ga-trial-panel" : ""}`}
      aria-label={trial ? tr("시험 입력") : tr("이번 방송 입력")}
    >
      {trial ? (
        <div className="ga-trial-heading">
          <p className="ga-hint">{tr("시험 입력 · 저장 제외")}</p>
          {onReset && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={tr("시험 입력 초기화")}
              title={tr("원본 입력값으로 초기화")}
              disabled={disabled || Object.keys(values).length === 0}
              onClick={onReset}
            >
              <RotateCcw size={14} />
            </Button>
          )}
        </div>
      ) : (
        <h3>{tr("이번 방송 입력")}</h3>
      )}
      {!doc.fields?.length && (
        <p className="ga-hint">{tr("연결된 입력 없음")}</p>
      )}
      <div className="ga-input-fields">
        {doc.fields?.map((field) => {
          const value = graphicInputValue(doc, field, values);
          return (
            <div key={field.id} className="ga-input-field">
              {field.type === "text" ? (
                <GraphicPropertyField
                  label={`${trial ? "시험 " : "방송 "}${field.label}`}
                  shortLabel={field.label}
                  multiline
                >
                  {(control) => (
                    <textarea
                      {...control}
                      value={typeof value === "string" ? value : ""}
                      readOnly={disabled}
                      maxLength={field.id === "headline" ? 500 : 4000}
                      rows={2}
                      onChange={(e) => onChange(field, e.target.value)}
                    />
                  )}
                </GraphicPropertyField>
              ) : (
                <>
                  <span>{field.label}</span>
                  <div className="ga-input-image">
                    {typeof value !== "string" && value.source && (
                      <GraphicImagePreview
                        source={value.source}
                        alt={tr("{{value0}} 입력 이미지", {
                          value0: field.label,
                        })}
                      />
                    )}
                    <Button
                      variant="quiet"
                      size="sm"
                      className="ga-inspector-action"
                      disabled={disabled}
                      onClick={(event) => {
                        imageOpener.current = event.currentTarget;
                        setImageId(field.id);
                      }}
                    >
                      {tr("{{value0}} 선택", { value0: field.label })}
                    </Button>
                    <Button
                      variant="quiet"
                      size="sm"
                      disabled={disabled}
                      onClick={() => onChange(field, { name: "", source: "" })}
                    >
                      {tr("{{value0}} 비우기", { value0: field.label })}
                    </Button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>
      <ImageDialog
        open={!!imageId}
        onOpenChange={(open) => {
          if (!open) {
            setImageId("");
            requestAnimationFrame(() =>
              imageOpener.current?.focus({ preventScroll: true }),
            );
          }
        }}
        onApply={(source, name) => {
          if (image) onChange(image, { source, name });
        }}
      />
    </section>
  );
}

export { GraphicFieldSettings } from "./GraphicFieldSettings";
