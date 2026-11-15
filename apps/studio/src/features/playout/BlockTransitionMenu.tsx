import {
  isCuesheetHtml,
  type PlayoutBlock,
  type PlayoutEdit,
} from "@webcg/contracts";
import { Blend, LogIn, LogOut, Scissors, Sparkles } from "lucide-react";
import { useEffect, useRef } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { tr, useLocale } from "../../i18n";
import { HintButton } from "./HintButton";
export function BlockTransitionMenu({
  block,
  sequenceId,
  side,
  disabled,
  change,
  detail = false,
  motion,
  test,
  select,
}: {
  block: PlayoutBlock;
  sequenceId: string;
  side: "in" | "out";
  disabled: boolean;
  change: (
    edit: Extract<PlayoutEdit["edit"], { kind: "block.transitions" }>,
  ) => void;
  detail?: boolean;
  motion?: { in: boolean; out: boolean };
  test?: () => void;
  select?: () => void;
}) {
  useLocale();
  const value = block.transitions?.[side] ?? { kind: "cut" },
    Icon = side === "in" ? LogIn : LogOut;
  const MotionIcon =
    value.kind === "cut" ? Scissors : value.kind === "fade" ? Blend : Sparkles;
  const fadeDuration = useRef(300);
  useEffect(() => {
    if (value.kind === "fade") fadeDuration.current = value.durationMs;
  }, [value]);
  const describe =
    value.kind === "builtin"
      ? "자체 모션"
      : value.kind === "cut"
        ? "컷"
        : `페이드 ${value.durationMs}ms`;
  const label = `${block.usage.title} ${side.toUpperCase()} 전환${detail ? " 속성" : ""}`;
  const update = (next: typeof value) =>
    change({
      kind: "block.transitions",
      sequenceId,
      blockId: block.id,
      transitions: {
        in: block.transitions?.in ?? { kind: "cut" },
        out: block.transitions?.out ?? { kind: "cut" },
        [side]: next,
      },
    });
  if (!detail) {
    const next =
      value.kind === "fade"
        ? { kind: "cut" as const }
        : value.kind === "cut" && motion?.[side]
          ? { kind: "builtin" as const }
          : { kind: "fade" as const, durationMs: fadeDuration.current };
    const nextName =
      next.kind === "cut"
        ? "CUT"
        : next.kind === "builtin"
          ? "HTML 자체 모션"
          : "FADE";
    return (
      <span className={`playout-motion-badge playout-motion-badge-${side}`}>
        <HintButton
          variant="ghost"
          size="xs"
          className={`playout-edge playout-edge-${side}`}
          disabled={disabled}
          aria-label={label}
          hint={tr(
            "{{value0}} · {{value1}} · 클릭하면 {{value2}} · 시간은 타임라인 상단에서 설정",
            { value0: label, value1: describe, value2: nextName },
          )}
          data-transition={value.kind}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            select?.();
            update(next);
          }}
        >
          <MotionIcon size={15} aria-hidden="true" />
        </HintButton>
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <HintButton
          variant="ghost"
          size="xs"
          className={`playout-edge playout-edge-${side}`}
          disabled={disabled}
          aria-label={label}
          hint={tr(
            "{{value0}} · {{value1}} · 클릭하여 CUT / FADE / 자체 모션 선택",
            { value0: label, value1: describe },
          )}
          data-transition={value.kind}
        >
          {detail ? (
            <>
              <Icon size={12} aria-hidden="true" />
              <span>
                {value.kind === "builtin"
                  ? tr("자체 모션")
                  : value.kind.toUpperCase()}
                {value.kind === "fade" ? ` ${value.durationMs} ms` : ""}
              </span>
            </>
          ) : (
            <MotionIcon size={12} aria-hidden="true" />
          )}
        </HintButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align={side === "in" ? "start" : "end"}>
        <DropdownMenuLabel>
          {side === "in" ? tr("IN · 등장") : tr("OUT · 퇴장")} · {describe}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={value.kind}
          onValueChange={(next) =>
            update(
              next === "cut" || next === "builtin"
                ? { kind: next }
                : { kind: "fade", durationMs: fadeDuration.current },
            )
          }
        >
          <DropdownMenuRadioItem value="cut">
            {tr("CUT · 컷")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="fade">
            {tr("FADE · 페이드")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="builtin" disabled={!motion?.[side]}>
            {tr("자체 모션 · HTML {{value0}}", {
              value0: side === "in" ? tr("등장") : tr("퇴장"),
            })}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {!motion?.[side] && (
          <DropdownMenuLabel className="playout-transition-note">
            {isCuesheetHtml(block.usage)
              ? tr(
                  "이 게시본은 해당 방향의 자체 모션 선택을 지원하지 않습니다.",
                )
              : tr("HTML에 선언한 자체 모션을 선택할 수 있습니다.")}
          </DropdownMenuLabel>
        )}
        {isCuesheetHtml(block.usage) && !motion && (
          <DropdownMenuLabel className="playout-transition-note">
            {tr("기존 HTML: CUT·FADE는 외부 전환이며 내부 동작은 유지됩니다.")}
          </DropdownMenuLabel>
        )}
        {test && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={test}>
              {tr("개인 PVW에서 전환 시험")}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
