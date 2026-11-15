import { Link } from "@tanstack/react-router";
import { tr, useLocale } from "../../i18n";
import {
  type Graphic,
  programPath,
  usePrograms,
} from "../program/program-data";
import { GraphicMappingSurface } from "./GraphicMappingSurface";

export function GraphicMapping({
  graphic,
  preferredTheme = "",
  preferredSlot = "",
}: {
  graphic: Graphic;
  preferredTheme?: string;
  preferredSlot?: string;
}) {
  useLocale();
  const { data, update, canDesign } = usePrograms();
  const inUse = data.themes.some((t) =>
    [t.bindings, ...t.publications.map((p) => p.bindings)].some((bindings) =>
      Object.values(bindings).some((ref) => ref.graphicId === graphic.id),
    ),
  );
  return (
    <GraphicMappingSurface
      graphic={graphic}
      programs={data.programs}
      themes={data.themes}
      canDesign={canDesign}
      inUse={inUse}
      preferredTheme={preferredTheme}
      preferredSlot={preferredSlot}
      renderProgramLink={(programId, themeId) => (
        <Link
          className="quiet-link"
          to={programPath(programId)}
          search={{ tab: "design", theme: themeId }}
        >
          {tr("프로그램의 테마 관리 →")}
        </Link>
      )}
      onProgramChange={(id) => {
        update((draft) => {
          const target = draft.graphics.find((g) => g.id === graphic.id);
          if (!target) return;
          target.programId = id;
          target.program =
            draft.programs.find((p) => p.id === id)?.title ?? "미지정";
        });
      }}
      onLink={(themeId, slotId, revision) => {
        update((draft) => {
          const target = draft.themes.find((t) => t.id === themeId);
          if (target)
            target.bindings[slotId] = { graphicId: graphic.id, revision };
        });
      }}
      onUnlink={(themeId, slotId) => {
        update((draft) => {
          delete draft.themes.find((t) => t.id === themeId)?.bindings[slotId];
        });
      }}
    />
  );
}
