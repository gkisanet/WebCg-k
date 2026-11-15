import {
  type GraphicPublication,
  isCuesheetGraphic,
  isCuesheetHtml,
  isCuesheetOutput,
  type SectionHandoff,
} from "@webcg/contracts";
import { useEffect, useState } from "react";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import { formatLocale, tr, useLocale } from "../../i18n";
import { type GraphicApi, messageFor } from "../../services/api";
import { CuePhoto } from "../cuesheet/CuesheetImageField";
import { HtmlSubmittedUsage } from "../html-editor/HtmlCuesheet";
export function HandoffSubmission({
  api,
  submission,
}: {
  api: GraphicApi;
  submission: NonNullable<SectionHandoff["submission"]>;
}) {
  useLocale();
  const graphics = submission.items.filter(isCuesheetOutput);
  const [id, select] = useState(graphics[0]?.id ?? "");
  const usage = graphics.find((item) => item.id === id);
  const [publications, setPublications] = useState(
    new Map<string, GraphicPublication>(),
  );
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  const ref =
    usage && isCuesheetGraphic(usage)
      ? usage.instance.definitionRef
      : undefined;
  useEffect(() => {
    void attempt;
    if (!ref) return;
    const abort = new AbortController();
    setError("");
    void api
      .request<GraphicPublication>(
        `/publications/${ref.id}/revisions/${ref.revision}`,
        { signal: abort.signal },
      )
      .then((pub) => {
        if (!abort.signal.aborted)
          setPublications(new Map([[`${ref.id}@${ref.revision}`, pub]]));
      })
      .catch((e) => {
        if (!abort.signal.aborted) setError(messageFor(e));
      });
    return () => abort.abort();
  }, [api, ref, attempt]);
  return (
    <section aria-label={tr("제출 당시 자료")} className="handoff-submission">
      <h3>
        {tr("제출 당시 자료 · r{{value0}}", { value0: submission.revision })}
      </h3>
      <p>
        {submission.actor.label} ·{" "}
        {new Date(submission.actor.at).toLocaleString(formatLocale())}
      </p>
      <p>
        {submission.valid
          ? tr("제출본 유지")
          : tr("내용 변경 또는 수정 요청으로 재제출 필요")}
      </p>
      <details>
        <summary>{tr("제출 당시 의뢰·첨부")}</summary>
        <p className="handoff-body">{submission.body}</p>
        {submission.attachments.map((a) => (
          <CuePhoto
            key={a.id}
            api={api}
            source={{ type: "asset", asset: a }}
            label={a.name}
          />
        ))}
      </details>
      <label htmlFor="handoff-submitted-graphic">{tr("제출 그래픽")}</label>
      <select
        id="handoff-submitted-graphic"
        value={id}
        onChange={(e) => select(e.target.value)}
      >
        {graphics.map((g) => (
          <option key={g.id} value={g.id}>
            {g.title}
          </option>
        ))}
      </select>
      {usage && isCuesheetHtml(usage) ? (
        <HtmlSubmittedUsage key={usage.id} api={api} item={usage} />
      ) : error ? (
        <>
          <p role="alert">{tr(error)}</p>
          <Button variant="outline" onClick={() => retry((v) => v + 1)}>
            {tr("제출 미리보기 다시 확인")}
          </Button>
        </>
      ) : (
        usage &&
        isCuesheetGraphic(usage) && (
          <UsagePreview
            api={api}
            blocks={[{ id: usage.id, usage }]}
            publications={publications}
            label={tr("제출 그래픽 미리보기")}
          />
        )
      )}
      {usage && isCuesheetGraphic(usage) && (
        <details>
          <summary>{tr("제출 당시 입력 확인")}</summary>
          <dl>
            {Object.entries(usage.data.values).map(([key, value]) => (
              <div key={key}>
                <dt>
                  {publications
                    .get(
                      `${usage.instance.definitionRef.id}@${usage.instance.definitionRef.revision}`,
                    )
                    ?.definition.base.fields.find((f) => f.id === key)?.label ??
                    tr("방송 입력")}
                </dt>
                <dd>
                  {typeof value === "object"
                    ? tr("사진 · 위 미리보기에서 확인")
                    : String(value ?? "")}
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </section>
  );
}
