import { Link } from "@tanstack/react-router";
import { Pencil } from "lucide-react";
import { ResourceEditAction } from "../../components/DetailPanel";
import { gridEditorPath } from "../grid/grid-model";
import { htmlEditorPath } from "../html-editor/html-graphic-document";
import { editorPath, usePrograms } from "../program/program-data";

export function ResourceEditorAction({
  pageId,
  id,
  card = false,
}: {
  pageId: string;
  id: string;
  card?: boolean;
}) {
  const { canDesign } = usePrograms();
  const target =
    pageId === "graphics"
      ? {
          to: editorPath(id),
          label: canDesign ? "그래픽 에디터 열기" : "그래픽 연결 정보",
        }
      : pageId === "html"
        ? {
            to: htmlEditorPath(id),
            label: canDesign ? "HTML 에디터 열기" : "HTML 그래픽 살펴보기",
          }
        : pageId === "grids"
          ? {
              to: gridEditorPath(id),
              label: canDesign ? "그리드 에디터 열기" : "그리드 살펴보기",
            }
          : null;
  if (!target) return null;
  return (
    <ResourceEditAction card={card} label={target.label}>
      <Link to={target.to}>
        <Pencil size={15} />
      </Link>
    </ResourceEditAction>
  );
}
