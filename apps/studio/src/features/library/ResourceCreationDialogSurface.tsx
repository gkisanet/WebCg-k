import type { ProgramSlotField } from "@webcg/contracts";
import {
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { type GridPreset, gridPresets } from "../grid/grid-model";

export type CreationDraft = {
  name: string;
  program: string;
  theme: string;
  slot: string;
  size: string;
  preset: GridPreset;
};
export type CreationProgram = {
  id: string;
  title: string;
  slots: { id: string; name: string; fields?: ProgramSlotField[] }[];
};
export type CreationTheme = { id: string; programId: string; name: string };
const sameDraft = (a: CreationDraft, b: CreationDraft) =>
  a.name === b.name &&
  a.program === b.program &&
  a.theme === b.theme &&
  a.slot === b.slot &&
  a.size === b.size &&
  a.preset === b.preset;

/** Cache only creation input; server/API state belongs to the adapter. */
export class ResourceCreationDraftStore {
  private drafts = new Map<string, CreationDraft>();
  private pending = new Map<string, Promise<void>>();
  private listeners = new Set<() => void>();
  get(key: string) {
    const saved = this.drafts.get(key);
    return saved ? { ...saved } : undefined;
  }
  set(key: string, draft: CreationDraft) {
    this.drafts.set(key, { ...draft });
  }
  busy(key: string) {
    return this.pending.has(key);
  }
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private notify() {
    for (const listener of this.listeners) listener();
  }
  submit(
    key: string,
    draft: CreationDraft,
    create: (next: Readonly<CreationDraft>) => void | Promise<void>,
  ) {
    const pending = this.pending.get(key);
    if (pending) return pending;
    const snapshot = Object.freeze({ ...draft });
    this.set(key, snapshot);
    const result = Promise.resolve()
      .then(() => create(snapshot))
      .then(() => {
        const current = this.drafts.get(key);
        if (current && sameDraft(current, snapshot)) this.drafts.delete(key);
      })
      .finally(() => {
        this.pending.delete(key);
        this.notify();
      });
    this.pending.set(key, result);
    this.notify();
    return result;
  }
}
const creationDrafts = new ResourceCreationDraftStore();

export type ResourceCreationDialogSurfaceProps = {
  kind: "graphic" | "grid" | "html";
  draftKey: string;
  programs: CreationProgram[];
  themes: CreationTheme[];
  programId?: string;
  themeId?: string;
  slotId?: string;
  close: () => void;
  onCreate: (next: Readonly<CreationDraft>) => void | Promise<void>;
  disabled?: boolean;
  recovery?: { label: string; busy: boolean; onRecover: () => Promise<void> };
  /** Adapter-provided feedback only; no reference/product success is fabricated here. */
  status?: ReactNode;
  error?: ReactNode;
  onCreateError?: (error: unknown, snapshot: Readonly<CreationDraft>) => void;
};

export function ResourceCreationDialogSurface(
  props: ResourceCreationDialogSurfaceProps,
) {
  useLocale();
  return <CreationForm key={props.draftKey} {...props} />;
}
function CreationForm({
  kind,
  draftKey,
  programs,
  themes,
  programId = "",
  themeId = "",
  slotId = "",
  close,
  onCreate,
  disabled = false,
  recovery,
  status,
  error,
  onCreateError,
}: ResourceCreationDialogSurfaceProps) {
  useLocale();
  const opener = useRef(
    typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  const saved = creationDrafts.get(draftKey);
  const [name, setName] = useState(saved?.name ?? "");
  const [program, setProgram] = useState(
    saved?.program ??
      (programs.some((p) => p.id === programId) ? programId : ""),
  );
  const [theme, setTheme] = useState(
    saved?.theme ??
      (themes.some((t) => t.id === themeId && t.programId === program)
        ? themeId
        : ""),
  );
  const [slot, setSlot] = useState(saved?.slot ?? slotId);
  const [size, setSize] = useState(saved?.size ?? "1920x1080");
  const [preset, setPreset] = useState<GridPreset>(saved?.preset ?? "columns");
  useEffect(() => {
    creationDrafts.set(draftKey, { name, program, theme, slot, size, preset });
  }, [draftKey, name, program, theme, slot, size, preset]);
  const graphic = kind === "graphic";
  const label = graphic ? "그래픽" : kind === "html" ? "HTML 그래픽" : "그리드";
  const target = programs.find((p) => p.id === program);
  const invalid =
    !name.trim() ||
    (graphic && !!theme && !target?.slots.some((s) => s.id === slot));
  const busy = useSyncExternalStore(
    creationDrafts.subscribe,
    () => creationDrafts.busy(draftKey),
    () => false,
  );
  const blocked = disabled || busy || !!recovery;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy && !recovery) close();
      }}
    >
      <DialogContent
        className="resource-create-dialog"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (opener.current?.isConnected)
            opener.current.focus({ preventScroll: true });
        }}
      >
        <DialogHeader>
          <DialogTitle>{tr("새 {{value0}}", { value0: label })}</DialogTitle>
          <DialogDescription>
            {graphic
              ? tr("프로그램과 디자인 테마를 지정하고 작업을 시작합니다.")
              : kind === "html"
                ? tr("제작 영역을 선택하고 대화로 그래픽을 다듬습니다.")
                : tr("방송 화면의 배치를 도울 그리드 가이드를 만듭니다.")}
          </DialogDescription>
        </DialogHeader>
        <form
          className="resource-create-form"
          onSubmit={async (event) => {
            event.preventDefault();
            if (invalid || blocked) return;
            const snapshot = Object.freeze({
              name,
              program,
              theme,
              slot,
              size,
              preset,
            });
            try {
              await creationDrafts.submit(draftKey, snapshot, onCreate);
            } catch (error) {
              onCreateError?.(error, snapshot);
            }
          }}
        >
          <label htmlFor="create-resource-name">
            {tr("{{value0}} 이름", { value0: label })}
          </label>
          <Input
            id="create-resource-name"
            value={name}
            maxLength={160}
            onChange={(e) => setName(e.target.value)}
            required
            disabled={blocked}
            placeholder={
              graphic
                ? tr("예: 가을 개편 · 헤드라인")
                : tr("예: 인터뷰 화면 가이드")
            }
          />
          <label htmlFor="create-resource-program">{tr("프로그램")}</label>
          <select
            id="create-resource-program"
            value={program}
            disabled={blocked}
            onChange={(e) => {
              setProgram(e.target.value);
              setTheme("");
              setSlot("");
            }}
          >
            <option value="">
              {kind === "html"
                ? tr("공용 · 모든 프로그램에서 사용")
                : tr("미지정 · 공용 {{value0}}", { value0: label })}
            </option>
            {programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
          {kind === "grid" && (
            <>
              <label htmlFor="create-grid-size">{tr("화면 크기")}</label>
              <select
                id="create-grid-size"
                value={size}
                disabled={blocked}
                onChange={(event) => setSize(event.target.value)}
              >
                <option value="1920x1080">
                  {tr("1920 × 1080 · 가로 FHD")}
                </option>
                <option value="3840x2160">
                  {tr("3840 × 2160 · 가로 UHD")}
                </option>
                <option value="1080x1920">{tr("1080 × 1920 · 세로")}</option>
              </select>
              <label htmlFor="create-grid-preset">{tr("기본 분할")}</label>
              <select
                id="create-grid-preset"
                value={preset}
                disabled={blocked}
                onChange={(event) =>
                  setPreset(event.target.value as GridPreset)
                }
              >
                {gridPresets.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </>
          )}
          {graphic ? (
            <>
              <label htmlFor="create-resource-theme">
                {tr("디자인 테마 (선택)")}
              </label>
              <select
                id="create-resource-theme"
                value={theme}
                disabled={!program || blocked}
                onChange={(e) => setTheme(e.target.value)}
              >
                <option value="">{tr("테마 없이 만들기")}</option>
                {themes
                  .filter((t) => t.programId === program)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
              </select>
              {theme && (
                <>
                  <label htmlFor="create-resource-slot">
                    {tr("그래픽 용도")}
                  </label>
                  <select
                    id="create-resource-slot"
                    value={slot}
                    disabled={blocked}
                    onChange={(e) => setSlot(e.target.value)}
                    required
                  >
                    <option value="">{tr("용도 선택")}</option>
                    {target?.slots.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <p>
                    {tr(
                      "선택한 용도의 테마 초안에 연결합니다. 기존 연결이 있으면 새 그래픽으로 바꿉니다.",
                    )}
                  </p>
                </>
              )}
            </>
          ) : null}
          <p className="resource-create-hint">
            {tr(
              "취소하거나 바깥을 누르면 닫힙니다. 입력한 내용은 다시 열 때 이어 쓸 수 있습니다.",
            )}
          </p>
          {status}
          {typeof error === "string" ? tr(error) : error}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={busy || !!recovery}
              onClick={close}
            >
              {tr("취소")}
            </Button>
            <Button
              type={recovery ? "button" : "submit"}
              disabled={
                recovery ? recovery.busy || disabled : invalid || blocked
              }
              onClick={
                recovery
                  ? () =>
                      void creationDrafts
                        .submit(
                          draftKey,
                          { name, program, theme, slot, size, preset },
                          recovery.onRecover,
                        )
                        .catch((reason) =>
                          onCreateError?.(reason, {
                            name,
                            program,
                            theme,
                            slot,
                            size,
                            preset,
                          }),
                        )
                  : undefined
              }
            >
              {recovery?.label ?? tr("{{value0}} 만들기", { value0: label })}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
