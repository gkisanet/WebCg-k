import { useLocation, useNavigate } from "@tanstack/react-router";
import { allowed, pageById } from "../../model";
import { useMock } from "../../state";
import { createGraphicDocument } from "../graphic-editor/graphic-document";
import { createGrid, gridEditorPath } from "../grid/grid-model";
import {
  createHtmlStarterDocument,
  htmlEditorPath,
} from "../html-editor/html-graphic-document";
import { editorPath, newId, usePrograms } from "../program/program-data";
import { ResourceCreationDialogSurface } from "./ResourceCreationDialogSurface";

export function ResourceCreationDialog() {
  const location = useLocation();
  const params = new URLSearchParams(location.searchStr);
  const kind = params.get("create");
  const { person, workspace } = useMock();
  const { canDesign, data, update } = usePrograms();
  const navigate = useNavigate();
  const close = () => {
    params.delete("create");
    void navigate({
      to: location.pathname,
      search: Object.fromEntries(params),
      replace: true,
      resetScroll: false,
    });
  };
  if (kind !== "graphic" && kind !== "grid" && kind !== "html") return null;
  if (
    !canDesign ||
    !allowed(
      pageById(
        kind === "graphic" ? "graphics" : kind === "html" ? "html" : "grids",
      ),
      person,
    )
  )
    return null;
  const programId = params.get("program") ?? "";
  const themeId = params.get("theme") ?? "";
  const slotId = params.get("slot") ?? "";
  const draftKey = `${workspace.id}:${person.id}:${kind}:${programId}:${themeId}:${slotId}`;
  return (
    <ResourceCreationDialogSurface
      key={draftKey}
      kind={kind}
      draftKey={draftKey}
      programId={programId}
      themeId={themeId}
      slotId={slotId}
      close={close}
      programs={data.programs}
      themes={data.themes}
      onCreate={({ name, program, theme, slot, size, preset }) => {
        const graphic = kind === "graphic";
        const target = data.programs.find((p) => p.id === program);
        const id = newId();
        update((draft) => {
          const item = {
            id,
            title: name.trim(),
            program: target?.title ?? "미지정",
            status: "작성 중",
            owner: person.name,
            date: "방금",
            detail: graphic
              ? "새 그래픽 예시"
              : "1920 × 1080 그리드 가이드 예시",
            variant: 0,
          };
          if (graphic) {
            const slotSchema = target?.slots.find((s) => s.id === slot)?.fields;
            draft.graphics.unshift({
              ...item,
              programId: program,
              publications: [],
              ...(slotSchema?.length
                ? {
                    document: {
                      ...createGraphicDocument("empty", 0),
                      fields: slotSchema.map((f) => ({
                        id: f.key,
                        label: f.label,
                        type: f.type,
                        required: Boolean(f.required),
                      })),
                    },
                  }
                : {}),
            });
            const linked = draft.themes.find(
              (t) => t.id === theme && t.programId === program,
            );
            if (linked)
              linked.bindings[slot] = { graphicId: id, revision: null };
          } else if (kind === "html") {
            draft.htmlGraphics.unshift({
              ...item,
              programId: program,
              detail: "대화형 HTML 제작 목업",
              version: 1,
              document: createHtmlStarterDocument(),
            });
          } else {
            const [width, height] = size.split("x").map(Number);
            draft.grids.unshift({
              ...item,
              detail: `${width} × ${height} 그리드 가이드 예시`,
              grid: createGrid(preset, width, height),
            });
          }
        });
        return navigate({
          to: graphic
            ? editorPath(id)
            : kind === "html"
              ? htmlEditorPath(id)
              : gridEditorPath(id),
          search: graphic ? { theme, slot } : {},
          replace: true,
        });
      }}
    />
  );
}
