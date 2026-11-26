import { useNavigate } from "@tanstack/react-router";
import type { WorkDestination } from "../../shell/WorkHeader";
import { useMock } from "../../state";
import { type Graphic, usePrograms } from "../program/program-data";
import { GraphicImageDialog } from "./GraphicDialogs";
import { GraphicMapping } from "./GraphicMapping";
import { GraphicWorkbenchSurface } from "./GraphicWorkbenchSurface";
import { graphicImages } from "./graphic-document";
import { referenceSvgAi } from "./graphic-svg";

/** Reference adapter only. The shared surface never imports the example providers. */
export function GraphicWorkbench({
  parents,
  graphic,
  initialPreview,
  themeId,
  slotId,
}: {
  parents: WorkDestination[];
  graphic: Graphic;
  initialPreview: string;
  themeId: string;
  slotId: string;
}) {
  const { data, update, canDesign } = usePrograms();
  const { person, workspace } = useMock();
  const navigate = useNavigate();
  const program = data.programs.find((p) => p.id === graphic.programId);
  const resolvedSlotId =
    slotId ||
    Object.entries(
      data.themes.find(
        (t) =>
          t.programId === graphic.programId &&
          Object.values(t.bindings).some((b) => b.graphicId === graphic.id),
      )?.bindings ?? {},
    ).find(([, b]) => b.graphicId === graphic.id)?.[0] ||
    "";
  const slot = program?.slots.find((s) => s.id === resolvedSlotId);
  return (
    <GraphicWorkbenchSurface
      parents={parents}
      graphic={graphic}
      initialPreview={initialPreview}
      initialMapping={!!themeId}
      slotContext={
        slot
          ? {
              slotId: slot.id,
              slotName: slot.name,
              fields: slot.fields ?? [],
            }
          : undefined
      }
      identity={`${workspace.id}:${person.id}`}
      canDesign={canDesign}
      grids={data.grids}
      imageAssets={graphicImages}
      ImageDialog={GraphicImageDialog}
      mapping={
        <GraphicMapping
          graphic={graphic}
          preferredTheme={themeId}
          preferredSlot={slotId}
        />
      }
      motionEnabled={true}
      svgAi={referenceSvgAi}
      labels={{
        save: "목업 저장",
        saved: "목업에 저장했습니다. 목록 미리보기에 반영됩니다.",
        published: "새 목업 게시본을 만들었습니다. 기존 적용본은 유지됩니다.",
        footer: "목업 세션 저장 · 기본 제작 조작 검토",
        conflict:
          "다른 예시 사용자가 원본을 저장했습니다. 내 편집은 유지됩니다.",
      }}
      onSave={(next) =>
        update((state) => {
          const item = state.graphics.find((entry) => entry.id === graphic.id);
          if (!item) throw new Error("원본을 찾을 수 없습니다.");
          item.document = structuredClone(next.document);
          item.title = next.title;
          item.date = "방금";
        })
      }
      onSaveAs={
        canDesign
          ? async (next) => {
              const id = crypto.randomUUID();
              update((state) => {
                state.graphics.unshift({
                  ...structuredClone(graphic),
                  id,
                  title: next.title,
                  document: structuredClone(next.document),
                  publications: [],
                  status: "내 초안",
                  date: "방금",
                  owner: person.name,
                });
              });
              await navigate({
                to: `/graphics/${id}/edit/`,
                ignoreBlocker: true,
              });
            }
          : undefined
      }
      onPublish={(next) =>
        update((state) => {
          const item = state.graphics.find((entry) => entry.id === graphic.id);
          if (!item) throw new Error("원본을 찾을 수 없습니다.");
          const revision = (item.publications.at(-1)?.revision ?? 0) + 1;
          item.publications.push({
            revision,
            variant: item.variant,
            fields: (next.document.fields ?? []).map((field) => field.id),
            document: structuredClone(next.document),
          });
          item.status = "팀 게시";
          for (const theme of state.themes)
            for (const ref of Object.values(theme.bindings))
              if (ref.graphicId === item.id && ref.revision === null)
                ref.revision = revision;
        })
      }
    />
  );
}
