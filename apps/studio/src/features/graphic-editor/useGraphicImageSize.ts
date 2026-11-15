import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useGraphicImageSource } from "./GraphicImageSource";
import type { ImageSize } from "./graphic-image";

type State =
  | { status: "loading" | "error" | "empty"; size?: undefined }
  | { status: "ready"; size: ImageSize };
const loading: State = { status: "loading" },
  empty: State = { status: "empty" };
// Shared by editor, modal, and list thumbnails; do not decode the same data URL per preview.
const records = new Map<string, State>();
const pending = new Set<string>(),
  listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};
function load(source: string) {
  if (!source || records.has(source) || pending.has(source)) return;
  pending.add(source);
  const image = new Image();
  let finished = false;
  const finish = (success: boolean) => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    image.onload = image.onerror = null;
    records.set(
      source,
      success && image.naturalWidth > 0 && image.naturalHeight > 0
        ? {
            status: "ready",
            size: { width: image.naturalWidth, height: image.naturalHeight },
          }
        : { status: "error" },
    );
    pending.delete(source);
    for (const fn of listeners) fn();
  };
  const timeout = setTimeout(() => finish(false), 10_000);
  image.onload = () => finish(true);
  image.onerror = () => finish(false);
  image.src = source;
}
export function useGraphicImageSize(source: string) {
  const image = useGraphicImageSource(source);
  const displaySource = image.source;
  const state = useSyncExternalStore(subscribe, () =>
    displaySource ? (records.get(displaySource) ?? loading) : empty,
  );
  useEffect(() => load(displaySource), [displaySource]);
  const retry = useCallback(() => {
    if (image.status === "error") image.retry();
    else retryGraphicImageSize(displaySource);
  }, [image.status, image.retry, displaySource]);
  return {
    ...(image.status === "ready"
      ? state
      : { status: image.status, size: undefined }),
    source: displaySource,
    retry,
  };
}

export function retryGraphicImageSize(source: string) {
  if (records.get(source)?.status !== "error") return;
  records.delete(source);
  load(source);
  for (const fn of listeners) fn();
}
