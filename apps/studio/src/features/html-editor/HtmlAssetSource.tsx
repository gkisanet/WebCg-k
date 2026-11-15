import type { HtmlAssetFetcher } from "@webcg/scene/html-runtime";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import type { GraphicApi } from "../../services/api";
import { graphicImageAssetPath } from "../graphic-editor/graphic-image-source";

const HtmlAssets = createContext<HtmlAssetFetcher | undefined>(undefined);
export const HtmlAssetFetcherProvider = HtmlAssets.Provider;
export const useHtmlAssets = () => useContext(HtmlAssets);

/** Credentials stay in the host; an isolated execution realm receives verified bytes only. */
export function HtmlAssetSource({
  api,
  children,
}: {
  api: GraphicApi;
  children: React.ReactNode;
}) {
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const source = useMemo(() => {
    const stop = new AbortController();
    const fetchAsset: HtmlAssetFetcher = async (url, init) => {
      if (
        stop.signal.aborted ||
        api.session.snapshot() !== auth ||
        !api.allowed("asset.use")
      )
        throw new Error("자산 접근을 다시 확인하세요.");
      const target = graphicImageAssetPath(url, api.base, location.origin);
      const response = await api.request<Response>(
        `${target.path}/content`,
        { signal: AbortSignal.any([stop.signal, init.signal]) },
        async (r) => r,
      );
      if (
        stop.signal.aborted ||
        api.session.snapshot() !== auth ||
        !api.allowed("asset.use")
      )
        throw new Error("자산 접근이 종료되었습니다.");
      return response;
    };
    return { stop, fetchAsset };
  }, [api, auth]);
  useEffect(() => () => source.stop.abort(), [source]);
  return (
    <HtmlAssets.Provider value={source.fetchAsset}>
      {children}
    </HtmlAssets.Provider>
  );
}
