import { Redo2, RotateCcw, Undo2 } from "lucide-react";
import { useRef, useState } from "react";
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
import { useMock } from "../../state";
import { GraphicCanvas } from "../graphic-editor/GraphicCanvas";
import { GraphicInputForm } from "../graphic-editor/GraphicFields";
import { GraphicProperties } from "../graphic-editor/GraphicProperties";
import {
  type GraphicDocument,
  type GraphicElement,
  patchElements,
  selectionIds,
} from "../graphic-editor/graphic-document";
import {
  adjustUsage,
  applyUsageSession,
  canDesignUsage,
  canInputUsage,
  changedUsages,
  createUsageSession,
  inputValue,
  propertyAllowed,
  resetUsage,
  resumeUsageDesign,
  same,
  setUsageInput,
  type UsageEntry,
  type UsageSession,
  usageBase,
  usageContent,
  usageDocument,
} from "../graphic-editor/graphic-usage";
import { useGraphicEffects } from "../graphic-editor/useGraphicEffects";
import { useGraphicPaint } from "../graphic-editor/useGraphicPaint";
import { type Cue, usePrograms } from "../program/program-data";
import { useCueEditing } from "./CueEditing";
import "./cue-item-editor.css";

type Edit = {
  session: UsageSession;
  past: UsageEntry[][];
  future: UsageEntry[][];
  batch: string;
  carried?: Record<
    string,
    Pick<UsageEntry, "headline" | "image" | "imageSource">
  >;
};
const sessions = new Map<string, Edit>();
export const hasCueUsageDraft = (prefix: string) =>
  [...sessions].some(
    ([key, edit]) =>
      key.startsWith(`${prefix}:`) && changedUsages(edit.session).length > 0,
  );
