import { useMock } from "../../state";
import { usePrograms } from "../program/program-data";
import { HtmlPublishDialogSurface } from "./HtmlPublishDialogSurface";
import type { HtmlGraphic } from "./html-graphic-document";
import {
  appendHtmlPublication,
  prepareHtmlPublication,
} from "./html-publication";

export { HtmlPublishDialogSurface } from "./HtmlPublishDialogSurface";

export function HtmlPublishDialog({
  graphic,
  blocked,
}: {
  graphic: HtmlGraphic;
  blocked: boolean;
}) {
  const { data, update, canDesign } = usePrograms();
  const { workspace } = useMock();
  return (
    <HtmlPublishDialogSurface
      graphic={graphic}
      blocked={blocked}
      workspaceId={workspace.id}
      canPublish={canDesign}
      programs={data.programs}
      onPublish={(program) => {
        const publication = prepareHtmlPublication(graphic);
        update((draft) => {
          const target = draft.htmlGraphics.find((g) => g.id === graphic.id);
          if (!target || !appendHtmlPublication(target, publication))
            throw new Error("저장본이 변경되었습니다.");
          target.programId = program;
          target.program =
            draft.programs.find((p) => p.id === program)?.title ?? "공용";
        });
      }}
    />
  );
}
