import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { tr, useLocale } from "../i18n";
import "./preview-loading.css";

/** A brief preparation never mounts a loading message. Callers can place the
 * status below their monitor; nested preview layers suppress it with false. */
export function PreviewLoading({
  loading,
  target,
}: {
  loading: boolean;
  target?: HTMLElement | null | false;
}) {
  useLocale();
  const [delayed, setDelayed] = useState(false);
  const enabled = loading && target !== false;
  useEffect(() => {
    if (!enabled) {
      setDelayed(false);
      return;
    }
    const timer = setTimeout(() => setDelayed(true), 1000);
    return () => clearTimeout(timer);
  }, [enabled]);
  if (!enabled || !delayed) return null;
  const status = (
    <span
      className={target ? "preview-loading-inline" : "preview-loading"}
      role="status"
    >
      {tr("로딩 중…")}
    </span>
  );
  return target ? createPortal(status, target) : status;
}
