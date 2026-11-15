import { Link } from "@tanstack/react-router";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { allowed, pageById } from "../../model";
import { WorkHeader } from "../../shell/WorkHeader";
import { useMock } from "../../state";
import { cuePath, usePrograms } from "../program/program-data";
import { HtmlPlayback } from "./HtmlPlayback";
import type { HtmlGraphic } from "./html-graphic-document";
import { htmlEditorPath } from "./html-graphic-document";

export function HtmlPublicationView({
  graphic,
  revision,
  cueId,
  selection,
}: {
  graphic: HtmlGraphic;
  revision: number;
  cueId: string;
  selection: string;
}) {
  useLocale();
  const { data, canDesign } = usePrograms();
  const { person } = useMock();
  const cue = data.cues.find((c) => c.id === cueId);
  const publication = graphic.publications?.find(
    (p) => p.revision === revision,
  );
  return (
    <section className="page html-publication-page">
      <WorkHeader
        title={`${graphic.title} · r${revision}`}
        parents={[
          ...(allowed(pageById("html"), person)
            ? [
                {
                  get label() {
                    return tr("HTML 그래픽");
                  },
                  get ariaLabel() {
                    return tr("HTML 그래픽으로 돌아가기");
                  },
                  to: "/html-graphics/",
                  search: { item: graphic.id },
                },
              ]
            : []),
          ...(cue
            ? [
                {
                  label: cue.title,
                  get ariaLabel() {
                    return tr("큐시트로 돌아가기");
                  },
                  to: selection ? cuePath(cue.id) : "/cuesheets/",
                  search: selection ? { selection } : { item: cue.id },
                },
              ]
            : []),
        ]}
      >
        {canDesign && (
          <Button asChild variant="outline">
            <Link
              to={htmlEditorPath(graphic.id)}
              search={{ cue: cueId, fromCueWork: selection }}
            >
              {tr("작업본 편집")}
            </Link>
          </Button>
        )}
      </WorkHeader>
      {publication ? (
        <>
          <p>
            {tr("고정 게시본 · 기본 입력 · {{value0}}단계", {
              value0: publication.document.steps.length,
            })}
          </p>
          <HtmlPlayback
            key={`${graphic.id}:${revision}`}
            doc={publication.document}
            values={publication.document.values}
            step={publication.document.steps[0]?.id ?? ""}
          />
        </>
      ) : (
        <p role="alert">{tr("이 HTML 게시본을 찾을 수 없습니다.")}</p>
      )}
    </section>
  );
}
