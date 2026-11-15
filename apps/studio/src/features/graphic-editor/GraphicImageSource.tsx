import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { GraphicApi } from "../../services/api";
import { GraphicImageSourceStore } from "./graphic-image-source";

const Context = createContext<GraphicImageSourceStore | null>(null);

export function GraphicImageSourceProvider({
  api,
  children,
  apiOrigin = window.location.origin,
}: {
  api: GraphicApi;
  children: ReactNode;
  apiOrigin?: string;
}) {
  const store = useMemo(
    () => new GraphicImageSourceStore(api, apiOrigin),
    [api, apiOrigin],
  );
  return <Context.Provider value={store}>{children}</Context.Provider>;
}

/** Reference mode is identity. Product mode resolves only display addresses within the current scope. */
export function useGraphicImageSource(source: string) {
  const store = useContext(Context);
  const identity = useMemo(
    () => ({
      status: source ? ("ready" as const) : ("empty" as const),
      source,
    }),
    [source],
  );
  const snapshot = useCallback(
    () => store?.snapshot(source) ?? identity,
    [store, source, identity],
  );
  const subscribe = useCallback(
    (listener: () => void) => store?.subscribe(listener, source) ?? (() => {}),
    [store, source],
  );
  const state = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (state.status === "loading") store?.load(source);
  }, [store, source, state.status]);
  const retry = useCallback(() => store?.retry(source), [store, source]);
  return { ...state, retry };
}

export function GraphicImagePreview({
  source,
  alt = "",
  ...props
}: Omit<React.ImgHTMLAttributes<HTMLImageElement>, "src"> & {
  source: string;
}) {
  const image = useGraphicImageSource(source);
  return (
    <img
      {...props}
      alt={alt}
      src={image.source || undefined}
      data-image-status={image.status}
    />
  );
}
