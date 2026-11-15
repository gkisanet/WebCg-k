import type { CatalogRecord, CatalogSummary } from "@webcg/contracts";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import {
  type GraphicApi,
  messageFor,
  type Page,
  type ResourceScope,
  type StoredAsset,
} from "../../services/api";
import {
  type WorkbenchGrid,
  type WorkbenchImageAsset,
  workbenchGrid,
  workbenchImageAsset,
} from "./graphic-workbench-resources";

type ResourceState<T> = {
  api: GraphicApi;
  scope: ResourceScope;
  attempt: number;
  items: T[];
  loading: boolean;
  error: string;
};

/** Authenticated replacements for the workbench's existing image cards and
 * grid selection. Errors stay separate: a grid failure cannot erase images,
 * and neither auxiliary list prevents opening an editable graphic original. */
export function useGraphicWorkbenchResources(
  api: GraphicApi,
  scope: ResourceScope | null,
  options: { images?: boolean } = {},
) {
  useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
    api.session.snapshot,
  );
  const [images, setImages] =
    useState<ResourceState<WorkbenchImageAsset> | null>(null);
  const [grids, setGrids] = useState<ResourceState<WorkbenchGrid> | null>(null);
  const [imageAttempt, setImageAttempt] = useState(0);
  const [gridAttempt, setGridAttempt] = useState(0);
  const imageAllowed =
    options.images !== false &&
    scope !== null &&
    api.allowed("draft.read") &&
    api.allowed("asset.use");
  const gridAllowed = scope !== null && api.allowed("draft.read");
  const refreshImages = useCallback(
    () => setImageAttempt((value) => value + 1),
    [],
  );
  const refreshGrids = useCallback(
    () => setGridAttempt((value) => value + 1),
    [],
  );

  useEffect(() => {
    if (!imageAllowed || !scope) {
      setImages(null);
      return;
    }
    const abort = new AbortController();
    setImages({
      api,
      scope,
      attempt: imageAttempt,
      items: [],
      loading: true,
      error: "",
    });
    void (async () => {
      try {
        const items: WorkbenchImageAsset[] = [],
          sources = new Set<string>();
        const cursors = new Set<string>();
        let after: string | null = null;
        do {
          const page: Page<StoredAsset> = await api.request(
            `/assets?kind=image&scope=${scope === "private" ? "all" : "workspace"}&limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
            { signal: abort.signal },
          );
          if (abort.signal.aborted || !api.allowed("asset.use")) return;
          for (const value of page.items) {
            const item = workbenchImageAsset(value, {
              workspaceId: api.workspace,
              ownerId: api.owner,
              scope,
              origin: window.location.origin,
            });
            if (!sources.has(item.source)) {
              items.push(item);
              sources.add(item.source);
            }
          }
          after = page.nextCursor;
          if (after && cursors.has(after)) throw new Error("invalid_cursor");
          if (after) cursors.add(after);
        } while (after);
        if (!abort.signal.aborted && api.allowed("asset.use"))
          setImages({
            api,
            scope,
            attempt: imageAttempt,
            items,
            loading: false,
            error: "",
          });
      } catch (error) {
        if (!abort.signal.aborted)
          setImages({
            api,
            scope,
            attempt: imageAttempt,
            items: [],
            loading: false,
            error: messageFor(error),
          });
      }
    })();
    return () => abort.abort();
  }, [api, scope, imageAllowed, imageAttempt]);

  useEffect(() => {
    if (!gridAllowed || !scope) {
      setGrids(null);
      return;
    }
    const abort = new AbortController();
    setGrids({
      api,
      scope,
      attempt: gridAttempt,
      items: [],
      loading: true,
      error: "",
    });
    void (async () => {
      try {
        const items: WorkbenchGrid[] = [],
          ids = new Set<string>();
        const cursors = new Set<string>();
        let after: string | null = null;
        do {
          const page: Page<CatalogSummary> = await api.request(
            `/catalog/grid?limit=50${after ? `&after=${encodeURIComponent(after)}` : ""}`,
            { signal: abort.signal },
          );
          for (const summary of page.items) {
            if (
              summary.workspaceId !== api.workspace ||
              summary.kind !== "grid" ||
              !api.validAccess(summary.access) ||
              !Number.isSafeInteger(summary.revision) ||
              summary.revision < 1
            )
              throw new Error("invalid_grid_summary");
            if (ids.has(summary.id)) continue;
            const record = await api.request<CatalogRecord>(
              `/catalog/grid/${encodeURIComponent(summary.id)}`,
              { signal: abort.signal },
            );
            if (record.id !== summary.id || record.revision < summary.revision)
              throw new Error("invalid_grid_identity");
            items.push(
              workbenchGrid(record, {
                workspaceId: api.workspace,
                ownerId: api.owner,
              }),
            );
            ids.add(summary.id);
          }
          after = page.nextCursor;
          if (after && cursors.has(after)) throw new Error("invalid_cursor");
          if (after) cursors.add(after);
        } while (after);
        if (!abort.signal.aborted && api.allowed("draft.read"))
          setGrids({
            api,
            scope,
            attempt: gridAttempt,
            items,
            loading: false,
            error: "",
          });
      } catch (error) {
        if (!abort.signal.aborted)
          setGrids({
            api,
            scope,
            attempt: gridAttempt,
            items: [],
            loading: false,
            error: messageFor(error),
          });
      }
    })();
    return () => abort.abort();
  }, [api, scope, gridAllowed, gridAttempt]);

  useEffect(() => {
    const focus = () => {
      if (imageAllowed) refreshImages();
      if (gridAllowed) refreshGrids();
    };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [imageAllowed, gridAllowed, refreshImages, refreshGrids]);

  const currentImages =
    imageAllowed &&
    images?.api === api &&
    images.scope === scope &&
    images.attempt === imageAttempt
      ? images
      : null;
  const currentGrids =
    gridAllowed &&
    grids?.api === api &&
    grids.scope === scope &&
    grids.attempt === gridAttempt
      ? grids
      : null;
  return {
    imageAssets: currentImages?.items ?? [],
    grids: currentGrids?.items ?? [],
    imageLoading: imageAllowed && (currentImages?.loading ?? true),
    gridLoading: gridAllowed && (currentGrids?.loading ?? true),
    imageError: currentImages?.error ?? "",
    gridError: currentGrids?.error ?? "",
    refreshImages,
    refreshGrids,
  };
}
