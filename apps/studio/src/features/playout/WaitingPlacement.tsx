import {
  canonicalJson,
  minimumPlayoutWidth,
  type PlayoutProject,
  type PlayoutSequence,
  type PlayoutUrgentPlacement,
  type PlayoutUrgentPreviewResponse,
  type PlayoutWaitingEntry,
  type PlayoutWaitingPlaceRequest,
  playoutUrgentPreviewRequestSchema,
  readPlayoutSourceOrigin,
} from "@webcg/contracts";
import { RefreshCw } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";
import type { SessionState } from "../../services/session";

type Props = {
  api: GraphicApi;
  project: PlayoutProject;
  sequence: PlayoutSequence;
  entry: PlayoutWaitingEntry;
  blocked: boolean;
  onPlace: (request: PlayoutWaitingPlaceRequest) => void;
  placement?: PlayoutUrgentPlacement;
  onChange?: (value: PlayoutUrgentPlacement) => void;
  commandFeedback?: ReactNode;
  refreshKey?: string | number;
};
type Option = {
  disabled?: boolean;
  key: string;
  id: string | null;
  label: string;
};
type ReviewState = {
  key: string;
  auth: SessionState;
  busy: boolean;
  response: PlayoutUrgentPreviewResponse | null;
  error: string;
};
const waitingReasons = new Map([
  ["no-space", "선택 위치에 빈 공간이 부족합니다."],
  ["parent-missing", "연결할 유지 그래픽을 확인하지 못했습니다."],
  ["parent-ambiguous", "연결할 유지 그래픽을 명시해야 합니다."],
  ["track-missing", "배치할 트랙을 확인하지 못했습니다."],
  ["anchor-missing", "기준 블록을 확인하지 못했습니다."],
  ["parent-range", "선택한 유지 그래픽의 범위에 들어갈 수 없습니다."],
]);

