import type {
  GraphicDataAssets,
  GraphicPublication,
  GraphicUsage,
  ImageAsset,
} from "@webcg/contracts";
import { useEffect, useMemo, useState } from "react";
import { tr } from "../i18n";
import type { GraphicApi, StoredAsset } from "./api";
import { type ItemPreview, itemPreview } from "./usage";

/** Resolve only data photos not already pinned inside the publication. The request key
 * excludes text/adjustments so typing never refetches image descriptors. */
export function useItemPreview(
  api: GraphicApi,
  publication: GraphicPublication | undefined,
  item: GraphicUsage,
): ItemPreview & {
  retry: () => void;
  retryable: boolean;
  loading: boolean;
  dataAssets?: GraphicDataAssets;
} {
  const refs = [
    ...new Map(
      Object.values(item.data.values).flatMap((value) =>
        typeof value !== "string" &&
        value.type === "asset" &&
        !publication?.definition.base.assets.some(
          (asset) =>
            asset.id === value.asset.id &&
            asset.revision === value.asset.revision,
        )
          ? [
              [
                `${value.asset.id}@${value.asset.revision}`,
                value.asset,
              ] as const,
            ]
          : [],
      ),
    ).values(),
  ].sort((a, b) => a.id.localeCompare(b.id));
  const key = JSON.stringify(refs);
  const [resolved, setResolved] = useState<{
    key: string;
    assets: ImageAsset[];
    error: boolean;
  } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((n) => n + 1);
  useEffect(() => {
    void attempt;
    const references = JSON.parse(key) as { id: string; revision: number }[];
    if (!references.length) return;
    let live = true;
    const abort = new AbortController();
    setResolved(null);
    void Promise.all(
      references.map(async (ref) => {
        const asset = await api.request<StoredAsset>(
          `/assets/${encodeURIComponent(ref.id)}/revisions/${ref.revision}`,
          { signal: abort.signal },
        );
        if (
          asset.kind !== "image" ||
          asset.id !== ref.id ||
          asset.revision !== ref.revision ||
          asset.workspaceId !== api.workspace
        )
          throw new Error("data_asset_invalid");
        return asset.descriptor;
      }),
    )
      .then((assets) => {
        if (live) setResolved({ key, assets, error: false });
      })
      .catch(() => {
        if (live) setResolved({ key, assets: [], error: true });
      });
    return () => {
      live = false;
      abort.abort();
    };
  }, [api, key, attempt]);
  const preview = useMemo((): ItemPreview => {
    if (!publication)
      return {
        status: "blocked",
        get reason() {
          return tr("게시본을 불러오는 중");
        },
      };
    if (key !== "[]" && resolved?.key !== key)
      return {
        status: "blocked",
        get reason() {
          return tr("항목 사진을 불러오고 있습니다…");
        },
      };
    if (key !== "[]" && resolved?.error)
      return {
        status: "blocked",
        get reason() {
          return tr(
            "항목 사진을 불러오지 못했습니다. 자산 접근 권한과 연결을 확인하세요.",
          );
        },
      };
    return itemPreview(publication, item, {
      schemaVersion: 1,
      workspaceId: api.workspace,
      assets: key === "[]" ? [] : (resolved?.assets ?? []),
      assetFamilies: [],
    });
  }, [api.workspace, publication, item, key, resolved]);
  return {
    ...preview,
    loading: !publication || (key !== "[]" && resolved?.key !== key),
    ...(key === "[]" || (resolved?.key === key && !resolved.error)
      ? {
          dataAssets: {
            schemaVersion: 1 as const,
            workspaceId: api.workspace,
            assets: key === "[]" ? [] : (resolved?.assets ?? []),
            assetFamilies: [],
          },
        }
      : {}),
    retry,
    retryable: key !== "[]" && resolved?.key === key && resolved.error,
  };
}
