import {
  type HtmlGraphicPublication,
  isCuesheetHtml,
  type PlayoutBlock,
  type PlayoutHtmlCardStateRecord,
  type PlayoutHtmlCardStateValue,
  type PlayoutProject,
  type PlayoutUrgentPreviewRequest,
  playoutUrgentAddRequestSchema,
  playoutUrgentPreviewResponseSchema,
} from "@webcg/contracts";
import { ChevronDown, ChevronUp, Library, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../../../components/ui/button";
import { CuesheetThumbnail } from "../../../connected/cuesheet/CuesheetThumbnail";
import { tr, useLocale } from "../../../i18n";
import { type GraphicApi, messageFor } from "../../../services/api";
import { type HtmlProjectDraft, HtmlProjectFields } from "../HtmlProjectFields";
import { htmlWorkingKey, htmlWorkingUsage } from "../html-workflow";
import {
  hasConfirmedExecutionOutput,
  isRendererSilent,
} from "../output-control-state";
import { PublishedStaticLibrary } from "../UrgentGraphicDialog";
import type { usePlayoutCommand } from "../usePlayoutCommand";
import type { usePlayoutExecution } from "../usePlayoutExecution";
import "./html-card-workspace.css";

type Execution = ReturnType<typeof usePlayoutExecution>;
type Preferences = {
  order: string[];
  collapsed: string[];
  hidden: string[];
  library: boolean;
};
function readPreferences(key: string): Preferences {
  try {
    const value = JSON.parse(localStorage.getItem(key) ?? "null");
    const ids = (list: unknown) =>
      Array.isArray(list)
        ? [
            ...new Set(
              list.filter(
                (id): id is string =>
                  typeof id === "string" && id.length <= 160,
              ),
            ),
          ].slice(0, 8000)
        : [];
    return {
      order: ids(value?.order),
      collapsed: ids(value?.collapsed),
      hidden: ids(value?.hidden),
      library: value?.library !== false,
    };
  } catch {
    return { order: [], collapsed: [], hidden: [], library: true };
  }
}
type Props = {
  api: GraphicApi;
  project: PlayoutProject;
  sequenceId: string;
  execution: Execution;
  command: ReturnType<typeof usePlayoutCommand>;
  disabled: boolean;
  outputBlocked: boolean;
  hasDraft: boolean;
  hasBlockingDraft: boolean;
  previewId: string | null;
  previewReady: boolean;
  publications: Map<string, HtmlGraphicPublication>;
  drafts: Record<string, HtmlProjectDraft>;
  standbyStates?: Record<string, PlayoutHtmlCardStateRecord>;
  saveStandby?: (blockId: string, state: PlayoutHtmlCardStateValue) => void;
  resetStandby?: (blockId: string) => void;
  changeDraft: (id: string, draft: HtmlProjectDraft | null) => void;
  save: (
    sequenceId: string,
    block: PlayoutBlock,
    draft: HtmlProjectDraft["item"],
    revision: number,
  ) => void;
  remove: (sequenceId: string, id: string) => void;
  preview: (sequenceId: string, blockId: string, hide?: boolean) => void;
  refresh: () => void;
};

export function HtmlCardWorkspace(props: Props) {
  useLocale();
  const { api, project, command, disabled, hasDraft } = props;
  const storageKey = `webcg:playout:html-cards:${JSON.stringify([api.owner, api.workspace, project.id])}`;
  const [preferences, setPreferences] = useState(() =>
    readPreferences(storageKey),
  );
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState<{
    id: string;
    revision: number;
    title: string;
  } | null>(null);
  const saving =
    command.busy && command.pending?.action === "playout.urgent.add"
      ? playoutUrgentAddRequestSchema.safeParse(command.pending.body).data
      : null;
  const savingRef =
    saving?.source.kind === "html-publication" &&
    saving.placement.schedulingMode === "manual"
      ? saving.source.definitionRef
      : null;
  const loadLock = useRef(false);
  const host = useRef<HTMLDivElement>(null);
  const libraryId = useId();
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const abort = new AbortController();
    lifetime.current = abort;
    return () => abort.abort();
  }, []);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(preferences));
    } catch {
      setNotice("카드 배치는 현재 화면에서만 유지됩니다.");
    }
  }, [storageKey, preferences]);
  const entries = project.sequences.flatMap((sequence) =>
    sequence.blocks
      .filter((block) => isCuesheetHtml(block.usage))
      .map((block) => ({ sequenceId: sequence.id, block })),
  );
  const visible = entries.filter(
    ({ block }) => !preferences.hidden.includes(block.id),
  );
  // Preserve previously saved arrangements without offering reordering controls.
  const ordered = [...visible].sort((a, b) => {
    const rank = (id: string) => {
      const index = preferences.order.indexOf(id);
      return index < 0 ? Number.MAX_SAFE_INTEGER : index;
    };
    return rank(a.block.id) - rank(b.block.id);
  });
  const focus = (id: string) => {
    setPreferences((old) => ({
      ...old,
      collapsed: old.collapsed.filter((item) => item !== id),
      hidden: old.hidden.filter((item) => item !== id),
    }));
    requestAnimationFrame(() => {
      const node = [
        ...(host.current?.querySelectorAll<HTMLElement>("[data-html-card]") ??
          []),
      ].find((node) => node.dataset.htmlCard === id);
      node?.scrollIntoView({ block: "nearest", behavior: "instant" });
      node?.focus({ preventScroll: true });
    });
  };
  const previousIds = useRef(new Set(entries.map((entry) => entry.block.id)));
  useEffect(() => {
    const added = entries.find(
      (entry) => !previousIds.current.has(entry.block.id),
    );
    previousIds.current = new Set(entries.map((entry) => entry.block.id));
    if (added) focus(added.block.id);
  });
  const load = async (source: {
    graphicId: string;
    revision: number;
    metadata: { title: string };
  }) => {
    const existing = entries.find(
      ({ block }) =>
        isCuesheetHtml(block.usage) &&
        block.usage.ref.id === source.graphicId &&
        block.usage.ref.revision === source.revision,
    );
    if (existing) {
      focus(existing.block.id);
      setNotice(`${source.metadata.title} 카드를 선택했습니다.`);
      return;
    }
    if (disabled || hasDraft || loadLock.current || !api.allowed("asset.use"))
      return;
    loadLock.current = true;
    setLoading({
      id: source.graphicId,
      revision: source.revision,
      title: source.metadata.title,
    });
    setNotice("");
    const auth = api.session.snapshot();
    const request: PlayoutUrgentPreviewRequest = {
      expectedRevision: project.revision,
      sequenceId: props.sequenceId,
      source: {
        kind: "html-publication",
        definitionRef: { id: source.graphicId, revision: source.revision },
      },
      placement: {
        schedulingMode: "manual",
        afterBlockId: null,
        parentBlockId: null,
        trackId: null,
      },
    };
    try {
      const response = playoutUrgentPreviewResponseSchema.parse(
        await api.json(
          `/playout-projects/${encodeURIComponent(project.id)}/urgent-preview`,
          "POST",
          request,
          undefined,
          lifetime.current.signal,
        ),
      );
      if (
        lifetime.current.signal.aborted ||
        api.session.snapshot() !== auth ||
        !api.allowed("playout.edit")
      )
        return;
      if (
        response.expectedRevision !== project.revision ||
        response.sequenceId !== request.sequenceId ||
        response.proposal.kind !== "placed" ||
        response.proposal.schedulingMode !== "manual" ||
        !isCuesheetHtml(response.usage) ||
        response.usage.ref.id !== source.graphicId ||
        response.usage.ref.revision !== source.revision
      )
        throw Error(
          "카드 등록 결과를 확인할 수 없습니다. 목록을 다시 확인하세요.",
        );
      command.run(
        `/playout-projects/${encodeURIComponent(project.id)}/urgent-add`,
        "playout.urgent.add",
        { ...request, reviewToken: response.reviewToken },
      );
    } catch (error) {
      if (!lifetime.current.signal.aborted) setNotice(messageFor(error));
    } finally {
      loadLock.current = false;
      if (!lifetime.current.signal.aborted) setLoading(null);
    }
  };
  return (
    <div
      className="html-card-workspace"
      ref={host}
      data-library-open={preferences.library}
    >
      <div className="html-cards-toolbar">
        <Button
          size="sm"
          variant="quiet"
          aria-expanded={preferences.library}
          aria-controls={libraryId}
          onClick={() =>
            setPreferences((old) => ({ ...old, library: !old.library }))
          }
        >
          <Library aria-hidden="true" />
          {tr("그래픽 라이브러리")}
        </Button>
        <strong>
          {tr("불러온 그래픽 ")}
          <span>{visible.length}</span>
        </strong>
        {loading && (
          <span role="status">
            {tr("{{value0}} 불러오는 중…", { value0: loading.title })}
          </span>
        )}
        {notice && <span role="status">{tr(notice)}</span>}
      </div>
      <aside
        id={libraryId}
        hidden={!preferences.library}
        className="html-cards-library"
      >
        <PublishedStaticLibrary
          api={api}
          programId={project.programId}
          cardMode
          disabled={
            disabled || hasDraft || !!loading || !api.allowed("asset.use")
          }
          disabledReason={
            hasDraft
              ? "편집 중인 내용을 저장한 뒤 불러오세요."
              : !api.allowed("playout.edit") || !api.allowed("asset.use")
                ? "그래픽을 불러올 권한이 없습니다."
                : undefined
          }
          loadedRefs={visible.flatMap(({ block }) =>
            isCuesheetHtml(block.usage) ? [block.usage.ref] : [],
          )}
          loadingRef={loading ?? savingRef}
          choose={(source) => void load(source)}
        />
      </aside>
      <section
        className="html-cards-content"
        aria-label={tr("HTML 그래픽 제어 카드")}
      >
        {!visible.length && (
          <div className="html-cards-empty">
            <Library aria-hidden="true" />
            <strong>{tr("사용할 HTML 그래픽을 불러오세요.")}</strong>
            <p>{tr("라이브러리에서 HTML 그래픽 불러오기")}</p>
            {!preferences.library && (
              <Button
                variant="quiet"
                className="ui-tonal-action"
                onClick={() =>
                  setPreferences((old) => ({ ...old, library: true }))
                }
              >
                {tr("라이브러리 열기")}
              </Button>
            )}
          </div>
        )}
        <div className="html-cards-grid">
          {ordered.map(({ block, sequenceId }) => (
            <HtmlCard
              key={block.id}
              {...props}
              block={block}
              sequenceId={sequenceId}
              remove={(sequenceId, id) => {
                if (block.schedulingMode === "manual") {
                  props.remove(sequenceId, id);
                  return;
                }
                // Timeline blocks remain in the project; only this panel's
                // display preference changes. Loading the publication restores it.
                if (props.previewId === id) props.preview(sequenceId, id, true);
                setPreferences((old) => ({
                  ...old,
                  hidden: [...new Set([...old.hidden, id])],
                }));
                setNotice(
                  "패널에서 제거했습니다. 라이브러리에서 다시 불러올 수 있습니다.",
                );
              }}
              collapsed={preferences.collapsed.includes(block.id)}
              toggle={() =>
                setPreferences((old) => ({
                  ...old,
                  collapsed: old.collapsed.includes(block.id)
                    ? old.collapsed.filter((id) => id !== block.id)
                    : [...old.collapsed, block.id],
                }))
              }
            />
          ))}
        </div>
      </section>
    </div>
  );
}

