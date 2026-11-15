import { isCuesheetSection } from "@webcg/contracts";
import type { ReactNode } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import type { CuesheetRecord } from "../../services/api";
import { canApplySection, type SectionDraft } from "./cuesheet-sections";

export function CuesheetSectionForm({
  edit,
  disabled,
  dirty,
  remote,
  change,
  save,
  discard,
  adopt,
  recovery,
}: {
  edit: SectionDraft;
  disabled: boolean;
  dirty: boolean;
  remote: CuesheetRecord | null;
  change: (title: string) => void;
  save: (edit: SectionDraft) => void;
  discard: () => void;
  adopt: (remote: CuesheetRecord) => void;
  recovery?: ReactNode;
}) {
  useLocale();
  const old = edit.base.items.find((i) => i.id === edit.id);
  const latest = remote?.items.find((i) => i.id === edit.id);
  return (
    <div className="connected-cue-section-editor">
      <form
        className="cue-work-fields"
        onSubmit={(e) => {
          e.preventDefault();
          if (!disabled && dirty && edit.title.trim()) save(edit);
        }}
      >
        <label htmlFor={`section-title-${edit.id}`}>{tr("섹션 이름")}</label>
        <Input
          id={`section-title-${edit.id}`}
          value={edit.title}
          maxLength={160}
          required
          disabled={disabled}
          onChange={(e) => change(e.target.value)}
          placeholder={tr("예: 지역 축제 현장")}
        />
        <p className="connected-cue-hint">
          {edit.mode === "add"
            ? tr("큐시트 맨 뒤에 새 섹션을 추가합니다.")
            : tr("이름만 수정합니다. 섹션 안의 그래픽과 입력은 유지됩니다.")}
        </p>
        <div className="cue-work-form-actions">
          <Button
            type="button"
            variant="outline"
            disabled={disabled || (!dirty && edit.mode !== "add")}
            onClick={discard}
          >
            {edit.mode === "add" ? tr("취소") : tr("이름 변경 취소")}
          </Button>
          <Button
            type="submit"
            disabled={disabled || !dirty || !edit.title.trim()}
          >
            {edit.mode === "add" ? tr("섹션 만들기") : tr("섹션 이름 저장")}
          </Button>
        </div>
      </form>
      {recovery}
      {remote && dirty && (
        <section
          className="connected-cue-conflict"
          aria-label={tr("섹션 변경 비교")}
        >
          <h3>{tr("최신 큐시트와 비교")}</h3>
          <p>
            {tr(
              "최신본의 그래픽·문구·사진·보정은 유지하고 이 섹션 변경만 적용합니다.",
            )}
          </p>
          <p>
            {tr("수정 시작: {{value0}}", {
              value0: edit.mode === "add" ? tr("새 섹션") : old?.title,
            })}
          </p>
          <p>
            {tr("최신본:{{value0}}{{value1}}", {
              value0: " ",
              value1:
                edit.mode === "add"
                  ? `섹션 ${remote.items.filter(isCuesheetSection).length}개 · 맨 뒤에 추가`
                  : latest && isCuesheetSection(latest)
                    ? latest.title
                    : tr("섹션이 삭제되었거나 바뀌었습니다."),
            })}
          </p>
          <strong>
            {tr("내 섹션 이름: {{value0}}", { value0: edit.title })}
          </strong>
          {!canApplySection(edit, remote) && (
            <p role="alert">
              {tr(
                "이 섹션 변경을 적용할 수 없습니다. 입력한 이름은 복사해 보관할 수 있습니다.",
              )}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={() => adopt(remote)}
          >
            {tr("섹션 변경 버리고 최신본 사용")}
          </Button>
          <Button
            type="button"
            disabled={
              disabled || !edit.title.trim() || !canApplySection(edit, remote)
            }
            onClick={() => save({ ...edit, base: remote })}
          >
            {tr("최신본에 섹션 변경만 저장")}
          </Button>
        </section>
      )}
    </div>
  );
}
