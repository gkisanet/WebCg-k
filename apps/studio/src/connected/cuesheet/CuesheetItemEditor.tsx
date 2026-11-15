import {
  canonicalJson,
  type GraphicPublication,
  type GraphicUsage,
  staticEditorProperties,
} from "@webcg/contracts";
import { Redo2, RotateCcw, Undo2 } from "lucide-react";
import { useRef, useState } from "react";
import { UsagePreview } from "../../components/UsagePreview";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { GraphicCanvas } from "../../features/graphic-editor/GraphicCanvas";
import { GraphicImageSourceProvider } from "../../features/graphic-editor/GraphicImageSource";
import { GraphicProperties } from "../../features/graphic-editor/GraphicProperties";
import {
  type GraphicDocument,
  type GraphicElement,
  patchElements,
  selectionIds,
} from "../../features/graphic-editor/graphic-document";
import { GraphicFontProvider } from "../../features/graphic-editor/graphic-font-context";
import { useGraphicEffects } from "../../features/graphic-editor/useGraphicEffects";
import { useGraphicPaint } from "../../features/graphic-editor/useGraphicPaint";
import { tr, useLocale } from "../../i18n";
import type { CuesheetRecord, GraphicApi } from "../../services/api";
import { useItemPreview } from "../../services/useItemPreview";
import { useGraphicFonts } from "../graphic-editor/useGraphicFonts";
import { useGraphicWorkbenchResources } from "../graphic-editor/useGraphicWorkbenchResources";
import { CuesheetImageField } from "./CuesheetImageField";
import { CuesheetNativeAdjustments } from "./CuesheetNativeAdjustments";
import {
  editorAdjustedUsage,
  editorAdjustmentAllowed,
  editorAdjustmentFontOptions,
  editorAdjustmentModel,
  editorAdjustmentPatch,
  editorAdjustmentReset,
} from "./cuesheet-editor-adjustments";
import {
  changedItemUsages,
  changeItemSession,
  createItemEditorSession,
  type ItemEditorSession,
  travelItemSession,
} from "./cuesheet-item-session";
import { cuePreviewScope } from "./cuesheet-preview";
import "../../features/cuesheet/cue-item-editor.css";

type Props = {
  api: GraphicApi;
  record: CuesheetRecord;
  item: GraphicUsage;
  items: GraphicUsage[];
  publications: Map<string, GraphicPublication>;
  disabled: boolean;
  session?: ItemEditorSession;
  onSession: (session: ItemEditorSession | null) => void;
  apply: (session: ItemEditorSession) => void;
  delivery?: {
    createSession: () => ItemEditorSession;
    submit: (session: ItemEditorSession) => Promise<boolean>;
    recover: () => Promise<boolean>;
    pending: boolean;
    busy: boolean;
    recoveryLabel: string;
  };
};
const pubKey = (item: GraphicUsage) =>
  `${item.instance.definitionRef.id}@${item.instance.definitionRef.revision}`;