function PlacementSelect({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: string | null;
  options: Option[];
  disabled: boolean;
  onChange: (value: string | null) => void;
}) {
  useLocale();
  const selected = options.find((option) => option.id === value)?.key;
  return (
    <label>
      {label}
      <select
        aria-label={tr("대기 그래픽 {{value0}}", { value0: label })}
        value={selected ?? "missing"}
        disabled={disabled}
        onChange={(event) => {
          const next = options.find(
            (option) => option.key === event.target.value,
          );
          if (next) onChange(next.id);
        }}
      >
        {selected === undefined && (
          <option value="missing">{tr("이전 연결을 확인해 주세요")}</option>
        )}
        {options.map((option) => (
          <option
            key={option.key}
            value={option.key}
            disabled={option.disabled}
          >
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Extends the existing inspector placement fieldset. The frozen waiting item
 * is reviewed without fetching its cuesheet again or altering current output. */
export function WaitingPlacement({
  api,
  project,
  sequence,
  entry,
  blocked,
  onPlace,
  placement: controlledPlacement,
  onChange,
  commandFeedback,
  refreshKey = 0,
}: Props) {
  useLocale();
  const startInputId = useId();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const scope = canonicalJson([
    api.owner,
    api.workspace,
    project.id,
    sequence.id,
    entry.id,
  ]);
  const allowed =
    api.allowed() &&
    project.workspaceId === api.workspace &&
    project.sequences.some((value) => value.id === sequence.id) &&
    sequence.waiting?.some((value) => value.id === entry.id) === true;
  const editable = allowed && api.allowed("playout.edit");
  const [local, setLocal] = useState<{
    scope: string;
    auth: SessionState;
    value: PlayoutUrgentPlacement;
  } | null>(null);
  const placement =
    controlledPlacement ??
    (local?.scope === scope && local.auth === auth
      ? local.value
      : entry.requested);
  const [review, setReview] = useState<ReviewState | null>(null);
  const [attempt, retry] = useState(0);
  const generation = useRef(0);
  const parsed = useMemo(
    () =>
      playoutUrgentPreviewRequestSchema.safeParse({
        expectedRevision: project.revision,
        sequenceId: sequence.id,
        source: { kind: "waiting", waitingId: entry.id },
        placement,
      }),
    [project.revision, sequence.id, entry.id, placement],
  );
  const request = parsed.success ? parsed.data : null;
  const key = request
    ? canonicalJson([
        project.id,
        entry.revision,
        entry.usage,
        entry.steps,
        readPlayoutSourceOrigin(entry),
        request,
        refreshKey,
      ])
    : "";
  const tracks: Option[] = [
    {
      key: "default",
      id: null,
      get label() {
        return tr("기본 트랙");
      },
    },
    ...sequence.tracks.map((track, index) => ({
      key: `track-${index}`,
      id: track.id,
      label: track.locked ? `${track.title} · 잠김` : track.title,
      disabled: !!track.locked,
    })),
  ];
  const parents: Option[] = [
    {
      key: "default",
      id: null,
      get label() {
        return tr("기본 유지 연결");
      },
    },
    ...sequence.blocks.map((block, index) => ({
      key: `parent-${index}`,
      id: block.id,
      label: block.usage.title,
    })),
  ];
  const anchors: Option[] = [
    {
      key: "default",
      id: null,
      get label() {
        return tr("선택 범위 마지막");
      },
    },
    ...sequence.blocks.map((block, index) => ({
      key: `anchor-${index}`,
      id: block.id,
      label: `${block.usage.title} 뒤`,
    })),
  ];

  useEffect(() => {
    if (local && (!allowed || local.scope !== scope || local.auth !== auth))
      setLocal(null);
  }, [local, allowed, scope, auth]);
  useEffect(() => {
    void attempt;
    void refreshKey;
    const ticket = ++generation.current;
    const abort = new AbortController();
    setReview(null);
    if (
      !editable ||
      blocked ||
      !request ||
      document.visibilityState === "hidden"
    )
      return () => abort.abort();
    const active = () =>
      !abort.signal.aborted &&
      generation.current === ticket &&
      api.session.snapshot() === auth &&
      document.visibilityState !== "hidden" &&
      api.allowed("playout.edit");
    setReview({ key, auth, response: null, busy: true, error: "" });
    void api
      .playoutUrgentPreview(project.id, request, abort.signal)
      .then((response) => {
        if (!active()) return;
        if (
          response.expectedRevision !== project.revision ||
          response.sequenceId !== sequence.id ||
          response.usage.workspaceId !== api.workspace ||
          canonicalJson(response.sourceOrigin) !==
            canonicalJson(readPlayoutSourceOrigin(entry)) ||
          canonicalJson(response.usage) !== canonicalJson(entry.usage) ||
          canonicalJson(response.steps) !== canonicalJson(entry.steps) ||
          response.title !== entry.usage.title ||
          (response.proposal.kind === "waiting" &&
            canonicalJson(response.proposal.requested) !==
              canonicalJson(request.placement))
        )
          throw new Error("invalid_waiting_preview_scope");
        setReview({ key, auth, response, busy: false, error: "" });
      })
      .catch((reason) => {
        if (!active()) return;
        setReview({
          key,
          auth,
          response: null,
          busy: false,
          error: messageFor(reason),
        });
        if (reason instanceof RequestError && reason.status === 403)
          void api.session.refreshAccess().catch(() => {});
      });
    return () => {
      generation.current++;
      abort.abort();
    };
  }, [
    api,
    auth,
    editable,
    blocked,
    request,
    key,
    attempt,
    project.id,
    project.revision,
    sequence.id,
    entry,
    refreshKey,
  ]);
  useEffect(() => {
    if (!allowed) return;
    const invalidate = () => {
      generation.current++;
      setReview(null);
      retry((value) => value + 1);
    };
    window.addEventListener("focus", invalidate);
    window.addEventListener("pageshow", invalidate);
    document.addEventListener("visibilitychange", invalidate);
    return () => {
      window.removeEventListener("focus", invalidate);
      window.removeEventListener("pageshow", invalidate);
      document.removeEventListener("visibilitychange", invalidate);
    };
  }, [allowed]);
  const current =
    editable && review?.key === key && review.auth === auth ? review : null;
  const proposal = current?.response?.proposal;
  const change = (patch: Partial<PlayoutUrgentPlacement>) => {
    if (
      blocked ||
      !editable ||
      api.session.snapshot() !== auth ||
      !api.allowed("playout.edit")
    )
      return;
    const next = { ...placement, ...patch };
    if (next.startGu === undefined) delete next.startGu;
    // Immediately remove the previous approval before the parent rerenders.
    generation.current++;
    setReview(null);
    if (onChange) onChange(next);
    else setLocal({ scope, auth, value: next });
  };
  const confirm = () => {
    if (
      !request ||
      !current?.response ||
      proposal?.kind !== "placed" ||
      blocked ||
      current.busy ||
      !editable ||
      api.session.snapshot() !== auth ||
      !api.allowed("playout.edit")
    )
      return;
    onPlace({
      expectedRevision: request.expectedRevision,
      sequenceId: sequence.id,
      waitingId: entry.id,
      placement: structuredClone(request.placement),
      reviewToken: current.response.reviewToken,
    });
  };
  if (!allowed)
    return <p role="alert">{tr("대기 항목을 확인할 권한이 없습니다.")}</p>;
  return (
    <>
      <fieldset disabled={!editable || blocked}>
        <legend>{tr("대기 그래픽 타임라인 배치")}</legend>
        <p className="playout-muted">
          {tr("폭 {{value0}} · 다른 블록을 움직이지 않습니다.", {
            value0: minimumPlayoutWidth(entry.steps),
          })}
        </p>
        <PlacementSelect
          label={tr("트랙")}
          value={placement.trackId}
          options={tracks}
          disabled={!editable || blocked}
          onChange={(trackId) => change({ trackId })}
        />
        <PlacementSelect
          label={tr("유지 연결")}
          value={placement.parentBlockId}
          options={parents}
          disabled={!editable || blocked}
          onChange={(parentBlockId) => change({ parentBlockId })}
        />
        <PlacementSelect
          label={tr("기준 블록")}
          value={placement.afterBlockId}
          options={anchors}
          disabled={!editable || blocked}
          onChange={(afterBlockId) => change({ afterBlockId })}
        />
        <label htmlFor={startInputId}>
          {tr("시작 위치")}
          <Input
            id={startInputId}
            aria-label={tr("대기 시작 위치")}
            type="number"
            min={0}
            max={100000}
            step={1}
            placeholder={tr("자동 위치 제안")}
            value={placement.startGu ?? ""}
            onChange={(event) => {
              const text = event.target.value;
              if (!text) change({ startGu: undefined });
              else if (Number.isFinite(event.target.valueAsNumber))
                change({ startGu: event.target.valueAsNumber });
            }}
          />
        </label>
        {!request && (
          <p role="alert">
            {tr("시작 위치는 0 이상 100000 이하의 정수로 입력하세요.")}
          </p>
        )}
        {!editable && (
          <p className="playout-muted">
            {tr(
              "읽기 전용입니다. 배치 요청은 송출 프로젝트 편집 권한이 필요합니다.",
            )}
          </p>
        )}
        {current?.busy && (
          <p role="status">
            {tr("저장한 대기 항목과 배치 위치를 확인하는 중…")}
          </p>
        )}
        {current?.error && <p role="alert">{current.error}</p>}
        {proposal?.kind === "waiting" && (
          <p role="status">
            {tr("{{value0}} 항목은 대기 목록에 그대로 남습니다.", {
              value0: waitingReasons.get(proposal.reason),
            })}
          </p>
        )}
        {proposal?.kind === "placed" && (
          <p role="status">
            {tr(
              "{{value0}}{{value1}}· {{value2}} · 폭 {{value3}}에 배치할 수 있습니다.",
              {
                value0:
                  sequence.tracks.find((track) => track.id === proposal.trackId)
                    ?.title ?? tr("선택 트랙"),
                value1: " ",
                value2: proposal.startGu,
                value3: proposal.widthGu,
              },
            )}
          </p>
        )}
        <div className="playout-tools">
          <Button
            type="button"
            variant="outline"
            disabled={!request || !!current?.busy || blocked}
            onClick={() => retry((value) => value + 1)}
          >
            <RefreshCw size={13} aria-hidden="true" />
            {tr(" 대기 배치 확인")}
          </Button>
          <Button
            type="button"
            disabled={
              blocked ||
              !editable ||
              !current?.response ||
              current.busy ||
              proposal?.kind !== "placed"
            }
            onClick={confirm}
          >
            {tr("대기 그래픽 배치")}
          </Button>
        </div>
        <p className="playout-muted">
          {tr(
            "배치 후 입력·자료를 준비하고 PVW에서 확인하세요. 배치만으로 현재 출력은 바뀌지 않습니다.",
          )}
        </p>
      </fieldset>
      {commandFeedback}
    </>
  );
}
