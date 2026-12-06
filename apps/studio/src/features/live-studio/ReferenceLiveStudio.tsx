import { useNavigate } from "@tanstack/react-router";
import {
  buildLiveStudioOutputUrl,
  gridDocumentSchema,
  gridDocumentToLiveCustomLayout,
  type LiveCameraPreset,
  type LiveCustomLayout,
  type LiveHtmlDocument,
  type LiveQueueItem,
  liveLayoutToGridDocument,
  resolveLiveCameraLayout,
} from "@webcg/contracts";
import { useMemo, useState } from "react";
import { tr, useLocale } from "../../i18n";
import { allowed, pageById } from "../../model";
import { pages } from "../../shell/navigation-catalog";
import { Missing } from "../../shell/Pages";
import { useMock } from "../../state";
import { newId, usePrograms } from "../program/program-data";
import { LiveStudioSurface } from "./LiveStudioSurface";

const CREATOR_CORE_PAGE_IDS = new Set([
  "dashboard",
  "live-studio",
  "cuesheets",
  "playout",
  "grids",
  "html",
]);

const CREATOR_FAVORITE_IDS = ["live-studio", "cuesheets", "playout", "grids"];

export function ReferenceLiveStudio() {
  useLocale();
  const navigate = useNavigate();
  const { person, menu, setMenu } = useMock();
  const { data, update } = usePrograms();
  const page = pageById("live-studio");
  const [selectedProjectId, setSelectedProjectId] = useState(
    () => data.projects[0]?.id ?? "demo-live",
  );
  const [localChannelId] = useState(() =>
    Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) =>
      b.toString(16).padStart(2, "0"),
    ).join(""),
  );
  const [obsUrl, setObsUrl] = useState("");
  const simpleMenu =
    menu.hidden.includes("newsroom") && menu.hidden.includes("review");
  const availableGrids = useMemo(
    () => data.grids.slice(0, 20).map((g) => ({ id: g.id, title: g.title })),
    [data.grids],
  );

  if (page && !allowed(page, person)) {
    return <Missing denied />;
  }

  const projects = data.projects.map((p) => ({
    id: p.id,
    title: p.title,
    outlet: p.outlet,
  }));

  return (
    <LiveStudioSurface
      parents={[
        {
          label: tr("대시보드"),
          to: "/dashboard/",
          ariaLabel: tr("대시보드로 돌아가기"),
        },
      ]}
      isReference
      availableTemplates={data.graphics.slice(0, 8).map((g) => ({
        id: g.id,
        title: g.title,
        kind: "graphic",
      }))}
      projects={projects}
      selectedProjectId={selectedProjectId}
      onSelectProject={setSelectedProjectId}
      obsUrl={obsUrl}
      outputChannelId={localChannelId}
      onIssueObsUrl={() => {
        const url = buildLiveStudioOutputUrl(
          "/live-output/",
          window.location.origin,
          localChannelId,
          { local: true },
        );
        setObsUrl(url);
      }}
      onSaveHtmlToLibrary={(
        item: LiveQueueItem,
        document: LiveHtmlDocument,
      ) => {
        update((draft) => {
          draft.htmlGraphics.unshift({
            id: newId(),
            title: (item.title || item.headline).slice(0, 120),
            program: draft.programs[0]?.title ?? "공용",
            programId: draft.programs[0]?.id,
            owner: person.name,
            date: "방금",
            status: "초안",
            detail: "라이브 퀵 스튜디오 AI HTML 모션 그래픽",
            variant: 0,
            version: 1,
            document,
            publications: [],
          });
        });
      }}
      availableGrids={availableGrids}
      onImportGrid={async (gridId: string) => {
        const found = data.grids.find((g) => g.id === gridId);
        if (!found) return null;
        return gridDocumentToLiveCustomLayout(
          found.title,
          gridDocumentSchema.parse(found.grid),
        );
      }}
      onSaveAsGrid={(
        preset: LiveCameraPreset,
        customLayout?: LiveCustomLayout | null,
      ) => {
        const spec = resolveLiveCameraLayout(preset, customLayout);
        const gridDoc = liveLayoutToGridDocument(spec);
        update((draft) => {
          draft.grids.unshift({
            id: newId(),
            title: `${spec.name} 안전영역`,
            program: draft.programs[0]?.title ?? "공용",
            owner: person.name,
            date: "방금",
            status: "초안",
            detail: spec.description,
            variant: 0,
            grid: gridDoc,
          });
        });
      }}
      onExportCuesheet={(queue: LiveQueueItem[]) => {
        const firstGraphic = data.graphics.find((g) => g.publications.length);
        const firstPub = firstGraphic?.publications.at(-1);
        update((draft) => {
          const sectionId = newId();
          draft.cues.unshift({
            id: newId(),
            title: `라이브 퀵 스튜디오 (${queue.length}건)`,
            program: draft.programs[0]?.title ?? "라이브",
            programId: draft.programs[0]?.id ?? "",
            owner: person.name,
            date: "방금",
            status: "작성 중",
            detail: "라이브 퀵 스튜디오에서 승인한 자막 큐",
            variant: 0,
            theme: null,
            sections: [
              {
                id: sectionId,
                title: "승인된 라이브 자막",
                author: person.name,
                task: "",
                notes: queue.map((q) => q.headline).join("\n"),
              },
            ],
            entries:
              firstGraphic && firstPub
                ? queue.map((item) => ({
                    id: newId(),
                    sectionId,
                    slotId: "primary",
                    ref: {
                      graphicId: firstGraphic.id,
                      revision: firstPub.revision,
                    },
                    headline: item.headline,
                    image: "",
                  }))
                : [],
            workflow: {
              airDate: "오늘",
              content: "작성 중",
              design: "완료",
              requests: [],
            },
          });
        });
      }}
      onOpenPlayoutWorkspace={() => {
        void navigate({ to: "/playout/" });
      }}
      simpleMenuActive={simpleMenu}
      onToggleSimpleMenu={() => {
        if (simpleMenu) {
          setMenu({ favorites: [], hidden: [], order: [] });
          return;
        }
        const hidden = pages
          .map((p) => p.id)
          .filter((id) => !CREATOR_CORE_PAGE_IDS.has(id));
        setMenu({
          favorites: CREATOR_FAVORITE_IDS,
          hidden,
          order: CREATOR_FAVORITE_IDS,
        });
      }}
    />
  );
}
