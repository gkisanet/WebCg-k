import type { PlayoutBlock, PlayoutEdit } from "@webcg/contracts";
import { useId, useState } from "react";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";

export function BlockMotionTiming({
  block,
  sequenceId,
  disabled,
  change,
}: {
  block: PlayoutBlock;
  sequenceId: string;
  disabled: boolean;
  change: (
    edit: Extract<PlayoutEdit["edit"], { kind: "block.transitions" }>,
  ) => void;
}) {
  useLocale();
  return (
    <fieldset
      className="playout-motion-timing"
      aria-label={tr("{{value0}} 모션 시간", { value0: block.usage.title })}
      disabled={disabled}
    >
      <span title={block.usage.title}>{tr("페이드")}</span>
      {(["in", "out"] as const).map((side) => {
        const value = block.transitions?.[side];
        return (
          <Duration
            key={`${block.id}:${side}:${value?.kind}:${value?.kind === "fade" ? value.durationMs : ""}`}
            side={side}
            duration={value?.kind === "fade" ? value.durationMs : null}
            disabled={disabled}
            save={(durationMs) =>
              change({
                kind: "block.transitions",
                sequenceId,
                blockId: block.id,
                transitions: {
                  in: block.transitions?.in ?? { kind: "cut" },
                  out: block.transitions?.out ?? { kind: "cut" },
                  [side]: { kind: "fade", durationMs },
                },
              })
            }
          />
        );
      })}
      <span>ms</span>
    </fieldset>
  );
}

function Duration({
  side,
  duration,
  disabled,
  save,
}: {
  side: "in" | "out";
  duration: number | null;
  disabled: boolean;
  save: (durationMs: number) => void;
}) {
  useLocale();
  const [draft, setDraft] = useState(duration === null ? "" : String(duration));
  const id = useId();
  const valid =
    draft.trim() !== "" &&
    Number.isInteger(Number(draft)) &&
    Number(draft) >= 50 &&
    Number(draft) <= 5000;
  return (
    <label
      htmlFor={id}
      title={
        duration === null
          ? tr("FADE에서만 시간 조절 · HTML 모션은 그래픽 내부 시간 사용")
          : tr("50–5000ms · Enter 또는 포커스 이동 시 적용 · Esc 취소")
      }
    >
      {side.toUpperCase()}
      <Input
        id={id}
        required
        aria-label={tr("{{value0}} 페이드 시간", {
          value0: side.toUpperCase(),
        })}
        type="number"
        min={50}
        max={5000}
        step={1}
        value={draft}
        placeholder="—"
        disabled={disabled || duration === null}
        aria-invalid={duration !== null && !valid}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (
            !disabled &&
            duration !== null &&
            valid &&
            Number(draft) !== duration
          )
            save(Number(draft));
          else setDraft(duration === null ? "" : String(duration));
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (valid) event.currentTarget.blur();
            else event.currentTarget.reportValidity();
          }
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            setDraft(duration === null ? "" : String(duration));
          }
        }}
      />
    </label>
  );
}
