import type { ReactNode } from "react";
import { tr, useLocale } from "../../i18n";

/** The resizable panel surrounds a fixed broadcast frame, never stretches it. */
export function MonitorViewport({
  children,
  rehearsal = false,
}: {
  children: ReactNode;
  rehearsal?: boolean;
}) {
  useLocale();
  return (
    <div className="playout-monitor-viewport">
      <div className="playout-monitor-frame">
        {children}
        {rehearsal && (
          <span className="playout-rehearsal-notice">{tr("리허설")}</span>
        )}
      </div>
    </div>
  );
}
