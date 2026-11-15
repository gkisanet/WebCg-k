import {
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { additionalEditorFontFamilies } from "@webcg/contracts";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Fonts } from "../../src/connected/assets/Fonts";
import { WorkspaceApi } from "../../src/connected/context";
import {
  type GraphicApi,
  RequestError,
  type StoredAsset,
} from "../../src/services/api";
import {
  PageBreadcrumb,
  PageBreadcrumbContext,
  type PageBreadcrumbDetail,
} from "../../src/shell/PageBreadcrumb";
import "../../src/style.css";
import "../../src/shell/layouts.css";
import "../../src/connected/connected.css";

const family = additionalEditorFontFamilies.find(
  (font) => font.id === "nanumsquareround",
);
if (!family) throw Error("Missing font fixture");
const approved = family.faces.map((face) => ({
  key: `${family.id}-${face.weight}`,
  name: `${family.name} ${face.weight}`,
  weight: face.weight,
  style: "normal",
  license: "SIL Open Font License 1.1",
  source: family.source,
  sha256: face.sha256,
  editorFace: { family: family.id, weight: face.weight },
  file: face.file,
}));
const state = {
  writes: [] as string[],
  previews: [] as string[],
  failPreview: new URLSearchParams(location.search).has("fail"),
  assets: new Map<string, StoredAsset>(),
  archived: new Set<string>(),
  revision: 0,
};
const readOnly = new URLSearchParams(location.search).has("viewer");
const snapshot = {};
const lifecycle = (id: string) => ({
  kind: "font",
  id,
  title: state.assets.get(id)?.name ?? id,
  revision: 1,
  lifecycleRevision: state.revision,
  archivedAt: state.archived.has(id) ? "2026-10-26T00:00:00.000Z" : null,
  purgeAfter: state.archived.has(id) ? "2026-11-25T00:00:00.000Z" : null,
  purgedAt: null,
  blockedReason: null,
});
// Product component and real WOFF2 bytes; all writes stay inside this fixture.
const api = {
  base: "/api/v2/workspaces/font-preview-fixture",
  owner: "font-preview-actor",
  workspace: "font-preview-fixture",
  allowed: (capability: string) => !readOnly || capability === "asset.use",
  session: { subscribe: () => () => {}, snapshot: () => snapshot },
  asset: (value: StoredAsset) => value,
  request: async (path: string) => {
    if (path === "/registered-fonts")
      return {
        items: approved.map(({ file: _file, ...font }) => {
          const asset = [...state.assets.values()].find(
            (asset) =>
              asset.kind === "font" && asset.registeredKey === font.key,
          );
          return {
            ...font,
            ...(asset
              ? {
                  registration: {
                    assetId: asset.id,
                    archivedAt: lifecycle(asset.id).archivedAt,
                  },
                }
              : {}),
          };
        }),
      };
    if (path.startsWith("/assets?"))
      return {
        items: [...state.assets.values()].filter(
          (asset) => !state.archived.has(asset.id),
        ),
        nextCursor: null,
      };
    const preview = /^\/registered-fonts\/([^/]+)\/content$/.exec(path);
    if (preview) {
      state.previews.push(preview[1] ?? "");
      if (state.failPreview) throw new RequestError(503, "asset_unavailable");
      const face = approved.find((face) => face.key === preview[1]);
      if (!face) throw Error("Unknown fixture face");
      const response = await fetch(`/fonts/${face.file}.woff2`);
      if (!response.ok) throw Error("Missing real font bytes");
      return response.arrayBuffer();
    }
    const status = /^\/resources\/font\/([^/]+)\/lifecycle$/.exec(path);
    if (status?.[1]) return lifecycle(status[1]);
    throw Error(`Unexpected font fixture read: ${path}`);
  },
  json: async (
    path: string,
    method: string,
    body: { registeredKey?: string },
  ) => {
    if (readOnly) throw Error("Read-only fixture mutation");
    state.writes.push(`${method} ${path}`);
    if (path === "/assets/fonts" && method === "POST") {
      const face = approved.find((face) => face.key === body.registeredKey);
      if (!face) throw Error("Unknown registration");
      const id = `font-${face.key}`;
      const asset: StoredAsset = {
        workspaceId: api.workspace,
        id,
        revision: 1,
        name: face.name,
        kind: "font",
        mimeType: "font/woff2",
        registeredKey: face.key,
        sha256: face.sha256,
        byteLength: 123,
        license: face.license,
        source: face.source,
        descriptor: {
          id,
          revision: 1,
          url: `${api.base}/assets/${id}/revisions/1/content`,
          weight: face.weight,
          style: "normal",
        },
        access: {
          scope: "workspace",
          ownerActorId: null,
          workspaceUsable: true,
        },
      };
      state.assets.set(id, asset);
      return asset;
    }
    const action = /^\/resources\/font\/([^/]+)\/(archive|restore)$/.exec(path);
    if (!action?.[1]) throw Error(`Unexpected font fixture mutation: ${path}`);
    if (action[2] === "archive") state.archived.add(action[1]);
    else state.archived.delete(action[1]);
    state.revision++;
    return lifecycle(action[1]);
  },
} as unknown as GraphicApi;

Object.assign(window, { fontLibraryFixture: state });
function Fixture() {
  const [detail, setDetail] = useState<PageBreadcrumbDetail | null>(null);
  return (
    <WorkspaceApi.Provider value={api}>
      <PageBreadcrumbContext.Provider value={setDetail}>
        <div
          className="app-shell"
          data-layout="management"
          data-sidebar-hidden="true"
        >
          <div className="app-column">
            <header className="app-header">
              <PageBreadcrumb
                workspace="폰트 검증"
                page="폰트"
                detail={detail}
              />
            </header>
            <main className="app-main">
              <Fonts />
            </main>
          </div>
        </div>
      </PageBreadcrumbContext.Provider>
    </WorkspaceApi.Provider>
  );
}
const route = createRootRoute({ component: Outlet });
const fonts = createRoute({
  getParentRoute: () => route,
  path: "/font-library-fixture/",
  validateSearch: (search) => search,
  component: Fixture,
});
const router = createRouter({
  routeTree: route.addChildren([fonts]),
  notFoundMode: "root",
  trailingSlash: "always",
});
const root = document.getElementById("root");
if (!root) throw Error("Missing font fixture root");
createRoot(root).render(<RouterProvider router={router} />);
