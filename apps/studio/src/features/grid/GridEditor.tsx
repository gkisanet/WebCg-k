import { Navigate, useNavigate, useParams } from "@tanstack/react-router";
import { allowed, type Item, pageById } from "../../model";
import { Missing } from "../../shell/Pages";
import { useMock } from "../../state";
import { usePrograms } from "../program/program-data";
import { GridEditorSurface } from "./GridEditorSurface";
import type { GridDocument } from "./grid-model";

export { GridEditorSurface } from "./GridEditorSurface";

export function GridEditor() {
  const { gridId } = useParams({ strict: false });
  const { workspace, person } = useMock();
  const { data, canDesign } = usePrograms();
  if (!allowed(pageById("grids"), person)) return <Missing denied />;
  if (gridId === "new")
    return canDesign ? (
      <Navigate to="/grids/" search={{ create: "grid" }} replace />
    ) : (
      <Missing denied />
    );
  const grid = data.grids.find((item) => item.id === gridId);
  if (!grid) return <Missing />;
  const key = `${workspace.id}:${person.id}:${grid.id}`;
  return <ReferenceGridEditorBody key={key} item={grid} draftKey={key} />;
}

function ReferenceGridEditorBody(props: {
  item: Item & { grid: GridDocument };
  draftKey: string;
}) {
  const { update, canDesign } = usePrograms();
  const { person } = useMock();
  const navigate = useNavigate();
  return (
    <GridEditorSurface
      {...props}
      canDesign={canDesign}
      onSaveAs={
        canDesign
          ? async (next) => {
              const id = crypto.randomUUID();
              update((data) => {
                data.grids.unshift({
                  ...structuredClone(props.item),
                  id,
                  title: next.title,
                  grid: structuredClone(next.grid),
                  status: "내 초안",
                  owner: person.name,
                  date: "방금",
                });
              });
              await navigate({ to: `/grids/${id}/edit/`, ignoreBlocker: true });
            }
          : undefined
      }
      onSave={(next) => {
        update((data) => {
          const target = data.grids.find((g) => g.id === props.item.id);
          if (!target) throw new Error("그리드를 찾을 수 없습니다.");
          target.title = next.title;
          target.grid = structuredClone(next.grid);
          target.date = "방금";
        });
      }}
    />
  );
}
