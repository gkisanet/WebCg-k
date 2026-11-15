import { useState } from "react";
import { GraphicPreview } from "../../components/ui";
import { tr, useLocale } from "../../i18n";
import { type Graphic, usePrograms } from "../program/program-data";
import { GraphicThemePreviewSurface } from "./GraphicThemePreviewSurface";
import { referenceGraphicThemeChoices } from "./graphic-theme-preview";

/** Reference counterpart of the read-only library detail. */
export function GraphicThemePreview({ graphic }: { graphic: Graphic }) {
  useLocale();
  const { data } = usePrograms();
  const choices = referenceGraphicThemeChoices(data, graphic);
  const defaults = choices.filter((choice) => choice.isDefault);
  const defaultId = defaults.length === 1 ? (defaults[0]?.id ?? "") : "";
  const [selection, select] = useState<{
    defaultId: string;
    value: string;
  } | null>(null);
  const selected =
    selection?.defaultId === defaultId ? selection.value : defaultId;
  const choice = choices.find((value) => value.id === selected);
  return (
    <GraphicThemePreviewSurface
      title={graphic.title}
      choices={choices}
      selected={choice?.id ?? ""}
      onSelect={(value) => select({ defaultId, value })}
    >
      {choice && !choice.publication ? (
        <p role="alert">{tr("테마 게시본을 찾을 수 없습니다.")}</p>
      ) : (
        <GraphicPreview
          type="graphics"
          document={choice ? choice.publication?.document : graphic.document}
          variant={choice?.publication?.variant ?? graphic.variant}
          title={graphic.title}
        />
      )}
    </GraphicThemePreviewSurface>
  );
}
