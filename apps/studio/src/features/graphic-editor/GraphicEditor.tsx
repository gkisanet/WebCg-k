import { Navigate, useLocation, useParams } from "@tanstack/react-router";
import { tr } from "../../i18n";
import { allowed, pageById } from "../../model";
import { Missing } from "../../shell/Pages";
import { useMock } from "../../state";
import { cuePath, usePrograms } from "../program/program-data";
import { GraphicWorkbench } from "./GraphicWorkbench";

export function GraphicEditor() {
  const { graphicId } = useParams({ strict: false });
  const { workspace, person } = useMock();
  const { data, canDesign } = usePrograms();
  const search = useLocation({ select: (l) => l.searchStr });
  const params = new URLSearchParams(search);
  if (
    !allowed(pageById("graphics"), person) ||
    (graphicId === "new" && !canDesign)
  )
    return <Missing denied />;
  const graphic = data.graphics.find((g) => g.id === graphicId);
  if (graphicId === "new")
    return (
      <Navigate
        to="/graphics/"
        search={{ ...Object.fromEntries(params), create: "graphic" }}
        replace
      />
    );
  if (!graphic) return <Missing />;
  const cue = allowed(pageById("cuesheets"), person)
    ? data.cues.find(
        (c) =>
          c.id === params.get("cue") &&
          c.entries.some((e) => e.ref.graphicId === graphic.id),
      )
    : undefined;
  const selectedPublication = cue
    ? graphic.publications.find(
        (p) => `r${p.revision}` === params.get("revision"),
      )
    : undefined;
  const revision = selectedPublication
    ? String(selectedPublication.revision)
    : "draft";
  return (
    <div
      className="page graphic-editor-page"
      key={`${workspace.id}:${graphicId}`}
    >
      <GraphicWorkbench
        key={`${workspace.id}:${person.id}:${graphic.id}:${revision}`}
        parents={[
          ...(cue
            ? [
                {
                  get label() {
                    return tr("큐시트");
                  },
                  get ariaLabel() {
                    return tr("큐시트로 돌아가기");
                  },
                  to: params.get("fromCueWork")
                    ? cuePath(cue.id)
                    : "/cuesheets/",
                  search: params.get("fromCueWork")
                    ? { selection: params.get("fromCueWork") ?? "" }
                    : { item: cue.id },
                },
              ]
            : []),
          {
            get label() {
              return tr("그래픽 원본");
            },
            get ariaLabel() {
              return tr("그래픽 원본으로 돌아가기");
            },
            to: "/graphics/",
            search: { item: graphic.id },
          },
        ]}
        graphic={graphic}
        initialPreview={revision}
        themeId={params.get("theme") ?? ""}
        slotId={params.get("slot") ?? ""}
      />
    </div>
  );
}
