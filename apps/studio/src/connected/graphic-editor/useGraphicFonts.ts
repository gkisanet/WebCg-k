import { canonicalJson, staticEditorAssetFace } from "@webcg/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";
import {
  fontFamilies,
  type SpecimenFamily,
} from "../../features/assets/font-library-data";
import { registerManagedFont } from "../../features/assets/font-loader";
import { graphicImageAssetPath } from "../../features/graphic-editor/graphic-image-source";
import {
  type GraphicApi,
  messageFor,
  type ResourceScope,
  type StoredAsset,
} from "../../services/api";
import { libraryPages } from "../library/library-api";

/** Only this actor's accessible byte-identified faces enter the current selectors. */
export function useGraphicFonts(api: GraphicApi, scope: ResourceScope | null) {
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const [result, setResult] = useState<{
    api: GraphicApi;
    auth: typeof auth;
    scope: ResourceScope | null;
    families: SpecimenFamily[];
    error: string;
  } | null>(null);
  useEffect(() => {
    if (!scope || !api.allowed("asset.use")) return;
    const abort = new AbortController(),
      cleanups: (() => void)[] = [];
    const authorized = () =>
      !abort.signal.aborted &&
      api.session.snapshot() === auth &&
      api.allowed("asset.use");
    void libraryPages<StoredAsset>(
      api,
      "/assets?kind=font&scope=all",
      abort.signal,
      100,
    )
      .then((records) => {
        if (!authorized()) return;
        const custom = new Map<string, SpecimenFamily>();
        for (const value of records) {
          const asset = api.asset(value);
          if (
            asset.kind !== "font" ||
            !asset.sha256 ||
            (scope === "workspace" && !asset.access.workspaceUsable)
          )
            continue;
          const face = staticEditorAssetFace({
            ...asset.descriptor,
            sha256: asset.sha256,
          });
          if (
            !face?.family.startsWith("asset-font-") ||
            custom.has(face.family)
          )
            continue;
          const family: SpecimenFamily = {
            id: face.family,
            name: `${asset.name} · ${asset.descriptor.weight}${asset.descriptor.style === "italic" ? " 기울임" : ""}`,
            category: "사용자",
            file: face.family,
            weights: [face.weight],
            source: asset.source,
          };
          const target = graphicImageAssetPath(
            asset.descriptor.url,
            api.base,
            location.origin,
          );
          if (
            target.id !== asset.id ||
            target.revision !== asset.revision ||
            canonicalJson({ id: asset.id, revision: asset.revision }) !==
              canonicalJson({
                id: asset.descriptor.id,
                revision: asset.descriptor.revision,
              })
          )
            throw Error("invalid_font_identity");
          custom.set(face.family, family);
          cleanups.push(
            registerManagedFont(family, async () => {
              if (!authorized()) throw Error("서체 접근을 다시 확인하세요.");
              const bytes = await api.request<ArrayBuffer>(
                `${target.path}/content`,
                { signal: abort.signal },
                (r) => r.arrayBuffer(),
              );
              if (!authorized()) throw Error("서체 접근이 종료되었습니다.");
              const digest = Array.from(
                new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
                (n) => n.toString(16).padStart(2, "0"),
              ).join("");
              if (
                digest !== asset.sha256 ||
                bytes.byteLength !== asset.byteLength
              )
                throw Error("서체 파일 무결성을 확인할 수 없습니다.");
              return bytes;
            }),
          );
        }
        if (authorized())
          setResult({
            api,
            auth,
            scope,
            families: [...fontFamilies, ...custom.values()],
            error: "",
          });
      })
      .catch((e) => {
        if (authorized())
          setResult({
            api,
            auth,
            scope,
            families: fontFamilies,
            error: messageFor(e),
          });
      });
    return () => {
      abort.abort();
      for (const cleanup of cleanups) cleanup();
    };
  }, [api, auth, scope]);
  const current =
    result?.api === api && result.auth === auth && result.scope === scope
      ? result
      : null;
  return {
    families: current?.families ?? fontFamilies,
    error: current?.error ?? "",
    loading: !!scope && api.allowed("asset.use") && !current,
  };
}
