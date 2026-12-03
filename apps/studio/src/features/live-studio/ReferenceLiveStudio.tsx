import { useNavigate } from "@tanstack/react-router";
import {
  buildLiveStudioOutputUrl,
  LIVE_CAMERA_PRESETS,
  type LiveCameraPreset,
  type LiveHtmlDocument,
  type LiveQueueItem,
} from "@webcg/contracts";
import { useState } from "react";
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
      onSaveAsGrid={(preset: LiveCameraPreset) => {
        const spec = LIVE_CAMERA_PRESETS[preset];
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
            grid: {
              width: 1920,
              height: 1080,
              safe: 5,
              showSafe: true,
              guide: 0,
              reference: null,
              root: {
                kind: "layout",
                cells: spec.zones.map((z) => ({
                  id: z.id,
                  name: z.label,
                  kind: "area",
                  x: z.x,
                  y: z.y,
                  width: z.width,
                  height: z.height,
                })),
              },
            },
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
