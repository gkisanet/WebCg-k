import {
  ArrowDownToLine,
  Check,
  ChevronRight,
  ClipboardCopy,
  Download,
  Play,
  RotateCcw,
  Square,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import {
  ResourceSaveAs,
  type SaveAsRecovery,
} from "../../components/ResourceSaveAs";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "../../components/ui/tabs";
import { tr, useLocale } from "../../i18n";
import { HtmlControls } from "./HtmlControls";
import {
  type HtmlPreviewControl,
  HtmlRuntimePreview,
  initialHtmlPreview,
} from "./HtmlRuntimePreview";
import { HtmlValueInput } from "./HtmlValueInput";
import type { HtmlDocument, HtmlValue } from "./html-graphic-document";
import { htmlShowcaseKeyboard } from "./html-showcase-keyboard";
import { type HtmlShowcaseId, htmlShowcases } from "./showcases/catalog";
import "./html-showcase.css";

export function HtmlShowcaseDialog({
  close,
  apply,
  blocked,
  create,
  saveAsRecovery,
}: {
  close: () => void;
  apply: (document: HtmlDocument, title: string) => void;
  blocked: string;
  create?: (document: HtmlDocument, title: string) => void | Promise<void>;
  saveAsRecovery?: SaveAsRecovery;
}) {
  useLocale();
  const id = useId();
  const [kind, setKind] = useState<HtmlShowcaseId>("football-player");
  const [documents] = useState(
    () =>
      Object.fromEntries(
        htmlShowcases.map((item) => [item.id, item.create()]),
      ) as Record<HtmlShowcaseId, HtmlDocument>,
  );
  const [inputs, setInputs] = useState(
    () =>
      Object.fromEntries(
        htmlShowcases.map((item) => [
          item.id,
          { ...documents[item.id].values },
        ]),
      ) as Record<HtmlShowcaseId, Record<string, HtmlValue>>,
  );
  const [status, setStatus] = useState(initialHtmlPreview);
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState("controls");
  const [programBackground, setProgramBackground] = useState(true);
  const control = useRef<HtmlPreviewControl | null>(null);
  const item =
    htmlShowcases.find((item) => item.id === kind) ?? htmlShowcases[0];
  const doc = documents[kind],
    values = inputs[kind];
  const overlay = item.presentation === "overlay";
  const ready = status.phase === "ready" && !status.busy && !status.outdated;
  const next =
    doc.steps[doc.steps.findIndex((step) => step.id === status.step) + 1];
  const change = (patch: Record<string, HtmlValue>) =>
    setInputs((current) => ({
      ...current,
      [kind]: { ...current[kind], ...patch },
    }));
  const candidate = (): HtmlDocument => ({
    ...doc,
    values: { ...values, ...(kind === "debate" ? { running: false } : {}) },
  });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(item.prompt);
      setNotice(
        "AI 요청 예시를 복사했습니다. 작성 양식과 함께 수정해 사용하세요.",
      );
    } catch {
      setTab("guide");
      setNotice(
        "복사하지 못했습니다. 사용법의 요청 예시를 선택해 직접 복사하세요.",
      );
    }
  };
  const download = () => {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(candidate(), null, 2)], {
        type: "application/json",
      }),
    );
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `apex-${kind}.json`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(
      "코드·입력 구조·기본값을 담은 예제 JSON을 내려받았습니다. ‘코드 가져오기’에서 다시 열 수 있습니다.",
    );
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        className="hg-showcase-dialog"
        onKeyDown={htmlShowcaseKeyboard}
      >
        <DialogHeader className="hg-showcase-header">
          <div>
            <p className="hg-showcase-eyebrow">BROADCAST COLLECTION / 01—04</p>
            <DialogTitle>{tr("방송 그래픽 쇼케이스")}</DialogTitle>
            <DialogDescription>
              {tr(
                "완성된 방송 그래픽을 직접 조작하고, 나만의 예제로 가져오세요.",
              )}
            </DialogDescription>
          </div>
          <div className="hg-showcase-header-actions">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => void copy()}
            >
              <ClipboardCopy size={15} aria-hidden="true" />
              {tr("요청 예시 복사")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={download}
            >
              <Download size={15} aria-hidden="true" />
              {tr("예제 JSON")}
            </Button>
          </div>
        </DialogHeader>
        <fieldset
          className="hg-showcase-picker"
          aria-label={tr("쇼케이스 종류")}
        >
          {htmlShowcases.map((example, index) => (
            <button
              key={example.id}
              type="button"
              className={`hg-showcase-card hg-showcase-card-${example.id}`}
              aria-pressed={kind === example.id}
              onClick={() => {
                if (kind === example.id) return;
                setStatus(initialHtmlPreview);
                setKind(example.id);
                setNotice("");
              }}
            >
              <span className="hg-showcase-card-number">0{index + 1}</span>
              <span>
                <small>{example.english}</small>
                <strong>{example.title}</strong>
              </span>
              {kind === example.id && <Check size={17} aria-hidden="true" />}
            </button>
          ))}
        </fieldset>
        <div className="hg-showcase-body">
          <section
            className="hg-showcase-screen"
            aria-label={tr("{{value0}} 실행", { value0: item.title })}
          >
            <div className="hg-showcase-caption">
              <div>
                <span className="hg-showcase-category">
                  {item.category} /{" "}
                  {overlay ? tr("투명 오버레이") : tr("전체 화면")}
                </span>
                <p>{item.description}</p>
              </div>
              {overlay && (
                <label className="hg-showcase-background">
                  {tr("미리보기 배경")}
                  <select
                    aria-label={tr("미리보기 배경")}
                    value={programBackground ? "program" : "transparent"}
                    onChange={(event) =>
                      setProgramBackground(event.target.value === "program")
                    }
                  >
                    <option value="program">{tr("예시 방송 화면")}</option>
                    <option value="transparent">{tr("투명 확인")}</option>
                  </select>
                </label>
              )}
            </div>
            <HtmlRuntimePreview
              key={kind}
              doc={doc}
              data={values}
              focused={false}
              guides={false}
              control={control}
              onStatus={setStatus}
              caption={tr("쇼케이스 · 개인 실행")}
              initialDisplay="settled"
              background={
                overlay &&
                programBackground &&
                (kind === "tennis" ||
                  kind === "debate" ||
                  kind === "live-debate-package" ||
                  kind === "match-scorebug" ||
                  kind === "table-tennis-scoreboard" ||
                  kind === "baseball-scorebug" ||
                  kind === "basketball-scorebug" ||
                  kind === "volleyball-scoreboard")
                  ? kind === "debate" || kind === "live-debate-package"
                    ? "debate"
                    : "tennis"
                  : undefined
              }
            />
            <fieldset
              className="hg-showcase-transport"
              aria-label={tr("쇼케이스 재생")}
            >
              <span>
                {doc.steps.find((step) => step.id === status.step)?.label ??
                  doc.steps[0]?.label}{" "}
                <small> / {doc.steps.length} STEPS</small>
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={status.busy && status.phase !== "loading"}
                onClick={() => control.current?.restart()}
              >
                <RotateCcw size={15} aria-hidden="true" />
                {tr("미리보기 재시작")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!ready}
                onClick={() => control.current?.run("show")}
              >
                <Play size={15} aria-hidden="true" />
                {tr("등장")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!ready || !next || !status.visible}
                onClick={() => {
                  if (next) control.current?.run("goto", { step: next.id });
                }}
              >
                {tr("다음")}
                <ChevronRight size={15} aria-hidden="true" />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!ready || !status.visible}
                onClick={() => control.current?.run("out")}
              >
                <Square size={13} aria-hidden="true" />
                {tr("퇴장")}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={!status.instance || !status.visible}
                onClick={() => control.current?.run("cut")}
              >
                {tr("즉시 숨김")}
              </Button>
            </fieldset>
            <fieldset
              className="hg-showcase-direct-steps"
              aria-label={tr("쇼케이스 단계")}
            >
              {doc.steps.map((step, index) => (
                <Button
                  key={step.id}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={status.visible && status.step === step.id}
                  disabled={!ready}
                  onClick={() =>
                    control.current?.run("goto", { step: step.id })
                  }
                >
                  <span>0{index + 1}</span>
                  {step.label}
                </Button>
              ))}
            </fieldset>
            {status.error && (
              <p className="hg-showcase-error" role="alert">
                {status.error}
              </p>
            )}
          </section>
          <aside
            className="hg-showcase-console"
            aria-label={tr("쇼케이스 입력과 조작")}
          >
            <Tabs value={tab} onValueChange={setTab}>
              <TabsList>
                <TabsTrigger value="controls">{tr("조작")}</TabsTrigger>
                <TabsTrigger value="inputs">{tr("입력")}</TabsTrigger>
                <TabsTrigger value="guide">{tr("사용법")}</TabsTrigger>
              </TabsList>
              <TabsContent value="controls" className="hg-showcase-tab">
                <p className="hg-showcase-hint">
                  {tr("스키마에 정의된 버튼이 아래 UI를 자동으로 만듭니다.")}
                </p>
                <HtmlControls
                  key={kind}
                  document={doc}
                  values={values}
                  disabled={!ready}
                  change={(patch) => {
                    change(
                      Object.fromEntries(
                        Object.entries(patch).map(([fieldId, value]) => [
                          doc.fields.find((field) => field.id === fieldId)
                            ?.key ?? fieldId,
                          value,
                        ]),
                      ),
                    );
                  }}
                />
              </TabsContent>
              <TabsContent value="inputs" className="hg-showcase-tab">
                <p className="hg-showcase-hint">
                  {tr("Enter 또는 다른 칸으로 이동하면 반영됩니다.")}
                </p>
                <div className="hg-showcase-fields">
                  {doc.fields
                    .filter((field) => field.key !== "resetToken")
                    .map((field) => (
                      <div
                        className={`hg-showcase-field ${field.type === "multiline" || field.type === "image" ? "hg-showcase-field-wide" : ""}`}
                        key={`${kind}-${field.id}`}
                      >
                        {field.type === "image" ? (
                          <span className="hg-showcase-field-label">
                            {field.label}
                          </span>
                        ) : (
                          <label htmlFor={`${id}-${field.id}`}>
                            {field.label}
                          </label>
                        )}
                        {field.type === "image" ? (
                          <div className="hg-showcase-photo">
                            <img
                              src={String(values[field.key] ?? "")}
                              alt={tr("예제에 포함된 가상 선수 사진")}
                            />
                            <small>
                              {tr("기본 사진이 포함됩니다.")}
                              <br />
                              {tr("가져온 뒤 사진 자산을 교체할 수 있습니다.")}
                            </small>
                          </div>
                        ) : field.type === "select" ? (
                          <select
                            id={`${id}-${field.id}`}
                            value={String(values[field.key] ?? "")}
                            disabled={!ready}
                            onChange={(event) =>
                              change({ [field.key]: event.target.value })
                            }
                          >
                            {field.options?.map((option) => (
                              <option key={option}>{option}</option>
                            ))}
                          </select>
                        ) : field.type === "boolean" ? (
                          <input
                            id={`${id}-${field.id}`}
                            type="checkbox"
                            checked={values[field.key] === true}
                            disabled={!ready}
                            onChange={(event) =>
                              change({ [field.key]: event.target.checked })
                            }
                          />
                        ) : (
                          <HtmlValueInput
                            field={field}
                            document={doc}
                            values={values}
                            id={`${id}-${field.id}`}
                            value={String(values[field.key] ?? "")}
                            multiline={field.type === "multiline"}
                            disabled={!ready}
                            type={
                              field.type === "number" || field.type === "color"
                                ? field.type
                                : "text"
                            }
                            change={(value) =>
                              change({
                                [field.key]:
                                  field.type === "number"
                                    ? Number(value)
                                    : value,
                              })
                            }
                          />
                        )}
                      </div>
                    ))}
                </div>
              </TabsContent>
              <TabsContent value="guide" className="hg-showcase-tab">
                <h3>{item.title}</h3>
                <ol className="hg-showcase-guide">
                  {item.features.map((feature) => (
                    <li key={feature}>{feature}</li>
                  ))}
                </ol>
                <div className="hg-showcase-guide-note">
                  <strong>{tr("재생과 데이터")}</strong>
                  <p>
                    {tr(
                      "등장은 첫 단계, 다음은 이어지는 단계입니다. 미리보기 재시작은 실행 상태를 다시 만들며 입력값은 유지합니다. 예시를 바꾸면 타이머 실행 상태가 새로 시작됩니다.",
                    )}
                  </p>
                  <p>
                    {tr(
                      "선수·팀·행사·기록은 가상의 예시 데이터입니다. 인터넷 연결이나 외부 스크립트 없이 실행됩니다.",
                    )}
                  </p>
                  <p>
                    {tr(
                      "요청 예시는 1920×1080 캔버스 기준입니다. 복사한 문구로 AI에 새로 요청할 때는 ‘그리드·제작 영역’을 전체 화면 1920×1080으로 먼저 맞추세요.",
                    )}
                  </p>
                </div>
                <label
                  className="hg-showcase-prompt-label"
                  htmlFor={`${id}-request`}
                >
                  {tr("AI 요청 예시")}
                </label>
                <textarea
                  id={`${id}-request`}
                  value={item.prompt}
                  readOnly
                  rows={9}
                />
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copy()}
                >
                  <ClipboardCopy size={14} aria-hidden="true" />
                  {tr("요청 예시 복사")}
                </Button>
              </TabsContent>
            </Tabs>
            <div className="hg-showcase-console-footer">
              <span>
                {tr("{{value0}} 입력 · {{value1}} 조작", {
                  value0: doc.fields.length,
                  value1: doc.controls?.length ?? 0,
                })}
              </span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={status.busy}
                onClick={() => {
                  setInputs((current) => ({
                    ...current,
                    [kind]: { ...doc.values },
                  }));
                  control.current?.restart();
                  setNotice(
                    "이 예제의 입력과 실행을 처음 상태로 되돌렸습니다.",
                  );
                }}
              >
                <RotateCcw size={13} aria-hidden="true" />
                {tr("예제 초기화")}
              </Button>
            </div>
          </aside>
        </div>
        <div className="hg-showcase-notice" role="status">
          {notice ||
            (status.phase === "loading"
              ? tr("예제를 준비하고 있습니다…")
              : tr(
                  "사진·타이포그래피·도형·애니메이션 모두 편집 가능한 HTML / CSS / JS입니다.",
                ))}
        </div>
        <DialogFooter className="hg-showcase-footer">
          <p>
            <strong>
              1920 × 1080 ·{" "}
              {overlay ? tr("투명 하단 오버레이") : tr("전체 화면")}
            </strong>
            <span>
              {blocked ||
                tr(
                  "현재 작업에 적용하면 코드·입력·단계·제작 영역을 교체합니다. 이전 작업은 되돌리기로 복구할 수 있으며 저장 전에는 원본을 바꾸지 않습니다.",
                )}
            </span>
            {kind === "debate" && (
              <span>
                {tr("타이머는 처음 시간에서 일시정지 상태로 가져옵니다.")}
              </span>
            )}
          </p>
          <Button type="button" variant="outline" onClick={close}>
            {tr("갤러리 닫기")}
          </Button>
          {create && (
            <ResourceSaveAs
              title={item.title}
              triggerLabel={tr("예제로 새 원본 만들기")}
              description={tr(
                "선택한 예제와 입력값을 새 원본으로 저장하고 엽니다. 현재 작업과 게시본은 유지됩니다.",
              )}
              disabled={!!blocked || !ready}
              recovery={saveAsRecovery}
              onSave={(title) => create(candidate(), title)}
            />
          )}
          <Button
            type="button"
            disabled={!!blocked || !ready}
            onClick={() => {
              if (!blocked && ready) apply(candidate(), item.title);
            }}
          >
            <ArrowDownToLine size={16} aria-hidden="true" />
            {tr("현재 작업에 적용")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
