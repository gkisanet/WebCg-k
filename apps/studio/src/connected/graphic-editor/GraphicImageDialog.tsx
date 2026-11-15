import type { Capability } from "@webcg/contracts";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { GraphicImageDialogProps } from "../../features/graphic-editor/GraphicFieldControls";
import {
  type GraphicImageCandidate,
  GraphicImageDialogSurface,
  type GraphicImageLibraryItem,
} from "../../features/graphic-editor/GraphicImageDialogSurface";
import { graphicImageAssetPath } from "../../features/graphic-editor/graphic-image-source";
import { tr, useLocale } from "../../i18n";
import {
  type GraphicApi,
  messageFor,
  type Page,
  RequestError,
  type ResourceScope,
  type StoredAsset,
} from "../../services/api";
import { graphicImageVector } from "./graphic-image-vector";

type ImageAsset = Extract<StoredAsset, { kind: "image" }>;
function imageItem(asset: ImageAsset): GraphicImageLibraryItem {
  return {
    id: asset.id,
    name: asset.metadata?.title ?? asset.name,
    source: asset.descriptor.url,
    width: asset.original?.width ?? asset.width,
    height: asset.original?.height ?? asset.height,
  };
}

/** Existing image-selection screen backed by actual workspace assets. */
export function ConnectedGraphicImageDialog({
  api,
  scope = "workspace",
  programId,
  capability = "draft.edit",
  disabled = false,
  ...props
}: GraphicImageDialogProps & {
  api: GraphicApi;
  scope?: ResourceScope;
  programId?: string | null;
  capability?: Capability;
  disabled?: boolean;
}) {
  useLocale();
  useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
    api.session.snapshot,
  );
  const [library, setLibrary] = useState<{
    api: GraphicApi;
    scope: ResourceScope;
    items: GraphicImageLibraryItem[];
    loading: boolean;
    error: string;
  } | null>(null);
  const uploads = useRef(
    new WeakMap<
      File,
      {
        api: GraphicApi;
        scope: ResourceScope;
        programId?: string | null;
        key: string;
      }
    >(),
  );
  const allowed =
    !disabled && api.allowed(capability) && api.allowed("asset.use");
  useEffect(() => {
    if (!props.open || !allowed) return;
    const abort = new AbortController();
    setLibrary({ api, scope, items: [], loading: true, error: "" });
    void (async () => {
      try {
        const items: GraphicImageLibraryItem[] = [];
        let after: string | null = null;
        const cursors = new Set<string>();
        do {
          const page: Page<StoredAsset> = await api.request(
            `/assets?kind=image&scope=${scope === "private" ? "all" : "workspace"}&limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
            { signal: abort.signal },
          );
          if (abort.signal.aborted || !api.allowed("asset.use")) return;
          for (const value of page.items) {
            const asset = api.asset(value);
            if (
              asset.kind !== "image" ||
              (scope === "workspace" && !asset.access.workspaceUsable)
            )
              throw new Error("invalid_response");
            graphicImageAssetPath(
              asset.descriptor.url,
              api.base,
              window.location.origin,
            );
            if (!items.some((item) => item.id === asset.id))
              items.push(imageItem(asset));
          }
          after = page.nextCursor;
          if (after && cursors.has(after)) throw new Error("invalid_response");
          if (after) cursors.add(after);
        } while (after);
        if (!abort.signal.aborted && api.allowed("asset.use"))
          setLibrary({ api, scope, items, loading: false, error: "" });
      } catch (error) {
        if (!abort.signal.aborted)
          setLibrary({
            api,
            scope,
            items: [],
            loading: false,
            error: messageFor(error),
          });
      }
    })();
    return () => abort.abort();
  }, [api, props.open, allowed, scope]);
  const resolveCandidate = useCallback(
    async (candidate: GraphicImageCandidate, signal: AbortSignal) => {
      try {
        if (!allowed || !api.allowed(capability) || !api.allowed("asset.use"))
          throw new RequestError(403, "forbidden");
        let value: StoredAsset;
        if (candidate.file) {
          if (!api.allowed("asset.upload"))
            throw new RequestError(403, "forbidden");
          let command = uploads.current.get(candidate.file);
          if (
            command?.api !== api ||
            command.scope !== scope ||
            command.programId !== programId
          ) {
            command = { api, scope, programId, key: crypto.randomUUID() };
            uploads.current.set(candidate.file, command);
          }
          value = await api.request<StoredAsset>(
            `/assets/images?scope=${scope}&name=${encodeURIComponent(candidate.name)}&fileName=${encodeURIComponent(candidate.file.name)}${programId ? `&programId=${encodeURIComponent(programId)}` : ""}`,
            {
              method: "POST",
              body: candidate.file,
              signal,
              headers: {
                "Content-Type": candidate.vector
                  ? "image/svg+xml"
                  : candidate.file.type ||
                    /^data:([^;,]+)/.exec(candidate.source)?.[1] ||
                    "application/octet-stream",
                "Idempotency-Key": command.key,
              },
            },
          );
        } else {
          const target = graphicImageAssetPath(
            candidate.source,
            api.base,
            window.location.origin,
          );
          value = await api.request<StoredAsset>(target.path, { signal });
        }
        signal.throwIfAborted();
        if (!api.allowed(capability) || !api.allowed("asset.use"))
          throw new RequestError(403, "forbidden");
        const asset = api.asset(value);
        if (
          asset.kind !== "image" ||
          (scope === "workspace" && !asset.access.workspaceUsable)
        )
          throw new Error("invalid_response");
        const target = graphicImageAssetPath(
          asset.descriptor.url,
          api.base,
          window.location.origin,
        );
        if (target.id !== asset.id || target.revision !== asset.revision)
          throw new Error("invalid_response");
        if (!candidate.file && asset.descriptor.url !== candidate.source) {
          const before = graphicImageAssetPath(
            candidate.source,
            api.base,
            window.location.origin,
          );
          if (before.id !== asset.id || before.revision !== asset.revision)
            throw new Error("invalid_response");
        }
        setLibrary((old) => ({
          api,
          scope,
          items: [
            imageItem(asset),
            ...(old?.api === api && old.scope === scope
              ? old.items.filter((item) => item.id !== asset.id)
              : []),
          ],
          loading: false,
          error: "",
        }));
        return {
          name: asset.metadata?.title ?? asset.name,
          source: asset.descriptor.url,
          vector: await graphicImageVector(api, asset, signal),
        };
      } catch (error) {
        if (error instanceof RequestError && error.status === 403)
          void api.session.refreshAccess().catch(() => {});
        throw new Error(messageFor(error));
      }
    },
    [api, allowed, scope, programId, capability],
  );
  const current =
    allowed && library?.api === api && library.scope === scope ? library : null;
  return (
    <GraphicImageDialogSurface
      key={`${api.owner}:${api.workspace}:${scope}`}
      {...props}
      items={current?.items ?? []}
      options={current?.items.slice(0, 2) ?? []}
      disabled={!allowed}
      canUpload={api.allowed("asset.upload")}
      libraryLoading={allowed && (current?.loading ?? true)}
      libraryError={
        !allowed
          ? "현재 작업공간의 사진 사용 권한을 확인하세요."
          : (current?.error ?? "")
      }
      resolveCandidate={resolveCandidate}
      description={tr(
        "등록된 이미지 자산을 고르거나 PNG·JPG·WebP·SVG 파일을 불러오세요. 파일은 이미지 적용을 누르면 {{value0}} 자산으로 등록됩니다. SVG는 정적 벡터로 삽입합니다.",
        { value0: scope === "private" ? tr("개인") : tr("워크스페이스") },
      )}
    />
  );
}