export function CueItemEditor({
  cue,
  entry,
  draftEntry,
  onApplied,
  delivery,
}: {
  cue: Cue;
  entry: UsageEntry;
  draftEntry: UsageEntry;
  onApplied: (entries: UsageEntry[]) => void;
  delivery?: {
    id: string;
    section?: boolean;
    source?: UsageSession;
    onSubmit: (session: UsageSession) => boolean;
    validate: (session: UsageSession) => void;
  };
}) {
  useLocale();
  const { person, workspace } = useMock();
  const key = `${workspace.id}:${person.id}:${cue.id}:${delivery?.id ?? entry.sectionId ?? "root"}`;
  const [open, setOpen] = useState(false),
    [edit, setEdit] = useState<Edit | null>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (value) {
          const previous = sessions.get(key);
          let next: Edit =
            previous && (delivery || changedUsages(previous.session).length)
              ? previous
              : {
                  session: delivery?.source
                    ? structuredClone(delivery.source)
                    : delivery && !delivery.section
                      ? {
                          ...createUsageSession(cue, entry.id),
                          baseline: [structuredClone(entry)],
                          drafts: [structuredClone(entry)],
                        }
                      : createUsageSession(cue, entry.id),
                  past: [],
                  future: [],
                  batch: "",
                };
          if (delivery)
            next = {
              ...next,
              session: resumeUsageDesign(cue, next.session),
              past: next.past.map(
                (drafts) =>
                  resumeUsageDesign(cue, { ...next.session, drafts }).drafts,
              ),
              future: next.future.map(
                (drafts) =>
                  resumeUsageDesign(cue, { ...next.session, drafts }).drafts,
              ),
            };
          const seen = next.carried?.[entry.id] ?? entry;
          if (
            canInputUsage(person) &&
            !same(usageContent(entry), usageContent(draftEntry))
          ) {
            next.session = {
              ...next.session,
              drafts: next.session.drafts.map((e) =>
                e.id === entry.id
                  ? {
                      ...e,
                      ...Object.fromEntries(
                        (["headline", "image", "imageSource"] as const)
                          .filter((key) => !same(seen[key], draftEntry[key]))
                          .map((key) => [key, draftEntry[key]]),
                      ),
                    }
                  : e,
              ),
            };
          }
          next = {
            ...next,
            carried: {
              ...next.carried,
              [entry.id]: {
                headline: draftEntry.headline,
                image: draftEntry.image,
                imageSource: draftEntry.imageSource,
              },
            },
          };
          sessions.set(key, next);
          setEdit(next);
        }
        setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button
          variant="quiet"
          className="ui-tonal-action"
          data-cue-item-trigger={entry.id}
        >
          {delivery
            ? tr("결과 편집·제출")
            : !cue.archivedAt &&
                (canDesignUsage(person) || canInputUsage(person))
              ? tr("이번만 편집")
              : tr("항목 디자인 보기")}
        </Button>
      </DialogTrigger>
      {edit && (
        <EditorBody
          key={`${key}:${open}`}
          cue={cue}
          initialId={entry.id}
          edit={edit}
          delivery={delivery}
          onEdit={(next) => {
            sessions.set(key, next);
            setEdit(next);
          }}
          onApplied={(entries) => {
            sessions.delete(key);
            onApplied(entries);
            setOpen(false);
            requestAnimationFrame(() =>
              document
                .querySelector<HTMLButtonElement>(
                  `[data-cue-item-trigger="${CSS.escape(entry.id)}"]`,
                )
                ?.focus({ preventScroll: true }),
            );
          }}
          close={() => setOpen(false)}
        />
      )}
    </Dialog>
  );
}
function EditorBody({
  cue,
  initialId,
  edit,
  onEdit,
  onApplied,
  close,
  delivery,
}: {
  cue: Cue;
  initialId: string;
  edit: Edit;
  onEdit: (edit: Edit) => void;
  onApplied: (entries: UsageEntry[]) => void;
  close: () => void;
  delivery?: {
    id: string;
    section?: boolean;
    onSubmit: (session: UsageSession) => boolean;
    validate: (session: UsageSession) => void;
  };
}) {
  useLocale();
  const { data } = usePrograms();
  const { person } = useMock();
  const { commit } = useCueEditing();
  const [active, setActive] = useState(initialId),
    [selected, setSelected] = useState<string[]>([]),
    [panel, setPanel] = useState("canvas"),
    [error, setError] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const entry =
    edit.session.drafts.find((e) => e.id === active) ?? edit.session.drafts[0];
  const editable =
    !cue.archivedAt && (canDesignUsage(person) || canInputUsage(person));
  const design = editable && canDesignUsage(person),
    content = editable && canInputUsage(person) && !delivery;
  const changed = changedUsages(edit.session);
  let base: GraphicDocument | undefined,
    doc: GraphicDocument | undefined,
    loadError = "";
  try {
    if (entry) {
      base = usageBase(data, entry);
      doc = usageDocument(data, entry);
    }
  } catch (cause) {
    loadError =
      cause instanceof Error ? cause.message : "게시본을 찾을 수 없습니다.";
  }
  const nodes = doc?.elements.filter((n) => selected.includes(n.id)) ?? [];
  const paint = useGraphicPaint(
    doc,
    selected,
    `${entry?.id}:${panel}`,
    editable &&
      !!base &&
      nodes.every((n) => propertyAllowed(person, base, n.id, "fill")),
  );
  const effects = useGraphicEffects(
    doc,
    selected,
    `${entry?.id}:${panel}`,
    editable && !!base,
    (key) =>
      !!base && nodes.every((n) => propertyAllowed(person, base, n.id, key)),
  );
  const previewDocument =
    (effects.draft ? effects.document : paint.document) ?? doc;
  let conflict = "";
  try {
    if (editable) {
      if (delivery) delivery.validate(edit.session);
      else applyUsageSession(data, cue, edit.session, person);
    }
  } catch (cause) {
    conflict = cause instanceof Error ? cause.message : "적용할 수 없습니다.";
  }
  const endBatch = () => {
    if (edit.batch) onEdit({ ...edit, batch: "" });
  };
  const change = (next: UsageEntry, batch = "") => {
    if (!editable || !entry || same(usageContent(next), usageContent(entry)))
      return;
    const group = batch ? `${entry.id}:${batch}` : "";
    onEdit({
      ...edit,
      session: {
        ...edit.session,
        drafts: edit.session.drafts.map((e) => (e.id === next.id ? next : e)),
      },
      past:
        group && group === edit.batch
          ? edit.past
          : [...edit.past.slice(-39), edit.session.drafts],
      future: [],
      batch: group,
    });
    setError("");
  };
  const travel = (redo = false) => {
    const next = redo ? edit.future[0] : edit.past.at(-1);
    if (!next || !editable) return;
    onEdit({
      ...edit,
      session: { ...edit.session, drafts: next },
      past: redo ? [...edit.past, edit.session.drafts] : edit.past.slice(0, -1),
      future: redo
        ? edit.future.slice(1)
        : [edit.session.drafts, ...edit.future],
      batch: "",
    });
    setError("");
  };
  const changeDoc = (next: GraphicDocument, batch = "") => {
    if (!base || !entry) return;
    try {
      change(adjustUsage(base, entry, next, person), batch);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "보정할 수 없습니다.");
    }
  };
  const choose = (ids: string[]) => {
    endBatch();
    setSelected(ids);
  };
  return (
    <DialogContent
      ref={root}
      className="cue-item-dialog"
      showCloseButton={false}
      onEscapeKeyDown={(event) => {
        if (
          root.current?.querySelector('[data-interacting="true"]') ||
          (event as KeyboardEvent).isComposing
        )
          event.preventDefault();
      }}
      onKeyDown={(event) => {
        // Portalled nested image/grid dialogs own their keyboard events.
        if (
          !(event.target instanceof HTMLElement) ||
          event.target.closest('[data-slot="dialog-content"]') !==
            event.currentTarget
        )
          return;
        if (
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
          design &&
          doc &&
          selected.length &&
          ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(
            event.key,
          )
        ) {
          event.preventDefault();
          event.stopPropagation();
          const step = event.shiftKey ? 10 : 1;
          changeDoc(
            patchElements(doc, selected, (n) => ({
              x:
                n.x +
                (event.key === "ArrowRight"
                  ? step
                  : event.key === "ArrowLeft"
                    ? -step
                    : 0),
              y:
                n.y +
                (event.key === "ArrowDown"
                  ? step
                  : event.key === "ArrowUp"
                    ? -step
                    : 0),
            })),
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
            "{{value0}} ·{{value1}}{{value2}}{{value3}}· 현재 항목에 적용된 게시본 기준",
            {
              value0: cue.title,
              value1: " ",
              value2:
                cue.sections?.find((s) => s.id === edit.session.sectionId)
                  ?.title ?? tr("섹션 미지정"),
              value3: " ",
            },
          )}
        </DialogDescription>
      </DialogHeader>
      <div className="cue-item-actions">
        <div>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("이번 편집 되돌리기")}
            disabled={!editable || !edit.past.length}
            onClick={() => travel()}
          >
            <Undo2 size={16} />
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={tr("이번 편집 다시 실행")}
            disabled={!editable || !edit.future.length}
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
        <Button variant="outline" onClick={close}>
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
            {edit.session.drafts.map((item, index) => (
              <button
                type="button"
                key={item.id}
                aria-label={tr("편집 항목 {{value0}}: {{value1}}", {
                  value0: index + 1,
                  value1: item.headline || tr("문구 미입력"),
                })}
                aria-pressed={entry?.id === item.id}
                onClick={() => {
                  endBatch();
                  setActive(item.id);
                  setSelected([]);
                  setError("");
                }}
              >
                <span>
                  {index + 1}. {item.headline || tr("문구 미입력")}
                </span>
                {changed.some((e) => e.id === item.id) && (
                  <small>{tr("변경")}</small>
                )}
              </button>
            ))}
          </div>
          <h3>{tr("레이어")}</h3>
          {[...(doc?.elements ?? [])].reverse().map((node) => (
            <button
              type="button"
              className="cue-item-layer"
              key={node.id}
              aria-label={tr("레이어 선택: {{value0}}", { value0: node.name })}
              aria-pressed={selected.includes(node.id)}
              onClick={(event) => {
                if (!doc) return;
                const ids = selectionIds(doc, node.id, true);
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
          {entry && doc && base ? (
            <>
              <GraphicCanvas
                key={entry.id}
                document={previewDocument ?? doc}
                effects={effects}
                paint={paint}
                title={entry.headline || tr("이번 그래픽")}
                selected={selected}
                editable={design}
                textEditable={false}
                onSelect={choose}
                onChange={(value) => changeDoc(value)}
                grids={data.grids}
              />
              <GraphicInputForm
                doc={base}
                disabled={!content}
                values={Object.fromEntries(
                  (base.fields ?? []).map((field) => [
                    field.id,
                    inputValue(base, entry, field),
                  ]),
                )}
                onChange={(field, value) =>
                  change(
                    setUsageInput(entry, field, value),
                    `field:${field.id}`,
                  )
                }
              />
            </>
          ) : (
            <p role="alert">{loadError || tr("편집할 그래픽이 없습니다.")}</p>
          )}
        </div>
        <aside
          className="cue-item-properties"
          aria-label={tr("이번 항목 속성")}
        >
          {doc && base && entry && (
            <>
              <GraphicProperties
                effects={effects}
                paint={paint}
                itemMode
                doc={doc}
                previewDocument={previewDocument ?? doc}
                selected={nodes}
                title={entry.headline}
                editable={editable}
                allowedProperty={(key) =>
                  nodes.every((node) =>
                    propertyAllowed(person, base, node.id, key),
                  )
                }
                onPatch={(patch: Partial<GraphicElement>, batch) =>
                  changeDoc(patchElements(doc, selected, patch), batch)
                }
                onDocument={() => undefined}
                onTitle={() => undefined}
                onImage={() => undefined}
                endBatch={endBatch}
              />
              <div className="cue-item-reset">
                <p>
                  {tr("게시 r{{value0}} · 보정{{value1}}{{value2}}개 요소", {
                    value0: entry.ref.revision,
                    value1: " ",
                    value2: Object.keys(entry.adjustments ?? {}).length,
                  })}
                </p>
                <Button
                  variant="quiet"
                  className="ui-tonal-action"
                  disabled={
                    !editable ||
                    same(
                      entry.adjustments ?? {},
                      resetUsage(base, entry, person).adjustments,
                    )
                  }
                  onClick={() => change(resetUsage(base, entry, person))}
                >
                  <RotateCcw size={14} />
                  {design ? tr("디자인 초기화") : tr("허용된 보정 초기화")}
                </Button>
                <small>{tr("방송 문구와 사진은 유지합니다.")}</small>
              </div>
            </>
          )}
        </aside>
      </div>
      <footer className="cue-item-footer">
        <div>
          {(error || conflict) && <p role="alert">{error || conflict}</p>}
          {(conflict || (editable && changed.length > 0)) && (
            <Button
              variant="quiet"
              onClick={() => {
                onEdit({
                  session:
                    delivery && !delivery.section
                      ? {
                          ...createUsageSession(cue, initialId),
                          baseline: [
                            structuredClone(
                              cue.entries.find(
                                (e) => e.id === initialId,
                              ) as UsageEntry,
                            ),
                          ],
                          drafts: [
                            structuredClone(
                              cue.entries.find(
                                (e) => e.id === initialId,
                              ) as UsageEntry,
                            ),
                          ],
                        }
                      : createUsageSession(cue, initialId),
                  past: [],
                  future: [],
                  batch: "",
                });
                setError("");
              }}
            >
              {conflict ? tr("초안 버리고 다시 시작") : tr("초안 버리기")}
            </Button>
          )}
        </div>
        <Button
          disabled={
            !editable ||
            (!delivery && !changed.length) ||
            !!conflict ||
            !!loadError
          }
          onClick={() => {
            try {
              if (delivery) {
                if (delivery.onSubmit(edit.session)) onApplied([]);
                return;
              }
              const entries = applyUsageSession(
                data,
                cue,
                edit.session,
                person,
              );
              if (commit({ type: "usage", id: active, session: edit.session }))
                onApplied(
                  entries.filter((e) =>
                    changed.some((change) => change.id === e.id),
                  ),
                );
            } catch (cause) {
              setError(
                cause instanceof Error ? cause.message : "적용하지 못했습니다.",
              );
            }
          }}
        >
          {delivery
            ? tr("확인 요청")
            : changed.length > 1
              ? tr("변경한 {{value0}}개 적용", { value0: changed.length })
              : tr("이번 항목에 적용")}
        </Button>
      </footer>
    </DialogContent>
  );
}
