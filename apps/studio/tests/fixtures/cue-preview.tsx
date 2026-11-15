/** Product preview with synthetic media; no stored account or cuesheet writes. */
import type { GraphicPublication, GraphicUsage } from "@webcg/contracts";
import { SceneRuntime } from "@webcg/scene";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { MixedUsagePreview } from "../../src/components/MixedUsagePreview";
import { CuesheetGraphicPreview } from "../../src/connected/cuesheet/CuesheetGraphicPreview";
import type { CuesheetRecord, GraphicApi } from "../../src/services/api";
import { itemPreview } from "../../src/services/usage";
import { workspaceAssetFetcher } from "../../src/services/workspace-assets";
import "../../src/style.css";
import "../../src/features/playout/playout.css";
import "../../src/connected/connected.css";
import "../../src/features/cuesheet/cue-compact.css";

const base = "/api/v2/workspaces/workspace-a";
declare global {
  interface Window {
    cuePreviewData: { publication: GraphicPublication; usage: GraphicUsage };
    expectedCuePreview: () => Promise<string>;
  }
}
const { publication, usage } = window.cuePreviewData;
const publications = new Map([[`${publication.definition.id}@1`, publication]]);
const record: CuesheetRecord = {
  cuesheet: {
    schemaVersion: 1,
    id: usage.cuesheetId,
    workspaceId: usage.workspaceId,
    revision: 1,
    title: "문구 편집 검증",
    airDate: null,
    airTime: null,
    assigneeActorId: null,
    programId: null,
  },
  items: [usage],
};
let authority = { phase: "ready", serial: 0 };
let permitted = true;
const listeners = new Set<() => void>();
const api = {
  workspace: usage.workspaceId,
  allowed: () => permitted,
  session: {
    snapshot: () => authority,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    accessToken: async () => "cue-preview-fixture",
  },
  request: async (path: string, init?: RequestInit) => {
    const response = await fetch(`${base}${path}`, init);
    if (!response.ok) throw Error("fixture_asset_failed");
    return response.json();
  },
} as unknown as GraphicApi;
function Fixture() {
  const [text, setText] = useState("원본 문구");
  const [photoId, setPhotoId] = useState("data-photo");
  const [loadingTarget, setLoadingTarget] = useState<HTMLSpanElement | null>(
    null,
  );
  const values = {
    "title-field": text,
    "photo-field": {
      type: "asset" as const,
      asset: { id: photoId, revision: 1 },
    },
  };
  window.expectedCuePreview = async () => {
    const value = itemPreview(
      publication,
      {
        ...usage,
        data: {
          ...usage.data,
          values: { ...usage.data.values, "title-field": text },
        },
      },
      {
        schemaVersion: 1,
        workspaceId: usage.workspaceId,
        assets: [
          {
            id: photoId,
            revision: 1,
            url: `${base}/assets/${photoId}/revisions/1/content`,
          },
        ],
        assetFamilies: [],
      },
    );
    if (value.status !== "ready") throw Error(value.reason);
    const host = document.querySelector<HTMLCanvasElement>(
      ".cue-graphic-preview-screen canvas",
    );
    if (!host) throw Error("Missing preview canvas");
    const canvas = document.createElement("canvas");
    const runtime = new SceneRuntime(canvas, () => {}, {
      fetchAsset: workspaceAssetFetcher({
        apiOrigin: location.origin,
        workspaceId: usage.workspaceId,
        accessToken: async () => "cue-preview-fixture",
      }),
    });
    try {
      await runtime.render(
        value.input,
        {
          width: host.width / devicePixelRatio,
          height: host.height / devicePixelRatio,
          left: 0,
          top: 0,
          dpr: devicePixelRatio,
        },
        undefined,
        { cache: false },
      );
      return canvas.toDataURL();
    } finally {
      runtime.dispose();
    }
  };
  return (
    <main style={{ width: 720, margin: 24 }}>
      <label>
        방송 문구
        <textarea
          aria-label="방송 문구"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <button type="button" onClick={() => setPhotoId("next-photo")}>
        사진 변경
      </button>
      <button
        type="button"
        onClick={() => {
          permitted = false;
          authority = { phase: "ready", serial: authority.serial + 1 };
          for (const listener of listeners) listener();
        }}
      >
        사진 권한 해제
      </button>
      {location.search === "?mixed" ? (
        <div className="cue-graphic-preview">
          <div className="cue-graphic-preview-screen">
            <MixedUsagePreview
              api={api}
              blocks={[
                {
                  id: usage.id,
                  usage: { ...usage, data: { ...usage.data, values } },
                },
              ]}
              publications={publications}
              label="혼합 그래픽 미리보기"
              loadingTarget={loadingTarget}
            />
          </div>
          <div className="cue-graphic-preview-tools">
            <span ref={setLoadingTarget} />
          </div>
        </div>
      ) : (
        <CuesheetGraphicPreview
          api={api}
          record={record}
          selected={usage.id}
          publications={publications}
          drafts={{
            [usage.id]: {
              base: record,
              item: usage,
              values,
            },
          }}
        />
      )}
    </main>
  );
}
const root = document.getElementById("root");
if (!root) throw Error("Missing fixture root");
createRoot(root).render(<Fixture />);
