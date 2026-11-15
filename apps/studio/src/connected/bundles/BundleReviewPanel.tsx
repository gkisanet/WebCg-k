import {
  type CuesheetItem,
  isCuesheetHtml,
  isCuesheetSection,
} from "@webcg/contracts";
import { type ReactNode, useState } from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import {
  type BundleContent,
  type BundleReview,
  type BundleReviewItem,
  type BundleReviewRow,
  resolveBundleReview,
} from "./bundle-review";

export function BundleReviewPanel({
  review,
  disabled,
  change,
  apply,
  preview,
}: {
  review: BundleReview;
  disabled: boolean;
  change: (review: BundleReview) => void;
  apply: (content: BundleContent) => void;
  preview: (item: CuesheetItem) => ReactNode;
}) {
  useLocale();
  let resolved: BundleContent | null = null;
  const unresolved = review.rows.filter((r) => !r.choice).length;
  let invalid = false;
  try {
    resolved = resolveBundleReview(review);
  } catch {
    invalid = !unresolved;
  }
  return (
    <section className="bundle-review" aria-label={tr("묶음 변경 비교")}>
      <h3>{tr("최신본과 내 입력 비교")}</h3>
      <p>
        {tr(
          "게시 r{{value0}} ·{{value1}}{{value2}}. 선택을 편집에 적용한 뒤 새 버전 저장을 눌러야 게시됩니다.",
          {
            value0: review.source.revision,
            value1: " ",
            value2: review.draft
              ? `초안 r${review.draft.revision}`
              : tr("저장 초안 없음"),
          },
        )}
      </p>
      {review.rows.length === 0 && (
        <p>
          {tr("구성이 같습니다. 최신 저장 기준으로 다시 편집할 수 있습니다.")}
        </p>
      )}
      {review.rows.map((row) => (
        <fieldset key={row.key}>
          <legend>
            {row.label}
            {row.required ? tr(" · 양쪽 변경") : ""}
          </legend>
          <div className="bundle-review-values">
            {(
              [
                ["base", "비교 기준"],
                ["mine", "내 입력"],
                ["latest", "최신 초안"],
              ] as const
            ).map(([side, label]) => (
              <div key={side} className="bundle-review-value">
                <strong>{label}</strong>
                <ReviewValue
                  row={row}
                  side={side}
                  content={review[side]}
                  preview={preview}
                />
              </div>
            ))}
          </div>
          <label>
            {tr("적용할 내용")}
            <select
              aria-label={tr("{{value0}} 적용값", { value0: row.label })}
              value={row.choice ?? ""}
              disabled={disabled}
              onChange={(event) => {
                const choice =
                  event.target.value === "mine"
                    ? "mine"
                    : event.target.value === "latest"
                      ? "latest"
                      : null;
                change({
                  ...review,
                  rows: review.rows.map((r) =>
                    r.key === row.key ? { ...r, choice } : r,
                  ),
                });
              }}
            >
              <option value="">{tr("선택 필요")}</option>
              <option value="mine">{tr("내 입력")}</option>
              <option value="latest">{tr("최신 초안")}</option>
            </select>
          </label>
        </fieldset>
      ))}
      {!!unresolved && (
        <p role="status">
          {tr("양쪽에서 다르게 바뀐 내용 {{value0}}개를 선택하세요.", {
            value0: unresolved,
          })}
        </p>
      )}
      {invalid && (
        <p role="alert">
          {tr(
            "선택한 구성의 부모·순서·용도 연결이 맞지 않습니다. 삭제 항목과 그래픽 순서를 다시 선택하세요.",
          )}
        </p>
      )}
      {resolved && (
        <details>
          <summary>
            {tr("선택 결과 · 그래픽{{value0}}{{value1}}개", {
              value0: " ",
              value1: resolved.items.filter((i) => !isCuesheetSection(i))
                .length,
            })}
          </summary>
          <p>{resolved.title}</p>
          <ol>
            {resolved.items.map((i) => (
              <li key={i.id}>{i.title}</li>
            ))}
          </ol>
        </details>
      )}
      <Button
        variant="outline"
        disabled={disabled || !resolved}
        onClick={() => resolved && apply(resolved)}
      >
        {tr("선택을 편집에 적용")}
      </Button>
    </section>
  );
}

function ReviewValue({
  row,
  side,
  content,
  preview,
}: {
  row: BundleReviewRow;
  side: "base" | "mine" | "latest";
  content: BundleContent;
  preview: (item: CuesheetItem) => ReactNode;
}) {
  useLocale();
  const [inspect, setInspect] = useState(false);
  const value = row[side];
  if (value === null) return <p>{tr("삭제 / 추가 안 함")}</p>;
  if (typeof value === "string") return <p>{value}</p>;
  if (Array.isArray(value))
    return (
      <p>
        {value
          .map(
            (id) =>
              content.items.find((i) => i.id === id)?.title ?? "항목 없음",
          )
          .join(" → ")}
      </p>
    );
  const { item, slotKey } = value as BundleReviewItem;
  if (isCuesheetSection(item))
    return <p>{tr("섹션 · {{value0}}", { value0: item.title })}</p>;
  const html = isCuesheetHtml(item);
  const text = Object.values(html ? item.htmlInputs : item.data.values)
    .filter((v) => typeof v === "string")
    .join(" · ");
  return (
    <>
      <p>
        {item.title} · {html ? "HTML" : tr("정적")} · r
        {html ? item.ref.revision : item.instance.definitionRef.revision}
      </p>
      {html && <p>{tr("시작 단계: {{value0}}", { value0: item.htmlStep })}</p>}
      <p>
        {tr("용도: {{value0}} · 상위:{{value1}}{{value2}}", {
          value0: slotKey ?? tr("자유 그래픽"),
          value1: " ",
          value2: item.parentId
            ? (content.items.find((i) => i.id === item.parentId)?.title ??
              "항목 없음")
            : tr("없음"),
        })}
      </p>
      {text && <p>{tr("문구: {{value0}}", { value0: text })}</p>}
      <details onToggle={(e) => setInspect(e.currentTarget.open)}>
        <summary>{tr("이 그래픽만 미리보기")}</summary>
        {inspect && preview(item)}
      </details>
    </>
  );
}