export function CuesheetItemEditor(props: Props) {
  useLocale();
  const [open, setOpen] = useState(false);
  const managedFonts = useGraphicFonts(props.api, open ? "workspace" : null);
  const [openError, setOpenError] = useState("");
  const edit = props.session;
  const available = props.api.allowed();
  return (
    <div className="connected-cue-adjust-trigger">
      <Dialog
        open={open && available}
        onOpenChange={(value) => {
          if (!value && props.delivery?.pending) return;
          try {
            if (
              value &&
              (!edit || (!props.delivery && !changedItemUsages(edit).length))
            )
              props.onSession(
                props.delivery?.createSession() ??
                  createItemEditorSession(
                    props.record,
                    props.items,
                    props.item.id,
                  ),
              );
            setOpenError("");
          } catch {
            setOpenError(
              "기존 미저장 입력의 저장 기준이 바뀌었습니다. 입력을 저장하거나 최신 저장본과 비교한 뒤 다시 열어주세요.",
            );
            return;
          }
          setOpen(value);
        }}
      >
        <DialogTrigger asChild>
          <Button type="button" variant="outline">
            {props.delivery ? tr("디자인 결과 편집") : tr("이번만 편집")}
          </Button>
        </DialogTrigger>
        {open && available && edit && (
          <GraphicFontProvider families={managedFonts.families}>
            {managedFonts.error && <p role="alert">{managedFonts.error}</p>}
            <GraphicImageSourceProvider api={props.api}>
              <Editor {...props} session={edit} close={() => setOpen(false)} />
            </GraphicImageSourceProvider>
          </GraphicFontProvider>
        )}
      </Dialog>
      {openError && <p role="alert">{openError}</p>}
    </div>
  );
}
function Editor({
  api,
  record,
  item: initial,
  items,
  publications,
  disabled,
  session,
  onSession,
  apply,
  close,
  delivery,
}: Props & { session: ItemEditorSession; close: () => void }) {
  useLocale();
  const library = useGraphicWorkbenchResources(api, "workspace", {
    images: false,
  });
  const [active, setActive] = useState(initial.id),
    [selected, setSelected] = useState<string[]>([]),
    [panel, setPanel] = useState("canvas"),
    [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const [nativeErrors, setNativeErrors] = useState<Record<string, string>>({});
  const [nativeEpoch, setNativeEpoch] = useState(0);
  const clearNativeInputs = () => {
    setNativeErrors({});
    setNativeEpoch((value) => value + 1);
  };
  const item =
    session.drafts.find((value) => value.id === active) ??
    session.drafts[0] ??
    initial;
  const publication = publications.get(pubKey(item));
  const preview = useItemPreview(api, publication, item);
  const model = publication
    ? editorAdjustmentModel(publication, item, preview.dataAssets)
    : { document: null, targets: [], error: "게시본을 불러오는 중…" };
  const doc = model.document;
  const editable = !disabled && api.allowed("cuesheet.edit");
  const allowed = (property: Parameters<typeof editorAdjustmentAllowed>[2]) =>
    !!doc && editorAdjustmentAllowed(model, selected, property);
  const paint = useGraphicPaint(
    doc ?? undefined,
    selected,
    item.id,
    editable && allowed("fill"),
  );
  const effects = useGraphicEffects(
    paint.document,
    selected,
    item.id,
    editable,
    allowed,
  );
  const previewDocument = effects.document ?? doc;
  const changed = changedItemUsages(session);
  const nodes =
    doc?.elements.filter((node) => selected.includes(node.id)) ?? [];
  const change = (next: GraphicUsage, batch = "") => {
    if (!editable) return;
    onSession(changeItemSession(session, next, batch));
    setError("");
  };
  const endBatch = () => {
    if (session.batch) onSession({ ...session, batch: "" });
  };
  const guarded = (work: () => void) => {
    try {
      work();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "보정값을 확인하세요.");
    }
  };
  const fromDocument = (next: GraphicDocument) => {
    if (!doc || !publication) return item;
    let value = item;
    for (const node of next.elements) {
      const before = doc.elements.find((old) => old.id === node.id);
      if (!before) throw Error("게시본의 레이어 구조는 변경할 수 없습니다.");
      const patch = Object.fromEntries(
        staticEditorProperties
          .filter(
            (key) => canonicalJson(node[key]) !== canonicalJson(before[key]),
          )
          .map((key) => [key, node[key]]),
      );
      if (Object.keys(patch).length)
        value = editorAdjustedUsage(
          value,
          editorAdjustmentPatch(publication, value, [node.id], patch),
        );
    }
    return value;
  };
  const patch = (value: Partial<GraphicElement>, batch = "") =>
    guarded(() => {
      if (publication && editable)
        change(
          editorAdjustedUsage(
            item,
            editorAdjustmentPatch(publication, item, selected, value),
          ),
          batch,
        );
    });
  const travel = (redo = false) => {
    if (editable) {
      onSession(travelItemSession(session, redo));
      clearNativeInputs();
      paint.cancel();
      effects.cancel();
      setError("");
    }
  };
  const choose = (ids: string[]) => {
    endBatch();
    clearNativeInputs();
    setSelected(ids);
    setError("");
  };
  const labelOf = (id: string) =>
    publication?.elementMetadata.find((node) => node.nodeId === id)?.label ??
    id;
  const fields =
    publication?.definition.base.fields.filter(
      (field) => field.type === "string" || field.type === "image",
    ) ?? [];
  const nativeNodes =
    publication?.definition.exposedProperties.map((target) => target.nodeId) ??
    [];
  const layers =
    doc?.elements
      .map((node) => ({ id: node.id, name: node.name, locked: node.locked }))
      .reverse() ??
    [...new Set(nativeNodes)].map((id) => ({
      id,
      name: labelOf(id),
      locked: publication?.elementMetadata.find((node) => node.nodeId === id)
        ?.locked,
    }));
  const artwork = (document: GraphicDocument) => {
    let usage = item;
    try {
      usage = fromDocument(document);
    } catch {
      /* Pending values have not entered session history. */
    }
    return (
      <UsagePreview
        api={api}
        blocks={[{ id: item.id, usage }]}
        publications={publications}
        label={tr("보정 그래픽 미리보기")}
      />
    );
  };
  return (
    <DialogContent
      ref={root}
      className="cue-item-dialog"
      showCloseButton={false}
      onEscapeKeyDown={(event) => {
        if (
          delivery?.pending ||
          root.current?.querySelector('[data-interacting="true"]') ||
          (event as KeyboardEvent).isComposing
        )
          event.preventDefault();
      }}
      onInteractOutside={(event) => {
        if (delivery?.pending) event.preventDefault();
      }}
      onKeyDown={(event) => {
        if (
          !(event.target instanceof HTMLElement) ||
          event.target.closest('[data-slot="dialog-content"]') !==
            event.currentTarget ||
          event.nativeEvent.isComposing ||
          event.target.closest("input,textarea,select")
        )
          return;
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key.toLowerCase() === "z"
        ) {
          event.preventDefault();
          event.stopPropagation();
          travel(event.shiftKey);
        }
        if (
          editable &&
          doc &&
          selected.length &&
          ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
            event.key,
          )
        ) {
          event.preventDefault();
          event.stopPropagation();
          const step = event.shiftKey ? 10 : 1;
          const horizontal =
            event.key === "ArrowLeft" || event.key === "ArrowRight";
          if (!allowed(horizontal ? "x" : "y")) return;
          guarded(() =>
            change(
              fromDocument(
                patchElements(doc, selected, (node) =>
                  horizontal
                    ? {
                        x: node.x + (event.key === "ArrowRight" ? step : -step),
                      }
                    : {
                        y: node.y + (event.key === "ArrowDown" ? step : -step),
                      },
                ),
              ),
            ),
          );
        }
      }}
    >
      <DialogHeader>
        <DialogTitle>
          {delivery ? tr("디자인 결과 편집") : tr("이번만 편집")}
        </DialogTitle>
        <DialogDescription>
          {tr(
            "{{value0}} · 현재 항목에 적용된 게시본 기준 · 공개된 속성만 보정{{value1}}",
            {
              value0: record.cuesheet.title,
              value1:
                delivery &&
                " · 방송 문구·사진은 현재 큐시트 값을 표시하며 결과 제출로 변경하지 않습니다.",
            },
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="cue-item-actions">
        <div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={tr("이번 편집 되돌리기")}
            disabled={!editable || !session.past.length}
            onClick={() => travel()}
          >
            <Undo2 size={16} />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={tr("이번 편집 다시 실행")}
            disabled={!editable || !session.future.length}
            onClick={() => travel(true)}
          >
            <Redo2 size={16} />
          </Button>
          <span>
            {tr("{{value0}}개 변경 · 닫으면 초안 보관", {
              value0: changed.length,
            })}
          </span>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={delivery?.pending}
          onClick={close}
        >
          {tr("닫기")}
        </Button>
      </div>
      <nav className="cue-item-mobile" aria-label={tr("이번 편집 패널")}>
        {[
          {
            id: "layers",
            get label() {
              return tr("항목·레이어");
            },
          },
          {
            id: "canvas",
            get label() {
              return tr("캔버스·입력");
            },
          },
          {
            id: "properties",
            get label() {
              return tr("속성");
            },
          },
        ].map((tab) => (
          <Button
            type="button"
            key={tab.id}
            variant={panel === tab.id ? "secondary" : "ghost"}
            onClick={() => setPanel(tab.id)}
          >
            {tr(tab.label)}
          </Button>
        ))}
      </nav>
      <div className="cue-item-layout" data-panel={panel}>
        <aside className="cue-item-layers" aria-label={tr("섹션 편집 항목")}>
          <h3>{tr("이 섹션의 그래픽")}</h3>
          <div className="cue-item-list">
            {session.drafts.map((value, index) => (
              <button
                type="button"
                key={value.id}
                aria-label={tr("편집 항목 {{value0}}: {{value1}}", {
                  value0: index + 1,
                  value1: value.title || tr("문구 미입력"),
                })}
                aria-pressed={value.id === item.id}
                onClick={() => {
                  endBatch();
                  setActive(value.id);
                  setSelected([]);
                  clearNativeInputs();
                  setError("");
                }}
              >
                <span>
                  {index + 1}. {value.title || tr("문구 미입력")}
                </span>
                {changed.some((entry) => entry.id === value.id) && (
                  <small>{tr("변경")}</small>
                )}
              </button>
            ))}
          </div>
          <h3>{tr("레이어")}</h3>
          {layers.map((node) => (
            <button
              type="button"
              key={node.id}
              className="cue-item-layer"
              aria-label={tr("레이어 선택: {{value0}}", { value0: node.name })}
              aria-pressed={selected.includes(node.id)}
              onClick={(event) => {
                const ids = doc ? selectionIds(doc, node.id, true) : [node.id];
                choose(
                  event.ctrlKey || event.metaKey || event.shiftKey
                    ? [...new Set([...selected, ...ids])]
                    : ids,
                );
              }}
            >
              {node.name}
              {node.locked ? tr(" · 잠금") : ""}
            </button>
          ))}
        </aside>
        <div className="cue-item-canvas">
          {previewDocument ? (
            <GraphicCanvas
              key={item.id}
              document={previewDocument}
              title={item.title}
              selected={selected}
              editable={
                editable && selected.length > 0 && allowed("x") && allowed("y")
              }
              textEditable={false}
              onSelect={choose}
              onChange={(next) => guarded(() => change(fromDocument(next)))}
              paint={paint}
              effects={effects}
              artwork={artwork}
              grids={library.grids}
            />
          ) : (
            <UsagePreview
              api={api}
              textUpdateScope={cuePreviewScope([{ id: item.id, usage: item }])}
              blocks={[{ id: item.id, usage: item }]}
              publications={publications}
              label={tr("보정 그래픽 미리보기")}
            />
          )}
          {model.error && <p role="alert">{model.error}</p>}
          <div className="ga-inputs">
            <h3>{tr("방송 입력")}</h3>
            <div className="ga-input-fields">
              {fields.map((field) => {
                const value = item.data.values[field.id];
                return field.type === "image" ? (
                  <CuesheetImageField
                    key={`${item.id}:${field.id}`}
                    api={api}
                    label={field.label}
                    required={field.required}
                    disabled={!editable || !!delivery}
                    source={typeof value === "object" ? value : field.default}
                    selected={Object.hasOwn(item.data.values, field.id)}
                    onChange={(value) => {
                      const entries = new Map(Object.entries(item.data.values));
                      if (value === undefined) entries.delete(field.id);
                      else entries.set(field.id, value);
                      change(
                        {
                          ...item,
                          data: {
                            ...item.data,
                            values: Object.fromEntries(entries),
                          },
                        },
                        `field:${field.id}`,
                      );
                    }}
                  />
                ) : (
                  <div
                    key={`${item.id}:${field.id}`}
                    className="ga-input-field"
                  >
                    <label>
                      {field.label}
                      {field.required ? tr(" · 필수") : ""}
                      <textarea
                        aria-label={tr("방송 문구 {{value0}}", {
                          value0: field.label,
                        })}
                        disabled={!editable || !!delivery}
                        value={
                          typeof value === "string"
                            ? value
                            : typeof field.default === "string"
                              ? field.default
                              : ""
                        }
                        onBlur={endBatch}
                        onChange={(event) =>
                          change(
                            {
                              ...item,
                              data: {
                                ...item.data,
                                values: {
                                  ...item.data.values,
                                  [field.id]: event.target.value,
                                },
                              },
                            },
                            `field:${field.id}`,
                          )
                        }
                      />
                    </label>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
        <aside
          className="cue-item-properties"
          aria-label={tr("이번 항목 속성")}
        >
          {doc && (
            <GraphicProperties
              itemMode
              doc={doc}
              selected={nodes}
              title={item.title}
              editable={editable}
              allowedProperty={allowed}
              previewDocument={previewDocument ?? doc}
              effects={effects}
              paint={paint}
              fontOptions={
                publication && selected.length === 1
                  ? editorAdjustmentFontOptions(
                      publication,
                      item,
                      selected[0] ?? "",
                    )
                  : undefined
              }
              formatFontFaces={publication?.definition.editorSource?.fonts}
              onPatch={patch}
              onDocument={() => undefined}
              onTitle={() => undefined}
              onImage={() => undefined}
              endBatch={endBatch}
            />
          )}
          {publication && selected.length === 1 && (
            <CuesheetNativeAdjustments
              key={`${item.id}:${selected[0]}:${nativeEpoch}`}
              publication={publication}
              item={item}
              nodeId={selected[0] ?? ""}
              disabled={
                !editable ||
                publication.elementMetadata.find(
                  (node) => node.nodeId === selected[0],
                )?.locked === true
              }
              invalid={(id, reason) =>
                setNativeErrors((previous) => {
                  const entries = new Map(Object.entries(previous));
                  const key = `${item.id}:${id}`;
                  if (reason) entries.set(key, reason);
                  else entries.delete(key);
                  return Object.fromEntries(entries);
                })
              }
              apply={(changes) =>
                change(editorAdjustedUsage(item, { overrides: changes }))
              }
            />
          )}
          <div className="cue-item-reset">
            <p>
              {tr("게시 r{{value0}} · 보정{{value1}}{{value2}}개 속성", {
                value0: item.instance.definitionRef.revision,
                value1: " ",
                value2:
                  Object.keys(item.instance.overrides).length +
                  Object.keys(item.instance.editorOverrides ?? {}).length,
              })}
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={
                !editable ||
                !publication ||
                !(
                  Object.keys(item.instance.overrides).length +
                  Object.keys(item.instance.editorOverrides ?? {}).length
                )
              }
              onClick={() =>
                guarded(() => {
                  if (publication)
                    change(
                      editorAdjustedUsage(
                        item,
                        editorAdjustmentReset(publication, item),
                      ),
                    );
                  clearNativeInputs();
                })
              }
            >
              <RotateCcw size={14} />
              {tr("허용된 보정 초기화")}
            </Button>
            <small>{tr("방송 문구와 사진은 유지합니다.")}</small>
          </div>
        </aside>
      </div>
      <footer className="cue-item-footer">
        <div>
          {(error || library.gridError) && (
            <p role="alert">{error || library.gridError}</p>
          )}
          {changed.length > 0 && (
            <Button
              type="button"
              variant="outline"
              disabled={!editable}
              onClick={() => {
                onSession(
                  delivery?.createSession() ??
                    createItemEditorSession(record, items, initial.id),
                );
                setError("");
                clearNativeInputs();
              }}
            >
              {tr("초안 버리기")}
            </Button>
          )}
        </div>
        <Button
          type="button"
          disabled={
            delivery?.pending
              ? delivery.busy
              : !editable ||
                (!delivery && !changed.length) ||
                Object.keys(nativeErrors).length > 0
          }
          onClick={() => {
            if (delivery) {
              void (
                delivery.pending ? delivery.recover() : delivery.submit(session)
              )
                .then((saved) => {
                  if (saved) {
                    onSession(null);
                    close();
                  }
                })
                .catch((cause) =>
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "결과를 제출하지 못했습니다.",
                  ),
                );
              return;
            }
            guarded(() => {
              apply(session);
              onSession(null);
              close();
            });
          }}
        >
          {delivery?.pending
            ? delivery.recoveryLabel
            : delivery
              ? tr("결과 제출")
              : changed.length > 1
                ? tr("변경한 {{value0}}개 적용", { value0: changed.length })
                : tr("이번 항목에 적용")}
        </Button>
      </footer>
    </DialogContent>
  );
}