function HtmlCard({
  block,
  sequenceId,
  collapsed,
  toggle,
  ...props
}: Props & {
  block: PlayoutBlock;
  collapsed: boolean;
  toggle: () => void;
}) {
  useLocale();
  const { api, project, execution, disabled, hasDraft } = props;
  const [pendingSync, setPendingSync] = useState<{
    key: string;
    draft: HtmlProjectDraft | undefined;
    sessionId: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [sendFailed, setSendFailed] = useState(false);
  const lock = useRef(false);
  const bodyId = useId();
  const session = execution.session;
  const layer = session?.forcedStop
    ? undefined
    : session?.observed.snapshot.layers.find(
        (layer) => layer.blockId === block.id,
      );
  const desired = session?.desired.snapshot.layers.some(
    (layer) => layer.blockId === block.id,
  );
  const desiredLayer = session?.desired.snapshot.layers.find(
    (item) => item.blockId === block.id,
  );
  const confirmed = hasConfirmedExecutionOutput(session, execution.serverNow());
  const outputReady =
    confirmed && !isRendererSilent(session, execution.serverNow());
  const outputHint =
    !session?.renderer || isRendererSilent(session, execution.serverNow())
      ? "출력창을 열거나 다시 연결한 뒤 송출하세요."
      : session.reconciliationRequired
        ? "현재 출력 상태를 확인하지 못했습니다. PGM의 안내를 확인하세요."
        : "출력창의 준비 완료를 기다리고 있습니다.";
  const canOperate =
    execution.eligible &&
    outputReady &&
    !execution.uncertain &&
    !execution.cutBusy &&
    !execution.cutPending &&
    !execution.autoRunning &&
    (!execution.commandPending || execution.canSupersedePending) &&
    !props.outputBlocked;
  const draft = props.drafts[block.id];
  const standby = props.standbyStates?.[block.id]?.state;
  const publication = isCuesheetHtml(block.usage)
    ? props.publications.get(
        `${block.usage.ref.id}@${block.usage.ref.revision}`,
      )
    : undefined;
  const base = isCuesheetHtml(block.usage)
    ? htmlWorkingUsage(block, layer, undefined, standby, publication)
    : null;
  const working = draft?.item ?? base;
  let dirty = !!draft;
  if (publication && base && working) {
    try {
      dirty =
        htmlWorkingKey(publication, base) !==
        htmlWorkingKey(publication, working);
    } catch {
      dirty = true;
    }
  }
  const staleOutput =
    !!layer &&
    dirty &&
    !!draft?.outputKey &&
    draft.outputKey !== layer.inputKey;
  const inPreview = props.previewId === block.id;
  const latestReview = useRef({
    previewId: props.previewId,
    draft,
    revision: project.revision,
  });
  latestReview.current = {
    previewId: props.previewId,
    draft,
    revision: project.revision,
  };
  useEffect(() => {
    const command = execution.command;
    if (
      pendingSync &&
      command &&
      (command.action.kind === "take" || command.action.kind === "update") &&
      command.action.targetBlockId === block.id &&
      (command.status === "failed" || command.status === "unconfirmed")
    ) {
      setPendingSync(null);
      setNotice(
        command.status === "failed"
          ? "갱신 실패 · 변경값을 유지했습니다. 출력을 확인하세요."
          : "적용 결과 미확인 · 같은 요청 결과를 확인하세요.",
      );
      return;
    }
    if (
      !pendingSync ||
      !layer ||
      !publication ||
      !base ||
      session?.identity.sessionId !== pendingSync.sessionId
    )
      return;
    if (htmlWorkingKey(publication, base) !== pendingSync.key) return;
    if (draft === pendingSync.draft) props.changeDraft(block.id, null);
    setPendingSync(null);
    setNotice("PVW·PGM 적용 확인됨");
  }, [
    pendingSync,
    layer,
    publication,
    base,
    draft,
    props.changeDraft,
    block.id,
    session?.identity.sessionId,
    execution.command,
  ]);
  const warmSend = (advance = false) => {
    if (
      !canOperate ||
      !inPreview ||
      !props.previewReady ||
      lock.current ||
      staleOutput ||
      !working ||
      !publication
    )
      return;
    if (advance && layer && !dirty) {
      const currentStep =
        execution.commandPending &&
        desiredLayer &&
        "document" in desiredLayer.input &&
        "step" in desiredLayer.input
          ? desiredLayer.input.step
          : working.htmlStep;
      const index = publication.document.steps.findIndex(
        (step) => step.id === currentStep,
      );
      if (!publication.document.steps[index + 1]) return;
      execution.warmAction({
        kind: "next",
        blockId: block.id,
        expectedStep: currentStep,
      });
      return;
    }
    const item = structuredClone(working);
    if (advance) {
      const index = publication.document.steps.findIndex(
        (step) => step.id === item.htmlStep,
      );
      const next = publication.document.steps[index + 1];
      if (!next) return;
      item.htmlStep = next.id;
    }
    execution.warmHtmlPreparation(sequenceId, block.id, {
      inputs: item.htmlInputs,
      step: item.htmlStep,
    });
  };
  const warmSendRef = useRef(warmSend);
  warmSendRef.current = warmSend;
  const autoWarmKey =
    canOperate &&
    inPreview &&
    props.previewReady &&
    !layer &&
    !desired &&
    !dirty &&
    !execution.commandPending &&
    (block.schedulingMode === "manual" ||
      session?.armedSequence.id === sequenceId)
      ? JSON.stringify([
          session?.identity.sessionId,
          session?.progress,
          session?.observed.hash,
          project.revision,
          sequenceId,
          block.id,
          working?.htmlStep,
        ])
      : "";
  useEffect(() => {
    if (autoWarmKey) warmSendRef.current(false);
  }, [autoWarmKey]);
  const send = async (advance = false) => {
    if (
      !canOperate ||
      !inPreview ||
      !props.previewReady ||
      lock.current ||
      staleOutput ||
      !working ||
      !publication ||
      !session
    )
      return;
    lock.current = true;
    setBusy(true);
    setNotice("");
    setSendFailed(false);
    try {
      const item = structuredClone(working);
      if (advance) {
        const index = publication.document.steps.findIndex(
          (step) => step.id === item.htmlStep,
        );
        const next = publication.document.steps[index + 1];
        if (!next) {
          setNotice("마지막 단계입니다.");
          return;
        }
        item.htmlStep = next.id;
      }
      const value = await execution.prepareHtml(sequenceId, block.id, {
        inputs: item.htmlInputs,
        step: item.htmlStep,
      });
      if (
        latestReview.current.previewId !== block.id ||
        latestReview.current.draft !== draft ||
        latestReview.current.revision !== project.revision
      ) {
        setNotice(
          "PVW가 변경되어 송출 요청을 취소했습니다. 현재 화면을 다시 확인하세요.",
        );
        return;
      }
      if (
        !value ||
        value.candidate.targetBlockId !== block.id ||
        value.candidate.sequence.id !== sequenceId
      ) {
        setNotice("송출 준비를 확인하지 못했습니다. 다시 준비하세요.");
        return;
      }
      const accepted = layer
        ? await execution.update(
            value,
            {
              progress: session.progress,
              hash: session.observed.hash,
              epoch: session.lease.epoch,
            },
            true,
          )
        : await execution.takePrepared(value, {
            sessionId: session.identity.sessionId,
            epoch: session.lease.epoch,
            progress: session.progress,
            hash: session.observed.hash,
          });
      if (accepted) {
        if (isCuesheetHtml(block.usage)) {
          props.saveStandby?.(block.id, {
            htmlInputs: item.htmlInputs,
            htmlStep: item.htmlStep,
            publicationRef: block.usage.ref,
          });
        }
        setPendingSync({
          key: htmlWorkingKey(publication, item),
          draft,
          sessionId: session.identity.sessionId,
        });
        setNotice("PVW → PGM 적용 확인 중");
      }
      if (!accepted) setSendFailed(true);
    } catch (error) {
      setNotice(messageFor(error));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };
  if (!isCuesheetHtml(block.usage)) return null;
  const usage = block.usage;
  const statusKind = session?.forcedStop
    ? "stopped"
    : layer && dirty
      ? "update"
      : layer
        ? "program"
        : desired
          ? "pending"
          : inPreview
            ? "pvw"
            : "ready";
  const workflowState =
    !outputReady && !execution.commandPending
      ? "offline"
      : staleOutput
        ? "stale"
        : layer && dirty
          ? "update"
          : layer
            ? "live"
            : "standby";
  const showReset =
    !layer &&
    ((!!publication &&
      !!base &&
      htmlWorkingKey(publication, base) !==
        htmlWorkingKey(publication, block.usage)) ||
      !!draft);
  return (
    <article
      className="html-graphic-card"
      data-html-card={block.id}
      data-on-air={!!layer && confirmed}
      data-update-needed={!!layer && dirty}
      data-pvw-selected={inPreview}
      tabIndex={-1}
      aria-label={tr("{{value0}} 제어 카드", { value0: usage.title })}
    >
      <header className="html-graphic-card-heading">
        <div className="html-graphic-card-thumbnail">
          <CuesheetThumbnail
            api={api}
            kind="html"
            id={usage.ref.id}
            revision={usage.ref.revision}
            title={usage.title}
          />
        </div>
        <div className="html-graphic-card-title">
          <strong title={usage.title}>{usage.title}</strong>
          <span data-status={statusKind}>
            {session?.forcedStop
              ? tr("강제 종료됨")
              : layer
                ? confirmed
                  ? tr("출력 중")
                  : tr("출력 확인 필요")
                : desired
                  ? tr("적용 확인 중")
                  : tr("준비")}
          </span>
          <small>
            {tr("{{value0}}{{value1}}· 게시 r{{value2}}", {
              value0:
                block.schedulingMode === "manual"
                  ? tr("수동 제어")
                  : tr("타임라인 그래픽"),
              value1: " ",
              value2: usage.ref.revision,
            })}
          </small>
        </div>
        <div className="html-graphic-card-tools">
          <span
            title={tr(
              layer || desired || execution.commandPending
                ? "송출 종료와 결과 확인 후 제거할 수 있습니다."
                : hasDraft
                  ? "편집 중인 내용을 저장하거나 되돌린 뒤 제거하세요."
                  : block.schedulingMode === "manual"
                    ? "수동 카드를 프로젝트에서 제거합니다. 라이브러리 원본은 유지됩니다."
                    : "이 화면의 패널에서만 숨깁니다. 타임라인과 라이브러리 원본은 유지됩니다.",
            )}
          >
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={tr("{{value0}} 패널에서 제거", {
                value0: usage.title,
              })}
              disabled={
                disabled ||
                hasDraft ||
                busy ||
                !!layer ||
                !!desired ||
                execution.busy ||
                !!execution.commandPending ||
                execution.uncertain
              }
              onClick={() => props.remove(sequenceId, block.id)}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={`${usage.title} ${collapsed ? "펼치기" : "접기"}`}
            aria-expanded={!collapsed}
            aria-controls={bodyId}
            onClick={toggle}
          >
            {collapsed ? (
              <ChevronDown aria-hidden="true" />
            ) : (
              <ChevronUp aria-hidden="true" />
            )}
          </Button>
        </div>
      </header>
      <div id={bodyId} hidden={collapsed} className="html-graphic-card-body">
        <div className="html-graphic-card-output">
          <div className="html-graphic-card-transport-main">
            <Button
              size="sm"
              variant="quiet"
              disabled={busy}
              aria-pressed={inPreview}
              title={
                inPreview ? tr("PVW에서 제외") : tr("타임라인과 함께 PVW 보기")
              }
              onClick={() => props.preview(sequenceId, block.id, inPreview)}
            >
              {tr("PVW 보기")}
            </Button>
            <Button
              size="sm"
              disabled={
                !canOperate ||
                !inPreview ||
                !props.previewReady ||
                staleOutput ||
                busy ||
                (!!layer && !dirty) ||
                (!layer && !!desired) ||
                (block.schedulingMode !== "manual" &&
                  session?.armedSequence.id !== sequenceId)
              }
              data-update-needed={!!layer && dirty}
              onPointerEnter={() => warmSend()}
              onFocus={() => warmSend()}
              onPointerLeave={execution.restoreWarmPosition}
              onBlur={execution.restoreWarmPosition}
              onClick={() => void send()}
            >
              {!outputReady && !execution.commandPending
                ? tr("출력 연결 필요")
                : execution.uncertain
                  ? tr("결과 확인 필요")
                  : pendingSync && execution.commandPending
                    ? tr("적용 확인 중…")
                    : busy
                      ? tr("적용 중…")
                      : layer
                        ? dirty
                          ? tr("갱신 필요 · PVW → PGM")
                          : tr("PVW·PGM 일치")
                        : "PVW → PGM"}
            </Button>
            {layer && (
              <Button
                size="sm"
                variant="quiet"
                className="ui-tonal-action"
                disabled={
                  !canOperate ||
                  busy ||
                  !inPreview ||
                  !props.previewReady ||
                  staleOutput ||
                  (execution.commandPending && !desiredLayer) ||
                  publication?.document.steps.at(-1)?.id ===
                    (execution.commandPending &&
                    desiredLayer &&
                    "step" in desiredLayer.input
                      ? desiredLayer.input.step
                      : working?.htmlStep)
                }
                onClick={() => {
                  if (dirty) {
                    void send(true);
                    return;
                  }
                  if (publication && working) {
                    const index = publication.document.steps.findIndex(
                      (step) => step.id === working.htmlStep,
                    );
                    const nextStep = publication.document.steps[index + 1];
                    if (nextStep) {
                      props.saveStandby?.(block.id, {
                        htmlInputs: working.htmlInputs,
                        htmlStep: nextStep.id,
                        publicationRef: usage.ref,
                      });
                    }
                  }
                  void execution.next(block.id);
                }}
                onPointerEnter={() => warmSend(true)}
                onFocus={() => warmSend(true)}
                onPointerLeave={execution.restoreWarmPosition}
                onBlur={execution.restoreWarmPosition}
                data-update-needed={dirty}
              >
                {dirty ? tr("갱신 후 다음") : tr("다음")}
              </Button>
            )}
          </div>
          <div className="html-graphic-card-transport-hide">
            <Button
              size="sm"
              variant="quiet"
              className="html-card-hide-pgm"
              disabled={!canOperate || busy || !layer}
              title={tr(
                "PGM에서만 숨기고 현재 입력·단계 상태를 PVW에 유지합니다.",
              )}
              onPointerEnter={() =>
                execution.warmAction({ kind: "out", blockId: block.id })
              }
              onFocus={() =>
                execution.warmAction({ kind: "out", blockId: block.id })
              }
              onPointerLeave={execution.restoreWarmPosition}
              onBlur={execution.restoreWarmPosition}
              onClick={() => {
                // 1. 현재 PGM(또는 편집 중) 입력·단계를 Standby JSONB에 스냅샷한다.
                const snapshotItem = working ?? base;
                if (snapshotItem) {
                  props.saveStandby?.(block.id, {
                    htmlInputs: snapshotItem.htmlInputs,
                    htmlStep: snapshotItem.htmlStep,
                    publicationRef: usage.ref,
                  });
                }
                // 2. PGM에서 내려도 PVW에서 바로 이어서 조정할 수 있도록 PVW 선택을 유지한다.
                if (!inPreview) props.preview(sequenceId, block.id);
                setNotice("PGM에서 숨김 · 현재 상태는 PVW에 유지됩니다.");
                // 3. 실제 PGM 레이어만 OUT 처리한다.
                void execution.out(block.id);
              }}
            >
              {tr("송출 종료")}
            </Button>
          </div>
        </div>
        <p
          role="status"
          className="html-workflow-status"
          data-state={workflowState}
        >
          {!outputReady && !execution.commandPending
            ? tr(outputHint)
            : staleOutput
              ? tr(
                  "다른 조작으로 출력이 변경됐습니다. 입력을 되돌린 뒤 다시 확인하세요.",
                )
              : layer && dirty
                ? tr("PVW 변경 · PGM 갱신 필요")
                : layer
                  ? tr("PVW·PGM 입력·단계 일치")
                  : tr("PGM 대기")}
        </p>
        {base && (
          <HtmlProjectFields
            ariaPrefix={usage.title}
            compact
            staged
            now={execution.serverNow}
            item={base}
            publication={publication}
            revision={project.revision}
            draft={draft}
            disabled={
              props.outputBlocked ||
              !execution.eligible ||
              busy ||
              execution.busy ||
              !!execution.commandPending ||
              execution.uncertain
            }
            change={(next) => {
              setNotice("");
              props.preview(sequenceId, block.id);
              props.changeDraft(block.id, {
                ...next,
                ...(draft?.outputKey
                  ? { outputKey: draft.outputKey }
                  : layer
                    ? { outputKey: layer.inputKey }
                    : {}),
              });
            }}
            discard={() => props.changeDraft(block.id, null)}
            refresh={props.refresh}
            save={(item, revision) =>
              props.save(sequenceId, block, item, revision)
            }
          />
        )}
        {(draft || showReset) && (
          <div className="html-graphic-card-utility">
            {draft && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || execution.busy || !!execution.commandPending}
                onClick={() => props.changeDraft(block.id, null)}
              >
                {tr("변경 되돌리기")}
              </Button>
            )}
            {showReset && (
              <Button
                size="sm"
                variant="ghost"
                disabled={busy || execution.busy || !!execution.commandPending}
                onClick={() => {
                  props.changeDraft(block.id, null);
                  props.resetStandby?.(block.id);
                  setNotice("초기값으로 복원했습니다.");
                }}
              >
                {tr("초기값 복원")}
              </Button>
            )}
          </div>
        )}
        {notice && <p role="status">{tr(notice)}</p>}
        {sendFailed && (
          <p role="status">
            {tr(
              execution.error ||
                "송출 상태가 변경됐습니다. 현재 PVW와 출력을 확인한 뒤 다시 시도하세요.",
            )}
          </p>
        )}
      </div>
    </article>
  );
}
