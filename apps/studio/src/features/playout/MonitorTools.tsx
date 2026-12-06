import { Grid2X2, Scan } from "lucide-react";
import { createContext, useState } from "react";
import { tr, useLocale } from "../../i18n";
import { ReferenceBackdropMenu } from "../preview-backdrop/ReferenceBackdropControls";
import {
  type ReferenceBackdropState,
  useReferenceBackdropMedia,
} from "../preview-backdrop/useReferenceBackdropMedia";
import { HintButton } from "./HintButton";

export const MonitorBackdropContext =
  createContext<ReferenceBackdropState | null>(null);

export const MonitorBackdropProvider = MonitorBackdropContext.Provider;

/** Personal monitor overlays never enter the output frame or project data. */
export function useMonitorAppearance() {
  const [checker, setChecker] = useState(false);
  const [safe, setSafe] = useState(false);
  const backdrop = useReferenceBackdropMedia();
  return { checker, safe, setChecker, setSafe, backdrop };
}

export function MonitorTools({
  name,
  appearance,
}: {
  name: "PVW" | "PGM";
  appearance: ReturnType<typeof useMonitorAppearance>;
}) {
  useLocale();
  return (
    <div className="playout-monitor-tools">
      <ReferenceBackdropMenu
        media={appearance.backdrop.state}
        onSelectFile={appearance.backdrop.selectMediaFile}
        onStartCamera={appearance.backdrop.startCamera}
        onClear={appearance.backdrop.clearBackdrop}
        onRefreshDevices={appearance.backdrop.refreshDevices}
        ariaLabel={tr("{{value0}} 참고 카메라 배경", { value0: name })}
        iconOnly
      />
      <HintButton
        variant="ghost"
        size="icon-xs"
        aria-label={tr("{{value0}} 투명 격자", { value0: name })}
        aria-pressed={appearance.checker}
        hint={tr(
          "개인 모니터의 투명 영역 확인 · 실제 출력에는 포함되지 않습니다.",
        )}
        onClick={() => appearance.setChecker(!appearance.checker)}
      >
        <Grid2X2 aria-hidden="true" />
      </HintButton>
      <HintButton
        variant="ghost"
        size="icon-xs"
        aria-label={tr("{{value0}} 참고 안전영역", { value0: name })}
        aria-pressed={appearance.safe}
        hint={tr(
          "가장자리 10% 안쪽 참고 가이드 · 방송 규격 보증이 아닌 개인 보기이며 실제 출력에는 포함되지 않습니다.",
        )}
        onClick={() => appearance.setSafe(!appearance.safe)}
      >
        <Scan aria-hidden="true" />
      </HintButton>
    </div>
  );
}
