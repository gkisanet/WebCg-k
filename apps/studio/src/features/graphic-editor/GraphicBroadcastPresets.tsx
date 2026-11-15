import { type SelectHTMLAttributes, useState } from "react";
import { tr, useLocale } from "../../i18n";
import { GraphicPropertyField } from "./GraphicPropertyField";
import type { GraphicDocument } from "./graphic-document";
import {
  applyBroadcastPreset,
  type BroadcastPreset,
  broadcastPresets,
} from "./graphic-production";
import { measuredLayout } from "./graphic-text-browser";

export function GraphicBroadcastPresets({
  doc,
  ids,
  disabled,
  onChange,
  compact = false,
}: {
  doc: GraphicDocument;
  ids: string[];
  disabled: boolean;
  onChange: (doc: GraphicDocument) => void;
  compact?: boolean;
}) {
  useLocale();
  const [error, setError] = useState("");
  const select = (control: SelectHTMLAttributes<HTMLSelectElement> = {}) => (
    <select
      {...control}
      aria-label={tr("방송 자막 프리셋")}
      title={tr("방송 자막 프리셋")}
      className={compact ? "ga-broadcast-preset-compact" : undefined}
      value=""
      disabled={disabled}
      onChange={(event) => {
        try {
          onChange(
            applyBroadcastPreset(
              doc,
              ids,
              event.target.value as BroadcastPreset,
              measuredLayout,
            ),
          );
          setError("");
        } catch (error) {
          setError(
            error instanceof Error
              ? error.message
              : "프리셋을 적용하지 못했습니다.",
          );
        }
      }}
    >
      <option value="" disabled>
        {compact ? tr("프리셋") : tr("방송 자막 프리셋 선택")}
      </option>
      {broadcastPresets.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
    </select>
  );
  return (
    <>
      {compact ? (
        select()
      ) : (
        <GraphicPropertyField
          label={tr("방송 자막 프리셋")}
          shortLabel={tr("프리셋")}
        >
          {select}
        </GraphicPropertyField>
      )}
      {error && <p role="alert">{tr(error)}</p>}
    </>
  );
}
