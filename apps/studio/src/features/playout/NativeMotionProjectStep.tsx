import {
  canonicalJson,
  type GraphicPublication,
  type GraphicUsage,
} from "@webcg/contracts";
import { useEffect, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";

export type MotionStepDraft = {
  base: GraphicUsage;
  value: string | null;
  revision: number;
};

/** A project-only input. The parent retains drafts across selection/refresh and
 * owns command receipts; no preview or output command runs before saving. */
export function NativeMotionProjectStep({
  item,
  publication,
  revision,
  draft,
  disabled,
  change,
  discard,
  refresh,
  save,
}: {
  item: GraphicUsage;
  publication?: GraphicPublication | null;
  revision: number;
  draft?: MotionStepDraft;
  disabled: boolean;
  change: (draft: MotionStepDraft) => void;
  discard: () => void;
  refresh: () => void;
  save: (value: string | null, expectedRevision: number) => void;
}) {
  useLocale();
  const [reviewed, setReviewed] = useState(false);
  useEffect(() => {
    void revision;
    void draft;
    setReviewed(false);
  }, [revision, draft]);
  const steps =
    publication?.definition.editorSource?.document.motion?.steps ?? [];
  const value = draft ? draft.value : (item.motionStep ?? null);
  const stale = !!draft && draft.revision !== revision;
  const samePublication =
    !!publication &&
    canonicalJson(item.instance.definitionRef) ===
      canonicalJson({
        id: publication.definition.id,
        revision: publication.definition.revision,
      }) &&
    (!draft ||
      canonicalJson(draft.base.instance.definitionRef) ===
        canonicalJson(item.instance.definitionRef));
  const valid =
    samePublication &&
    steps.length > 0 &&
    (value === null || steps.some((step) => step.id === value));
  const label = (value: string | null | undefined) =>
    value == null
      ? `첫 단계 (${steps[0]?.name ?? "기본값"})`
      : (steps.find((step) => step.id === value)?.name ?? value);
  return (
    <div className="playout-field">
      <label>
        {tr("시작 단계")}
        <select
          aria-label={tr("프로젝트 모션 시작 단계")}
          value={value ?? ""}
          disabled={disabled || !samePublication || !steps.length}
          onChange={(event) => {
            const value = event.target.value || null;
            const base = draft?.base ?? item;
            if (value === (base.motionStep ?? null)) discard();
            else change({ base, value, revision: draft?.revision ?? revision });
          }}
        >
          <option value="">{label(null)}</option>
          {steps.map((step) => (
            <option key={step.id} value={step.id}>
              {step.name}
            </option>
          ))}
        </select>
      </label>
      {!valid && (
        <p role="alert">
          {tr(
            "시작 단계의 게시본을 확인하세요. 게시본이 바뀐 초안은 버린 뒤 다시 선택하세요.",
          )}
        </p>
      )}
      {draft && (
        <>
          <p>
            {tr(
              "수정 시작: {{value0}} / 현재 저장값:{{value1}}{{value2}} / 내 입력: {{value3}}",
              {
                value0: label(draft.base.motionStep),
                value1: " ",
                value2: label(item.motionStep),
                value3: label(draft.value),
              },
            )}
          </p>
          {stale && (
            <label>
              <input
                type="checkbox"
                aria-label={tr("모션 시작 단계 내 입력 선택")}
                checked={reviewed}
                disabled={disabled || !valid}
                onChange={(event) => setReviewed(event.target.checked)}
              />
              {tr("최신 저장값 확인 후 내 시작 단계 적용")}
            </label>
          )}
          <div className="playout-tools">
            <Button
              variant="quiet"
              className="ui-tonal-action"
              disabled={disabled || !valid || (stale && !reviewed)}
              onClick={() =>
                save(draft.value, stale ? revision : draft.revision)
              }
            >
              {stale
                ? tr("선택한 시작 단계 적용")
                : tr("프로젝트에 시작 단계 적용")}
            </Button>
            <Button variant="quiet" disabled={disabled} onClick={discard}>
              {tr("시작 단계 초안 버리기")}
            </Button>
            <Button variant="quiet" disabled={disabled} onClick={refresh}>
              {tr("최신 프로젝트 확인")}
            </Button>
          </div>
        </>
      )}
      <p className="playout-muted">
        {tr("저장한 시작 단계는 이 프로젝트의 다음 준비에 사용합니다.")}
      </p>
    </div>
  );
}
