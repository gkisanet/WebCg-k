import { type RefObject, useRef, useState } from "react";
import { useWorkPreference } from "../../connected/shell/use-work-preference";
import { tr, useLocale } from "../../i18n";

type Layout = {
  closed: string[];
  hideLibrary: boolean;
  hideDetail: boolean;
  libraryWidth: number;
  detailWidth: number;
};
const defaults: Layout = {
  closed: [],
  hideLibrary: false,
  hideDetail: false,
  libraryWidth: 240,
  detailWidth: 420,
};
const layouts = new Map<string, Layout>();

export function useCuePanels(key: string) {
  const preferences = useWorkPreference("cuesheet");
  const [closed, setClosed] = useState(() => layouts.get(key)?.closed ?? []);
  const layout = { ...preferences.value, closed };
  const setLayout = (patch: Partial<Layout>) => {
    const { closed: nextClosed, ...panels } = patch;
    if (nextClosed) setClosed(nextClosed);
    if (Object.keys(panels).length) preferences.patch(panels);
    layouts.set(key, { ...layout, ...patch });
  };
  return {
    layout,
    setLayout,
    reset: () => {
      preferences.reset();
      setClosed([]);
      layouts.set(key, defaults);
    },
  };
}

export function CuePanelSeparator({
  side,
  group,
  value,
  onChange,
}: {
  side: "library" | "detail";
  group: RefObject<HTMLDivElement | null>;
  value: number;
  onChange: (width: number) => void;
}) {
  useLocale();
  const drag = useRef<{ x: number; width: number } | null>(null);
  const selector =
    side === "library" ? ".cue-work-library" : ".cue-work-inspector";
  const minimum = side === "library" ? 160 : 280;
  const maximum = side === "library" ? 480 : 720;
  const width = () =>
    group.current?.querySelector(selector)?.getBoundingClientRect().width ??
    value;
  const resize = (next: number) => {
    const container = group.current;
    if (!container) return;
    const other =
      container
        .querySelector(
          side === "library" ? ".cue-work-inspector" : ".cue-work-library",
        )
        ?.getBoundingClientRect().width ?? 0;
    const available = container.clientWidth - other - 276;
    onChange(Math.round(Math.max(minimum, Math.min(maximum, available, next))));
  };
  return (
    <hr
      className={`cue-panel-separator cue-panel-separator-${side}`}
      tabIndex={0}
      aria-label={
        side === "library" ? tr("라이브러리 너비") : tr("상세 패널 너비")
      }
      aria-orientation="vertical"
      aria-valuemin={minimum}
      aria-valuemax={maximum}
      aria-valuenow={value}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.focus();
        drag.current = { x: event.clientX, width: width() };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current)
          resize(
            drag.current.width +
              (event.clientX - drag.current.x) * (side === "library" ? 1 : -1),
          );
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onLostPointerCapture={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key))
          return;
        event.preventDefault();
        resize(
          event.key === "Home"
            ? minimum
            : event.key === "End"
              ? maximum
              : width() +
                (event.key === "ArrowRight" ? 1 : -1) *
                  (side === "library" ? 1 : -1) *
                  (event.shiftKey ? 32 : 16),
        );
      }}
    />
  );
}
