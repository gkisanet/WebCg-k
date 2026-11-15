import { useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { InputGroupInput } from "../../components/ui/input-group";
import { tr, useLocale } from "../../i18n";
import { GraphicMotionCurveEditor } from "./GraphicMotionCurveEditor";
import { GraphicMotionKeyframes } from "./GraphicMotionKeyframes";
import { GraphicNumber } from "./GraphicNumber";
import { GraphicPropertyField } from "./GraphicPropertyField";
import type { GraphicDocument } from "./graphic-document";
import { nodeIsHidden, nodeIsLocked } from "./graphic-groups";
import {
  emptyMotion,
  type GraphicMotion,
  type MotionOut,
  type MotionStep,
  type MotionTrack,
  motionEasings,
  motionPresets,
  newMotionTrack,
  validateMotion,
} from "./graphic-motion";

export type MotionRequest =
  | { kind: "step"; step?: MotionStep }
  | { kind: "track"; step: MotionStep; track?: MotionTrack; advanced?: boolean }
  | { kind: "out" };

export function GraphicMotionDialog({
  doc,
  request,
  selected,
  onApply,
  onClose,
  returnFocus,
}: {
  doc: GraphicDocument;
  request: MotionRequest;
  selected: string[];
  onApply: (motion: GraphicMotion) => void;
  onClose: () => void;
  returnFocus: () => void;
}) {
  useLocale();
  const motion = doc.motion ?? emptyMotion();
  const [basis] = useState(() => JSON.stringify(doc));
  const [name, setName] = useState(
    request.kind === "step"
      ? (request.step?.name ??
          (motion.steps.length ? `${motion.steps.length + 1}단계` : "등장"))
      : "",
  );
  const available = doc.elements.filter(
    (node) =>
      !nodeIsLocked(doc, node) &&
      !nodeIsHidden(doc, node) &&
      (request.kind !== "track" ||
        !request.step.tracks.some((track) => track.nodeId === node.id)),
  );
  const [targets, setTargets] = useState(() =>
    selected.filter((id) => available.some((n) => n.id === id)),
  );
  const [include, setInclude] = useState(targets.length > 0);
  const [track, setTrack] = useState<MotionTrack>(
    request.kind === "track" && request.track
      ? structuredClone(request.track)
      : newMotionTrack(""),
  );
  const [out, setOut] = useState<MotionOut>({ ...motion.out });
  const [error, setError] = useState("");
  const [advanced, setAdvanced] = useState(
    request.kind === "track" && !!request.advanced,
  );
  const editing = request.kind === "track" && request.track;
  const title =
    request.kind === "step"
      ? request.step
        ? "단계 이름 변경"
        : "단계 추가"
      : request.kind === "out"
        ? "공통 퇴장 설정"
        : editing
          ? "동작 설정"
          : "동작 추가";
  const config = request.kind === "out" ? out : track;
  const update = (patch: Partial<MotionOut>) =>
    request.kind === "out"
      ? setOut({ ...out, ...patch })
      : setTrack({ ...track, ...patch });
  const blocked = basis !== JSON.stringify(doc);
  const submit = () => {
    if (blocked) return;
    let next: GraphicMotion;
    if (request.kind === "step") {
      const step = request.step
        ? { ...request.step, name: name.trim() }
        : {
            id: crypto.randomUUID(),
            name: name.trim(),
            tracks: include ? targets.map(newMotionTrack) : [],
          };
      next = {
        ...motion,
        steps: request.step
          ? motion.steps.map((s) => (s.id === step.id ? step : s))
          : [...motion.steps, step],
      };
    } else if (request.kind === "out") next = { ...motion, out };
    else
      next = {
        ...motion,
        steps: motion.steps.map((step) =>
          step.id !== request.step.id
            ? step
            : {
                ...step,
                tracks: editing
                  ? step.tracks.map((t) => (t.id === track.id ? track : t))
                  : [
                      ...step.tracks,
                      ...targets.map((nodeId) => ({
                        ...structuredClone(track),
                        id: crypto.randomUUID(),
                        nodeId,
                      })),
                    ],
              },
        ),
      };
    try {
      validateMotion(doc, next);
      onApply(next);
      onClose();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "동작 설정을 확인하세요.",
      );
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="gm-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {request.kind === "step"
              ? tr("한 번의 다음 조작으로 실행할 동작을 같은 단계에 묶습니다.")
              : request.kind === "out"
                ? tr(
                    "어느 단계에서든 현재 보이는 화면에서 퇴장합니다. CUT은 즉시 화면을 내립니다.",
                  )
                : `${request.step.name} · ${editing ? (doc.elements.find((n) => n.id === track.nodeId)?.name ?? "요소") : "선택한 요소들은 같은 설정으로 시작합니다."}`}
          </DialogDescription>
        </DialogHeader>
        {request.kind === "step" ? (
          <>
            <GraphicPropertyField label={tr("단계 이름")}>
              {(control) => (
                <InputGroupInput
                  {...control}
                  value={name}
                  maxLength={60}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </GraphicPropertyField>
            {!request.step && targets.length > 0 && (
              <label className="gm-check">
                <input
                  type="checkbox"
                  checked={include}
                  onChange={(e) => setInclude(e.target.checked)}
                />
                {tr("선택한 요소 ")}
                {targets.length}
                {tr("개 함께 등장")}
              </label>
            )}
          </>
        ) : (
          <>
            {request.kind === "track" && !editing && (
              <fieldset className="gm-targets">
                <legend>{tr("대상 요소")}</legend>
                {available.map((node) => (
                  <label key={node.id} className="gm-check">
                    <input
                      type="checkbox"
                      checked={targets.includes(node.id)}
                      onChange={(e) =>
                        setTargets(
                          e.target.checked
                            ? [...targets, node.id]
                            : targets.filter((id) => id !== node.id),
                        )
                      }
                    />
                    {node.name}
                  </label>
                ))}
                {!available.length && (
                  <p className="ga-hint">
                    {tr("추가 가능한 요소 없음 · 잠금·숨김 확인")}
                  </p>
                )}
              </fieldset>
            )}
            {request.kind === "track" && (
              <GraphicPropertyField label={tr("동작 종류")}>
                {(control) => (
                  <select
                    {...control}
                    value={track.kind}
                    onChange={(e) =>
                      setTrack({
                        ...track,
                        kind: e.target.value as MotionTrack["kind"],
                      })
                    }
                  >
                    <option value="enter">{tr("등장")}</option>
                    <option value="change">{tr("이동·변경")}</option>
                    <option value="exit">{tr("퇴장")}</option>
                  </select>
                )}
              </GraphicPropertyField>
            )}
            {(request.kind === "out" || track.kind !== "change") && (
              <GraphicPropertyField label={tr("효과")}>
                {(control) => (
                  <select
                    {...control}
                    value={config.preset}
                    onChange={(e) =>
                      update({ preset: e.target.value as MotionOut["preset"] })
                    }
                  >
                    {Object.entries(motionPresets).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                )}
              </GraphicPropertyField>
            )}
            <div className="ga-property-pair">
              {request.kind === "track" && (
                <GraphicNumber
                  label={tr("시작 시간")}
                  unit={tr("초")}
                  min={0}
                  max={10}
                  step={0.01}
                  value={track.delayMs / 1000}
                  onChange={(n) =>
                    setTrack({ ...track, delayMs: Math.round(n * 1000) })
                  }
                />
              )}
              <GraphicNumber
                label={tr("동작 길이")}
                unit={tr("초")}
                min={0}
                max={10}
                step={0.01}
                value={config.durationMs / 1000}
                onChange={(n) => update({ durationMs: Math.round(n * 1000) })}
              />
            </div>
            <GraphicPropertyField label={tr("속도 변화")}>
              {(control) => (
                <select
                  {...control}
                  value={config.easing}
                  disabled={request.kind === "track" && !!track.curve}
                  onChange={(e) =>
                    update({ easing: e.target.value as MotionOut["easing"] })
                  }
                >
                  {Object.entries(motionEasings).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              )}
            </GraphicPropertyField>
            {request.kind === "track" && track.kind === "change" && (
              <>
                <p className="ga-hint">{tr("도착 상태 · 원본 대비 변화량")}</p>
                <div className="ga-property-pair">
                  <GraphicNumber
                    label={tr("가로 이동")}
                    unit="px"
                    value={track.to.x}
                    onChange={(x) =>
                      setTrack({ ...track, to: { ...track.to, x } })
                    }
                  />
                  <GraphicNumber
                    label={tr("세로 이동")}
                    unit="px"
                    value={track.to.y}
                    onChange={(y) =>
                      setTrack({ ...track, to: { ...track.to, y } })
                    }
                  />
                  <GraphicNumber
                    label={tr("상대 크기")}
                    unit="%"
                    min={1}
                    max={400}
                    value={track.to.scale * 100}
                    onChange={(n) =>
                      setTrack({
                        ...track,
                        to: { ...track.to, scale: n / 100 },
                      })
                    }
                  />
                  <GraphicNumber
                    label={tr("추가 회전")}
                    unit="°"
                    min={-720}
                    max={720}
                    value={track.to.rotation}
                    onChange={(rotation) =>
                      setTrack({ ...track, to: { ...track.to, rotation } })
                    }
                  />
                  <GraphicNumber
                    label={tr("상대 불투명도")}
                    unit="%"
                    min={0}
                    max={100}
                    value={track.to.opacity * 100}
                    onChange={(n) =>
                      setTrack({
                        ...track,
                        to: { ...track.to, opacity: n / 100 },
                      })
                    }
                  />
                </div>
              </>
            )}
          </>
        )}
        {request.kind === "track" && (
          <>
            <Button
              variant="outline"
              type="button"
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              {tr("키프레임·곡선 편집")}
            </Button>
            {advanced && (
              <>
                <GraphicMotionCurveEditor
                  curve={track.curve}
                  inherited={track.easing}
                  onChange={(curve) => setTrack({ ...track, curve })}
                />
                <GraphicMotionKeyframes
                  doc={doc}
                  stepId={request.step.id}
                  track={{ ...track, nodeId: track.nodeId || targets[0] || "" }}
                  onChange={(value) =>
                    setTrack({ ...value, nodeId: track.nodeId })
                  }
                />
              </>
            )}
          </>
        )}
        {(error || blocked) && (
          <p role="alert" className="gm-error">
            {blocked
              ? tr("원본이 변경되었습니다. 닫은 뒤 다시 열어 주세요.")
              : error}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {tr("취소")}
          </Button>
          <Button
            disabled={
              blocked ||
              (request.kind === "step" && !name.trim()) ||
              (request.kind === "track" && !editing && !targets.length)
            }
            onClick={submit}
          >
            {title === "단계 추가"
              ? tr("단계 만들기")
              : title === "동작 추가"
                ? tr("동작 넣기")
                : tr("설정 적용")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
