import {
  canonicalJson,
  type PlayoutEdit,
  type PlayoutMarker,
  type PlayoutSequence,
} from "@webcg/contracts";
import { Flag, Plus, Trash2, X } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
export type MarkerDraft =
  | { kind: "marker"; revision: number; marker: PlayoutMarker; gu: string }
  | { kind: "range"; revision: number; inGu: string; outGu: string };
export function MarkerPanel({
  sequence,
  revision,
  disabled,
  draft,
  change,
  apply,
  seek,
  playheadGu,
}: {
  sequence: PlayoutSequence;
  revision: number;
  disabled: boolean;
  draft: MarkerDraft | null;
  change: (draft: MarkerDraft | null) => void;
  apply: (edit: PlayoutEdit["edit"], revision: number) => void;
  seek: (gu: number) => void;
  playheadGu: number;
}) {
  useLocale();
  const stale = !!draft && draft.revision !== revision;
  const marker = draft?.kind === "marker" ? draft : null;
  const range = draft?.kind === "range" ? draft : null;
  const parse = (value: string) =>
    value.trim() !== "" && /^\d+$/.test(value) && Number(value) <= 100000
      ? Number(value)
      : null;
  const validMarker =
    !!marker && parse(marker.gu) !== null && !!marker.marker.label.trim();
  const validRange =
    !!range &&
    (range.inGu === "" || parse(range.inGu) !== null) &&
    (range.outGu === "" || parse(range.outGu) !== null) &&
    (range.inGu === "" ||
      range.outGu === "" ||
      Number(range.inGu) < Number(range.outGu));
  const editRange = (key: "inGu" | "outGu", value: string) =>
    change({
      ...(range ?? {
        kind: "range" as const,
        revision,
        inGu: sequence.range?.inGu?.toString() ?? "",
        outGu: sequence.range?.outGu?.toString() ?? "",
      }),
      [key]: value,
    });
  return (
    <div className="playout-inspector playout-markers">
      <div className="playout-tools">
        <h3>
          <Flag size={14} />
          {tr(" 마커")}
        </h3>
        <Button
          variant="quiet"
          size="icon-sm"
          aria-label={tr("마커 추가")}
          title={tr("마커 추가")}
          disabled={
            disabled || !!draft || (sequence.markers?.length ?? 0) >= 200
          }
          onClick={() =>
            change({
              kind: "marker",
              revision,
              gu: String(playheadGu),
              marker: {
                id: crypto.randomUUID(),
                gu: playheadGu,
                get label() {
                  return tr("새 마커");
                },
                color: "#e5aa35",
                note: "",
              },
            })
          }
        >
          <Plus size={14} />
        </Button>
      </div>
      {stale && (
        <p role="alert">
          {tr(
            "편집 중 저장본이 변경됐습니다. 목록의 최신 값을 확인한 뒤 다시 저장하세요.",
          )}{" "}
          <Button
            variant="quiet"
            size="xs"
            className="ui-tonal-action"
            disabled={disabled}
            onClick={() => draft && change({ ...draft, revision })}
          >
            {tr("최신 저장본 확인")}
          </Button>
        </p>
      )}
      <div className="playout-marker-list">
        {[...(sequence.markers ?? [])]
          .sort((a, b) => a.gu - b.gu)
          .map((m) => (
            <div key={m.id}>
              <Button
                variant="quiet"
                disabled={disabled || !!draft}
                onClick={() =>
                  change({
                    kind: "marker",
                    revision,
                    gu: String(m.gu),
                    marker: { ...m },
                  })
                }
              >
                <Flag size={12} style={{ color: m.color }} />
                <span>{m.label}</span>
                <small>{m.gu}</small>
              </Button>
              <Button
                variant="quiet"
                size="icon-sm"
                aria-label={tr("{{value0}} {{value1}}로 이동", {
                  value0: m.label,
                  value1: m.gu,
                })}
                title={tr("마커 위치로 개인 PVW 이동")}
                onClick={() => seek(m.gu)}
              >
                <Flag size={12} />
              </Button>
            </div>
          ))}
      </div>
      {!sequence.markers?.length && <p>{tr("저장된 마커가 없습니다.")}</p>}
      {marker && (
        <fieldset disabled={disabled}>
          <legend>{tr("마커 편집")}</legend>
          <label htmlFor="playout-marker-name">
            {tr("이름")}
            <Input
              id="playout-marker-name"
              aria-label={tr("마커 이름")}
              maxLength={160}
              value={marker.marker.label}
              onChange={(e) =>
                change({
                  ...marker,
                  marker: { ...marker.marker, label: e.target.value },
                })
              }
            />
          </label>
          <label htmlFor="playout-marker-gu">
            {tr("위치")}
            <Input
              id="playout-marker-gu"
              aria-label={tr("마커 위치")}
              inputMode="numeric"
              value={marker.gu}
              onChange={(e) => change({ ...marker, gu: e.target.value })}
            />
          </label>
          <label>
            {tr("색")}
            <input
              aria-label={tr("마커 색")}
              type="color"
              value={marker.marker.color}
              onChange={(e) =>
                change({
                  ...marker,
                  marker: { ...marker.marker, color: e.target.value },
                })
              }
            />
          </label>
          <label>
            {tr("메모")}
            <textarea
              aria-label={tr("마커 메모")}
              maxLength={2000}
              value={marker.marker.note}
              onChange={(e) =>
                change({
                  ...marker,
                  marker: { ...marker.marker, note: e.target.value },
                })
              }
            />
          </label>
          <div className="playout-tools">
            <Button
              disabled={stale || !validMarker}
              onClick={() =>
                apply(
                  {
                    kind: "marker.upsert",
                    sequenceId: sequence.id,
                    marker: {
                      ...marker.marker,
                      label: marker.marker.label.trim(),
                      gu: Number(marker.gu),
                    },
                  },
                  marker.revision,
                )
              }
            >
              {tr("마커 저장")}
            </Button>
            {sequence.markers?.some((m) => m.id === marker.marker.id) && (
              <Button
                variant="quiet"
                aria-label={tr("선택 마커 삭제")}
                disabled={stale}
                onClick={() =>
                  apply(
                    {
                      kind: "marker.delete",
                      sequenceId: sequence.id,
                      markerId: marker.marker.id,
                    },
                    marker.revision,
                  )
                }
              >
                <Trash2 size={14} />
                {tr(" 삭제")}
              </Button>
            )}
            <Button
              variant="quiet"
              aria-label={tr("마커 초안 버리기")}
              onClick={() => change(null)}
            >
              <X size={14} />
              {tr(" 취소")}
            </Button>
          </div>
        </fieldset>
      )}
      <fieldset disabled={disabled || !!marker}>
        <legend>{tr("시퀀스 구간 IN / OUT")}</legend>
        <label htmlFor="playout-range-in">
          {tr("IN 위치")}
          <Input
            id="playout-range-in"
            aria-label={tr("구간 IN 위치")}
            inputMode="numeric"
            value={range?.inGu ?? sequence.range?.inGu?.toString() ?? ""}
            onChange={(e) => editRange("inGu", e.target.value)}
          />
        </label>
        <label htmlFor="playout-range-out">
          {tr("OUT 위치")}
          <Input
            id="playout-range-out"
            aria-label={tr("구간 OUT 위치")}
            inputMode="numeric"
            value={range?.outGu ?? sequence.range?.outGu?.toString() ?? ""}
            onChange={(e) => editRange("outGu", e.target.value)}
          />
        </label>
        <p className="playout-muted">{tr("빈 값 · 지정 안 함")}</p>
        {range && (
          <div className="playout-tools">
            <Button
              disabled={stale || !validRange}
              onClick={() =>
                apply(
                  {
                    kind: "sequence.range",
                    sequenceId: sequence.id,
                    range: {
                      inGu: range.inGu === "" ? null : Number(range.inGu),
                      outGu: range.outGu === "" ? null : Number(range.outGu),
                    },
                  },
                  range.revision,
                )
              }
            >
              {tr("구간 저장")}
            </Button>
            <Button variant="outline" onClick={() => change(null)}>
              {tr("구간 초안 버리기")}
            </Button>
          </div>
        )}
      </fieldset>
    </div>
  );
}
export function markerDraftAccepted(
  draft: MarkerDraft,
  sequence: PlayoutSequence,
) {
  if (draft.kind === "marker")
    return (
      canonicalJson(sequence.markers?.find((m) => m.id === draft.marker.id)) ===
      canonicalJson({
        ...draft.marker,
        label: draft.marker.label.trim(),
        gu: Number(draft.gu),
      })
    );
  return (
    canonicalJson(sequence.range) ===
    canonicalJson({
      inGu: draft.inGu === "" ? null : Number(draft.inGu),
      outGu: draft.outGu === "" ? null : Number(draft.outGu),
    })
  );
}
