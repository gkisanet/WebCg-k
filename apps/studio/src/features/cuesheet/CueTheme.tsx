import { useState } from "react";
import { GraphicPreview } from "../../components/ui";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import { UsagePreview } from "../library/UsagePreview";
import {
  applyTheme,
  type Cue,
  refLabel,
  themeIssues,
  themeLabel,
  usePrograms,
} from "../program/program-data";

export function CueTheme({ cue }: { cue: Cue }) {
  useLocale();
  const { data, update, canContent } = usePrograms();
  const [open, setOpen] = useState(false);
  const [selection, setSelection] = useState("");
  const [policy, setPolicy] = useState<"keep" | "reset" | undefined>();
  const adjusted = cue.entries.some(
    (e) => e.slotId && Object.keys(e.adjustments ?? {}).length,
  );
  const [notice, setNotice] = useState("");
  const options = data.themes
    .filter((t) => t.programId === cue.programId)
    .flatMap((theme) =>
      theme.publications.map((publication) => ({
        theme,
        publication,
        key: `${theme.id}:${publication.revision}`,
      })),
    );
  const target = options.find((o) => o.key === selection);
  const issues = target
    ? themeIssues(data, target.theme, target.publication.bindings, cue, policy)
    : [];
  const first = target?.publication.bindings[cue.entries[0]?.slotId ?? ""];
  const graphic = data.graphics.find((g) => g.id === first?.graphicId);
  const variant =
    graphic?.publications.find((p) => p.revision === first?.revision)
      ?.variant ?? 0;
  const same =
    cue.theme?.themeId === target?.theme.id &&
    cue.theme?.revision === target?.publication.revision;
  return (
    <div className="cue-theme-control">
      <span data-testid="cue-theme">{themeLabel(data, cue.theme)}</span>
      {canContent && !cue.archivedAt && (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setSelection(
                  cue.theme
                    ? `${cue.theme.themeId}:${cue.theme.revision}`
                    : (options[0]?.key ?? ""),
                );
                setNotice("");
                setPolicy(undefined);
              }}
            >
              {tr("테마 변경")}
            </Button>
          </DialogTrigger>
          <DialogContent className="theme-change-dialog">
            <DialogHeader>
              <DialogTitle>{tr("큐시트 디자인 테마 변경")}</DialogTitle>
              <DialogDescription>
                {tr(
                  "{{value0}}의 그래픽에만 적용합니다. 프로그램 기본 테마와 다른 큐시트는 유지됩니다.",
                  { value0: cue.title },
                )}
              </DialogDescription>
            </DialogHeader>
            <div className="theme-change-body">
              <label htmlFor="cue-theme-choice">
                {tr("적용할 디자인 테마")}
              </label>
              <select
                id="cue-theme-choice"
                value={selection}
                onChange={(e) => setSelection(e.target.value)}
              >
                {!options.length && (
                  <option value="">{tr("게시된 테마 없음")}</option>
                )}
                {options.map((o) => (
                  <option value={o.key} key={o.key}>
                    {o.theme.name} · v{o.publication.revision}
                  </option>
                ))}
              </select>
              <div className="theme-change-preview">
                {cue.entries[0] && first ? (
                  <UsagePreview
                    title={cue.program}
                    entry={{
                      ...cue.entries[0],
                      ref: first,
                      adjustments:
                        policy === "keep" ? cue.entries[0].adjustments : {},
                    }}
                  />
                ) : (
                  <GraphicPreview title={cue.program} variant={variant} />
                )}
                <div>
                  <strong>{tr("문구·이미지·순서 유지")}</strong>
                  <p>
                    {tr(
                      "{{value0}}개 연결 그래픽의 디자인을 함께 바꿉니다. 직접 담은 그래픽은 유지합니다.",
                      { value0: cue.entries.filter((e) => e.slotId).length },
                    )}
                  </p>
                  <p>{tr("송출 프로젝트의 화면은 바뀌지 않습니다.")}</p>
                </div>
              </div>
              {adjusted && (
                <label>
                  {tr("이번만 수정한 디자인")}
                  <select
                    aria-label={tr("기존 디자인 보정 처리")}
                    value={policy ?? ""}
                    onChange={(e) =>
                      setPolicy(
                        (e.target.value as "keep" | "reset") || undefined,
                      )
                    }
                  >
                    <option value="">{tr("적용 방법 선택")}</option>
                    <option value="reset">
                      {tr("새 테마 기준으로 초기화 · 문구/사진 유지")}
                    </option>
                    <option value="keep">
                      {tr("호환되는 기존 보정 유지")}
                    </option>
                  </select>
                </label>
              )}
              <div className="cue-theme-comparison">
                {cue.entries.map((entry, index) => (
                  <div
                    key={entry.id}
                    data-testid="cue-entry"
                    data-entry-id={entry.id}
                  >
                    <strong>
                      {index + 1}. {entry.headline}
                    </strong>
                    <span>
                      {tr("이미지 · {{value0}}", { value0: entry.image })}
                    </span>
                    <div>
                      <span>{refLabel(data, entry.ref)}</span>
                      <span>
                        →{" "}
                        {entry.slotId
                          ? refLabel(
                              data,
                              target?.publication.bindings[entry.slotId],
                            )
                          : tr("현재 게시본 유지")}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
              {!!issues.length && (
                <div className="theme-warning" role="alert">
                  {issues.map((issue) => (
                    <p key={issue}>{tr(issue)}</p>
                  ))}
                </div>
              )}
            </div>
            <div className="theme-change-footer">
              <Button variant="outline" onClick={() => setOpen(false)}>
                {tr("취소")}
              </Button>
              <Button
                disabled={!target || !!issues.length || same}
                onClick={() => {
                  if (!target || issues.length) return;
                  update((draft) => {
                    applyTheme(
                      draft,
                      cue.id,
                      {
                        themeId: target.theme.id,
                        revision: target.publication.revision,
                      },
                      policy,
                    );
                  });
                  setNotice("큐시트 전체 디자인을 목업에 반영했습니다.");
                  setOpen(false);
                }}
              >
                {tr("이 큐시트에 적용")}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
      {notice && <p role="status">{tr(notice)}</p>}
    </div>
  );
}
