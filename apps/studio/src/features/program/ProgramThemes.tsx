import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import type { ProgramSlotField } from "@webcg/contracts";
import { ArrowUpRight, Check, History, Image, Plus } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { GraphicPreview, Status } from "../../components/ui";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import {
  editorPath,
  newId,
  type Program,
  programPath,
  refLabel,
  themeIssues,
  themeLabel,
  usePrograms,
} from "./program-data";
import { SlotFieldsDialog } from "./SlotFieldsDialog";

export function ProgramThemes({ program }: { program: Program }) {
  useLocale();
  const { data, update, canDesign } = usePrograms();
  const themes = data.themes.filter((t) => t.programId === program.id);
  const search = useLocation({ select: (l) => l.searchStr });
  const navigate = useNavigate();
  const selected = new URLSearchParams(search).get("theme");
  const setSelected = (id: string) =>
    void navigate({
      to: programPath(program.id),
      search: {
        ...Object.fromEntries(new URLSearchParams(search)),
        tab: "design",
        theme: id,
      },
      resetScroll: false,
    });
  const theme = themes.find((t) => t.id === selected) ?? themes[0];
  const [name, setName] = useState("");
  const [slotName, setSlotName] = useState("");
  const [notice, setNotice] = useState("");
  const ownGraphics = data.graphics.filter((g) => g.programId === program.id);
  const issues = theme ? themeIssues(data, theme) : [];
  const latest = theme?.publications.at(-1);
  const changed =
    theme &&
    JSON.stringify(theme.bindings) !== JSON.stringify(latest?.bindings);
  const isDefault =
    theme?.id === program.defaultTheme?.themeId &&
    latest?.revision === program.defaultTheme?.revision;
  const setDefault = (revision: number) => {
    if (!theme) return;
    update((draft) => {
      const target = draft.programs.find((p) => p.id === program.id);
      if (target) target.defaultTheme = { themeId: theme.id, revision };
    });
    setNotice(
      "그래픽 원본 목록의 기본 테마를 변경했습니다. 큐시트는 각 상세 화면에서 테마를 적용하세요.",
    );
  };
  return (
    <section className="panel theme-composer" aria-label={tr("테마 구성")}>
      <div className="theme-toolbar">
        <div className="theme-picker">
          <label htmlFor="program-theme">{tr("테마")}</label>
          <select
            id="program-theme"
            value={theme?.id ?? ""}
            disabled={!themes.length}
            onChange={(event) => {
              setSelected(event.target.value);
              setNotice("");
            }}
          >
            {!themes.length && (
              <option value="">{tr("등록된 테마 없음")}</option>
            )}
            {themes.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          {canDesign && (
            <NameDialog
              title={tr("새 디자인 테마")}
              trigger={tr("새 테마")}
              label={tr("새 테마 이름")}
              value={name}
              onChange={setName}
              duplicate={themes.some((t) => t.name === name.trim())}
              submitLabel={tr("테마 추가")}
              description={tr(
                "프로그램에 사용할 디자인 세트의 이름을 정합니다.",
              )}
              placeholder={tr("예: 가을 개편")}
              onSubmit={() => {
                const id = newId();
                update((draft) => {
                  draft.themes.push({
                    id,
                    programId: program.id,
                    name: name.trim(),
                    bindings: {},
                    publications: [],
                  });
                });
                setSelected(id);
                setName("");
                setNotice("");
              }}
            />
          )}
        </div>
        {theme && (
          <div className="theme-toolbar-actions">
            <Status>
              {!latest
                ? tr("초안")
                : changed
                  ? tr("변경 사항 있음")
                  : tr("게시 v{{value0}}", { value0: latest.revision })}
            </Status>
            <Dialog>
              <DialogTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={tr("게시 이력")}
                  title={tr("게시 이력")}
                >
                  <History size={17} />
                </Button>
              </DialogTrigger>
              <DialogContent className="theme-history-dialog">
                <DialogHeader>
                  <DialogTitle>
                    {tr("{{value0}} 게시 이력", { value0: theme.name })}
                  </DialogTitle>
                  <DialogDescription>
                    {tr(
                      "사용할 게시본을 확인하거나 그래픽 원본 표시의 기본값으로 지정합니다.",
                    )}
                  </DialogDescription>
                </DialogHeader>
                <div className="theme-history">
                  {!theme.publications.length && (
                    <p>{tr("그래픽 연결을 마친 뒤 테마를 게시해 주세요.")}</p>
                  )}
                  {[...theme.publications].reverse().map((publication) => {
                    const current =
                      program.defaultTheme?.themeId === theme.id &&
                      program.defaultTheme.revision === publication.revision;
                    return (
                      <div key={publication.revision}>
                        <div>
                          <strong>
                            {theme.name} · v{publication.revision}
                          </strong>
                          <p>
                            {Object.values(publication.bindings)
                              .map((ref) => refLabel(data, ref))
                              .join(" / ")}
                          </p>
                        </div>
                        {current ? (
                          <span className="theme-default-tag">
                            <Check size={14} />
                            {tr("그래픽 원본 기본")}
                          </span>
                        ) : (
                          canDesign && (
                            <Button
                              size="sm"
                              variant="outline"
                              aria-label={tr("기본 테마로 지정 v{{value0}}", {
                                value0: publication.revision,
                              })}
                              onClick={() => setDefault(publication.revision)}
                            >
                              {tr("v{{value0}}을 기본으로", {
                                value0: publication.revision,
                              })}
                            </Button>
                          )
                        )}
                      </div>
                    );
                  })}
                </div>
              </DialogContent>
            </Dialog>
            {canDesign && (
              <Button
                disabled={!!issues.length || !changed}
                title={
                  issues.length
                    ? tr("그래픽 연결을 완료한 뒤 게시할 수 있습니다.")
                    : tr("현재 그래픽 연결로 새 테마 게시본을 만듭니다.")
                }
                onClick={() => {
                  update((draft) => {
                    const target = draft.themes.find((t) => t.id === theme.id);
                    if (target && !themeIssues(draft, target).length)
                      target.publications.push({
                        revision:
                          (target.publications.at(-1)?.revision ?? 0) + 1,
                        bindings: structuredClone(target.bindings),
                      });
                  });
                  setNotice(
                    "테마를 목업에 게시했습니다. 기본 테마와 기존 큐시트는 유지됩니다.",
                  );
                }}
              >
                {tr("테마 게시")}
              </Button>
            )}
          </div>
        )}
      </div>
      <div className="theme-default-line">
        <p>
          {tr("그래픽 원본 기본")}{" "}
          <strong data-testid="default-theme">
            {themeLabel(data, program.defaultTheme)}
          </strong>
        </p>
        {latest && !isDefault && canDesign && (
          <Button
            variant="ghost"
            size="sm"
            aria-label={tr("기본 테마로 지정 v{{value0}}", {
              value0: latest.revision,
            })}
            title={tr(
              "{{value0}} v{{value1}}을 그래픽 원본 목록의 기본 테마로 지정",
              { value0: theme?.name, value1: latest.revision },
            )}
            onClick={() => setDefault(latest.revision)}
          >
            {tr("그래픽 원본 기본으로 · v{{value0}}", {
              value0: latest.revision,
            })}
          </Button>
        )}
      </div>
      {theme ? (
        <>
          <div className="theme-graphics-heading">
            <h2>
              {tr("그래픽 구성 ")}
              <span className="count">{program.slots.length}</span>
            </h2>
            <div className="theme-graphic-actions">
              {canDesign && (
                <Button asChild variant="outline" size="sm">
                  <Link
                    to={programPath(program.id)}
                    resetScroll={false}
                    search={{
                      tab: "design",
                      program: program.id,
                      theme: theme.id,
                      create: "graphic",
                    }}
                  >
                    <Plus size={14} />
                    {tr("새 그래픽")}
                  </Link>
                </Button>
              )}
              <Button asChild variant="ghost" size="icon-sm">
                <Link
                  to="/graphics/"
                  search={{ program: program.id }}
                  aria-label={tr("그래픽 원본 목록")}
                  title={tr("이 프로그램의 그래픽 원본 목록")}
                >
                  <ArrowUpRight size={17} />
                </Link>
              </Button>
            </div>
          </div>
          <div className="theme-bindings">
            <div className="theme-binding-labels" aria-hidden="true">
              <span>{tr("용도")}</span>
              <span>{tr("그래픽")}</span>
              <span>{tr("게시본")}</span>
              <span />
            </div>
            {program.slots.map((slot) => {
              const ref = theme.bindings[slot.id];
              const graphic = ownGraphics.find((g) => g.id === ref?.graphicId);
              const publication = graphic?.publications.find(
                (p) => p.revision === ref?.revision,
              );
              return (
                <div className="theme-binding" key={slot.id}>
                  <div>
                    <strong>{slot.name}</strong>
                    {canDesign && (
                      <SlotFieldsDialog
                        slotName={slot.name}
                        fields={slot.fields ?? []}
                        importSourceLabel={graphic?.title}
                        onImportFromGraphic={
                          graphic?.document
                            ? () =>
                                (graphic.document?.fields ?? []).map((f) => ({
                                  key: f.id,
                                  label: f.label,
                                  type: f.type,
                                  ...(f.required ? { required: true } : {}),
                                }))
                            : undefined
                        }
                        onSave={(fields: ProgramSlotField[]) => {
                          update((draft) => {
                            const target = draft.programs
                              .find((p) => p.id === program.id)
                              ?.slots.find((s) => s.id === slot.id);
                            if (target) {
                              if (fields.length) target.fields = fields;
                              else delete target.fields;
                            }
                          });
                          setNotice("용도 입력 규격을 저장했습니다.");
                        }}
                      />
                    )}
                  </div>
                  <div className="theme-graphic-choice">
                    {graphic ? (
                      <Dialog>
                        <DialogTrigger asChild>
                          <button
                            type="button"
                            className="theme-thumbnail"
                            aria-label={tr("{{value0}} 미리보기", {
                              value0: slot.name,
                            })}
                            title={tr("{{value0}} 미리보기", {
                              value0: slot.name,
                            })}
                          >
                            <GraphicPreview
                              title={program.title}
                              variant={publication?.variant ?? graphic.variant}
                            />
                          </button>
                        </DialogTrigger>
                        <DialogContent className="theme-preview-dialog">
                          <DialogHeader>
                            <DialogTitle>
                              {tr("{{value0}} 미리보기", { value0: slot.name })}
                            </DialogTitle>
                            <DialogDescription>
                              {tr("{{value0}} · 예시 미리보기", {
                                value0: refLabel(data, ref),
                              })}
                            </DialogDescription>
                          </DialogHeader>
                          <GraphicPreview
                            title={program.title}
                            variant={publication?.variant ?? graphic.variant}
                          />
                        </DialogContent>
                      </Dialog>
                    ) : (
                      <span
                        className="theme-thumbnail empty"
                        aria-hidden="true"
                      >
                        <Image size={18} />
                      </span>
                    )}
                    <select
                      aria-label={tr("{{value0}} 그래픽", {
                        value0: slot.name,
                      })}
                      disabled={!canDesign}
                      value={ref?.graphicId ?? ""}
                      onChange={(e) => {
                        update((draft) => {
                          const target = draft.themes.find(
                            (t) => t.id === theme.id,
                          );
                          if (!target) return;
                          const next = draft.graphics.find(
                            (g) => g.id === e.target.value,
                          );
                          if (next)
                            target.bindings[slot.id] = {
                              graphicId: next.id,
                              revision:
                                next.publications.at(-1)?.revision ?? null,
                            };
                          else delete target.bindings[slot.id];
                        });
                        setNotice("");
                      }}
                    >
                      <option value="">{tr("그래픽 선택")}</option>
                      {ownGraphics.map((g) => (
                        <option key={g.id} value={g.id}>
                          {g.title}
                        </option>
                      ))}
                    </select>
                  </div>
                  <select
                    aria-label={tr("{{value0}} 게시본", { value0: slot.name })}
                    disabled={!canDesign || !graphic?.publications.length}
                    value={ref?.revision ?? ""}
                    onChange={(e) => {
                      update((draft) => {
                        const binding = draft.themes.find(
                          (t) => t.id === theme.id,
                        )?.bindings[slot.id];
                        if (binding) binding.revision = Number(e.target.value);
                      });
                      setNotice("");
                    }}
                  >
                    {(!graphic?.publications.length ||
                      ref?.revision === null) && (
                      <option value="">{tr("미게시")}</option>
                    )}
                    {graphic?.publications.map((p) => (
                      <option key={p.revision} value={p.revision}>
                        r{p.revision}
                      </option>
                    ))}
                  </select>
                  {(graphic || canDesign) && (
                    <Button
                      asChild
                      variant="ghost"
                      size="icon"
                      className="theme-source-link"
                    >
                      <Link
                        resetScroll={false}
                        to={
                          graphic
                            ? editorPath(graphic.id)
                            : programPath(program.id)
                        }
                        search={{
                          create: graphic ? undefined : "graphic",
                          tab: "design",
                          program: program.id,
                          theme: theme.id,
                          slot: slot.id,
                        }}
                        aria-label={
                          graphic
                            ? tr("{{value0}} 원본 에디터 열기", {
                                value0: slot.name,
                              })
                            : tr("{{value0}} 그래픽 만들기", {
                                value0: slot.name,
                              })
                        }
                        title={
                          graphic
                            ? tr("원본 에디터 열기")
                            : tr("이 용도의 그래픽 만들기")
                        }
                      >
                        {graphic ? (
                          <ArrowUpRight size={16} />
                        ) : (
                          <Plus size={16} />
                        )}
                      </Link>
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          {!program.slots.length && (
            <div className="theme-empty">
              <p>{tr("이 테마에서 사용할 그래픽 용도를 추가하세요.")}</p>
              <small>{tr("예: 제목 자막, 출연자 소개, 오프닝")}</small>
            </div>
          )}
          <div className="theme-footer">
            {canDesign && (
              <NameDialog
                title={tr("그래픽 용도 추가")}
                trigger={tr("용도 추가")}
                label={tr("새 그래픽 용도")}
                value={slotName}
                onChange={setSlotName}
                duplicate={program.slots.some(
                  (s) => s.name === slotName.trim(),
                )}
                submitLabel={tr("추가")}
                description={tr(
                  "이 프로그램의 모든 테마에서 같은 그래픽을 대응시키는 기준입니다.",
                )}
                placeholder={tr("예: 출연자 소개")}
                onSubmit={() => {
                  const id = newId();
                  update((draft) => {
                    draft.programs
                      .find((p) => p.id === program.id)
                      ?.slots.push({ id, name: slotName.trim() });
                  });
                  setSlotName("");
                  setNotice("");
                }}
              />
            )}
            {!!issues.length && (
              <details className="theme-issues">
                <summary>
                  {tr("연결 확인 {{value0}}건", { value0: issues.length })}
                </summary>
                {issues.map((issue) => (
                  <p key={issue}>{tr(issue)}</p>
                ))}
              </details>
            )}
            {!issues.length && (
              <span className="theme-ready">
                <Check size={14} />
                {tr("그래픽 연결 완료")}
              </span>
            )}
          </div>
        </>
      ) : (
        <div className="theme-empty">
          <h2>{tr("등록된 디자인 테마가 없습니다")}</h2>
          <p>
            {canDesign
              ? tr("새 테마를 만들고 사용할 그래픽을 연결하세요.")
              : tr("디자이너가 프로그램의 첫 테마를 만들 수 있습니다.")}
          </p>
        </div>
      )}
      {notice && (
        <p className="theme-notice" role="status">
          {tr(notice)}
        </p>
      )}
    </section>
  );
}

function NameDialog({
  title,
  trigger,
  label,
  value,
  onChange,
  duplicate,
  submitLabel,
  description,
  placeholder,
  onSubmit,
}: {
  title: string;
  trigger: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  duplicate: boolean;
  submitLabel: string;
  description: string;
  placeholder: string;
  onSubmit: () => void;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const inputId = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim() || duplicate) return;
    onSubmit();
    setOpen(false);
  };
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <Plus size={14} />
          {trigger}
        </Button>
      </DialogTrigger>
      <DialogContent className="resource-create-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form className="resource-create-form" onSubmit={submit}>
          <label htmlFor={inputId}>{label}</label>
          <Input
            id={inputId}
            value={value}
            onChange={(e) => onChange(e.target.value)}
            maxLength={60}
            placeholder={placeholder}
            required
          />
          {duplicate && <p role="alert">{tr("이미 사용 중인 이름입니다.")}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button type="submit" disabled={!value.trim() || duplicate}>
              {submitLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
