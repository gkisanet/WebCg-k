import { type ReactNode, useContext } from "react";
import { tr, useLocale } from "../../i18n";
import { ReferenceMediaLayer } from "../preview-backdrop/ReferenceBackdropControls";
import { MonitorBackdropContext } from "./MonitorTools";

/** The resizable panel surrounds a fixed broadcast frame, never stretches it. */
export function MonitorViewport({
  children,
  rehearsal = false,
}: {
  children: ReactNode;
  rehearsal?: boolean;
}) {
  useLocale();
  const backdrop = useContext(MonitorBackdropContext);
  return (
    <div className="playout-monitor-viewport">
      <div className="playout-monitor-frame">
        {backdrop && backdrop.kind !== "none" && (
          <ReferenceMediaLayer
            state={backdrop}
            className="playout-monitor-backdrop"
            alt={tr("참고 카메라 화면")}
          />
        )}
        {children}
        {rehearsal && (
          <span className="playout-rehearsal-notice">{tr("리허설")}</span>
        )}
      </div>
    </div>
  );
}
