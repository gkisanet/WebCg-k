import {
  Navigate,
  useLocation,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { allowed, pageById } from "../../model";
import { Missing } from "../../shell/Pages";
import { useMock } from "../../state";
import { usePrograms } from "../program/program-data";
import { HtmlPublicationView } from "./HtmlPublicationView";
import { HtmlPublishDialog } from "./HtmlPublishDialog";
import { HtmlWorkbenchSurface } from "./HtmlWorkbenchSurface";
import { type HtmlGraphic, htmlSessionKey } from "./html-graphic-document";

export { HtmlWorkbenchSurface } from "./HtmlWorkbenchSurface";

export function HtmlGraphicEditor() {
  const { htmlId } = useParams({ strict: false });
  const search = new URLSearchParams(
    useLocation({ select: (l) => l.searchStr }),
  );
  const { workspace, person } = useMock();
  const { data, canDesign } = usePrograms();
  const referencedByCue =
    allowed(pageById("cuesheets"), person) &&
    data.cues.some(
      (cue) =>
        cue.id === search.get("cue") &&
        cue.entries.some(
          (entry) =>
            entry.ref.kind === "html" &&
            entry.ref.graphicId === htmlId &&
            `r${entry.ref.revision}` === search.get("revision"),
        ),
    );
  if (!allowed(pageById("html"), person) && !referencedByCue)
    return <Missing denied />;
  if (htmlId === "new")
    return canDesign ? (
      <Navigate to="/html-graphics/" search={{ create: "html" }} replace />
    ) : (
      <Missing denied />
    );
  const graphic = data.htmlGraphics.find((g) => g.id === htmlId);
  if (!graphic) return <Missing />;
  if (search.has("revision"))
    return (
      <HtmlPublicationView
        graphic={graphic}
        revision={Number(search.get("revision")?.replace(/^r/, ""))}
        cueId={search.get("cue") ?? ""}
        selection={search.get("fromCueWork") ?? ""}
      />
    );
  const storageKey = htmlSessionKey(workspace.id, person.id, graphic.id);
  return (
    <HtmlWorkbench key={storageKey} graphic={graphic} storageKey={storageKey} />
  );
}

function HtmlWorkbench(props: { graphic: HtmlGraphic; storageKey: string }) {
  const { workspace, theme, person } = useMock();
  const navigate = useNavigate();
  const { data, update, canDesign, htmlStorageUnavailable } = usePrograms();
  return (
    <HtmlWorkbenchSurface
      {...props}
      workspaceId={workspace.id}
      theme={theme}
      data={data}
      canDesign={canDesign}
      htmlStorageUnavailable={htmlStorageUnavailable}
      onSaveAs={
        canDesign
          ? async (document, title) => {
              const id = crypto.randomUUID();
              update((draft) => {
                draft.htmlGraphics.unshift({
                  ...structuredClone(props.graphic),
                  id,
                  title,
                  document: structuredClone(document),
                  version: 1,
                  publications: [],
                  status: "내 초안",
                  owner: person.name,
                  date: "방금",
                });
              });
              await navigate({
                to: `/html-graphics/${id}/edit/`,
                ignoreBlocker: true,
              });
            }
          : undefined
      }
      onSave={(doc, version) => {
        update((draft) => {
          const target = draft.htmlGraphics.find(
            (g) => g.id === props.graphic.id,
          );
          if (!target || target.version !== version)
            throw new Error("저장본이 변경되었습니다.");
          target.document = structuredClone(doc);
          target.version++;
          target.date = "방금";
        });
        return version + 1;
      }}
      publicationActions={(blocked) => (
        <HtmlPublishDialog graphic={props.graphic} blocked={blocked} />
      )}
    />
  );
}
