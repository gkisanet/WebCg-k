import {
  canonicalJson,
  type PlayoutProject,
  type PlayoutProjectSourceAddition,
  type PlayoutUrgentAddRequest,
  type PlayoutUrgentPlacement,
  type PlayoutUrgentPreviewResponse,
  playoutUrgentAddRequestSchema,
  playoutUrgentPreviewRequestSchema,
} from "@webcg/contracts";
import { Plus, SearchCheck } from "lucide-react";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";
import type { SessionState } from "../../services/session";

type Props = {
  api: GraphicApi;
  project: PlayoutProject;
  sequenceId: string;
  addition: PlayoutProjectSourceAddition;
  placement: PlayoutUrgentPlacement;
  blocked: boolean;
  onAdd: (request: PlayoutUrgentAddRequest) => void;
  refreshKey?: string | number;
};
type Review = {
  key: string;
  auth: SessionState;
  ticket: number;
  busy: boolean;
  response: PlayoutUrgentPreviewResponse | null;
  error: string;
};
const reasons = {
  "no-space": "빈 공간이 부족합니다.",
  "parent-missing": "연결할 유지 그래픽이 없습니다.",
  "parent-ambiguous": "연결할 유지 그래픽을 따로 선택해야 합니다.",
  "track-missing": "배치할 트랙을 확인하지 못했습니다.",
  "anchor-missing": "기준 블록을 확인하지 못했습니다.",
  "parent-range": "유지 그래픽의 범위 안에 배치할 수 없습니다.",
} as const;

/** A single existing source-addition row. Preview is explicitly requested and
 * never writes a project; the parent owns idempotent add/recovery. */
export function CueUrgentAdd({
  api,
  project,
  sequenceId,
  addition,
  placement,
  blocked,
  onAdd,
  refreshKey = 0,
}: Props) {
  useLocale();
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const denied = useRef<{ api: GraphicApi; auth: SessionState } | null>(null);
  const allowed =
    project.workspaceId === api.workspace &&
    api.allowed() &&
    api.allowed("playout.edit") &&
    project.sequences.some((sequence) => sequence.id === sequenceId) &&
    !(denied.current?.api === api && denied.current.auth === auth);
  const supported =
    addition.state !== "source-kind-changed" &&
    addition.sourceVersion.itemRevision !== null;
  const parsed = useMemo(
    () =>
      playoutUrgentPreviewRequestSchema.safeParse({
        expectedRevision: project.revision,
        sequenceId,
        source: {
          kind: "cue",
          sourceItemId: addition.sourceItemId,
          expectedCuesheetRevision: addition.sourceVersion.cuesheetRevision,
          expectedItemRevision: addition.sourceVersion.itemRevision,
        },
        placement,
      }),
    [
      project.revision,
      sequenceId,
      addition.sourceItemId,
      addition.sourceVersion.cuesheetRevision,
      addition.sourceVersion.itemRevision,
      placement,
    ],
  );
  const request = parsed.success ? parsed.data : null;
  const key = canonicalJson([
    api.owner,
    api.workspace,
    project.id,
    project.source.cuesheetId,
    project.revision,
    sequenceId,
    addition,
    request,
    refreshKey,
  ]);
  const [review, setReview] = useState<Review | null>(null);
  const generation = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const latest = useRef({ key, auth, allowed, blocked });
  latest.current = { key, auth, allowed, blocked };

  useEffect(() => {
    void key;
    void auth;
    void allowed;
    void blocked;
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    setReview(null);
    return () => {
      generation.current++;
      pending.current?.abort();
    };
  }, [key, auth, allowed, blocked]);
  useEffect(() => {
    const invalidate = () => {
      generation.current++;
      pending.current?.abort();
      pending.current = null;
      setReview(null);
    };
    document.addEventListener("visibilitychange", invalidate);
    window.addEventListener("focus", invalidate);
    window.addEventListener("pageshow", invalidate);
    return () => {
      document.removeEventListener("visibilitychange", invalidate);
      window.removeEventListener("focus", invalidate);
      window.removeEventListener("pageshow", invalidate);
    };
  }, []);
  const current =
    allowed &&
    review?.key === key &&
    review.auth === auth &&
    review.ticket === generation.current
      ? review
      : null;
  const check = () => {
    if (
      !allowed ||
      blocked ||
      !supported ||
      !request ||
      current?.busy ||
      (pending.current !== null && !pending.current.signal.aborted) ||
      api.session.snapshot() !== auth ||
      document.visibilityState === "hidden"
    )
      return;
    pending.current?.abort();
    const abort = new AbortController();
    pending.current = abort;
    const ticket = ++generation.current;
    const active = () =>
      !abort.signal.aborted &&
      generation.current === ticket &&
      api.session.snapshot() === auth &&
      latest.current.auth === auth &&
      latest.current.key === key &&
      latest.current.allowed &&
      !latest.current.blocked &&
      api.allowed("playout.edit") &&
      document.visibilityState !== "hidden";
    setReview({ key, auth, ticket, busy: true, response: null, error: "" });
    void api
      .playoutUrgentPreview(
        project.id,
        request,
        AbortSignal.any([abort.signal, AbortSignal.timeout(15_000)]),
      )
      .then((response) => {
        if (!active()) return;
        if (
          response.expectedRevision !== request.expectedRevision ||
          response.sequenceId !== sequenceId ||
          response.sourceOrigin.kind !== "cue" ||
          response.sourceOrigin.workspaceId !== project.workspaceId ||
          response.sourceOrigin.cuesheetId !== project.source.cuesheetId ||
          response.sourceOrigin.sourceItemId !== addition.sourceItemId ||
          response.usage.workspaceId !== project.workspaceId ||
          response.usage.cuesheetId !== project.source.cuesheetId ||
          (response.proposal.kind === "waiting" &&
            canonicalJson(response.proposal.requested) !==
              canonicalJson(request.placement))
        )
          throw new Error("invalid_cue_urgent_preview_scope");
        if (pending.current === abort) pending.current = null;
        setReview({ key, auth, ticket, busy: false, response, error: "" });
      })
      .catch((reason) => {
        if (
          abort.signal.aborted ||
          generation.current !== ticket ||
          latest.current.key !== key ||
          api.session.snapshot() !== auth
        )
          return;
        if (pending.current === abort) pending.current = null;
        if (
          reason instanceof RequestError &&
          (reason.status === 401 || reason.status === 403)
        ) {
          denied.current = { api, auth };
          setReview({
            key,
            auth,
            ticket,
            busy: false,
            response: null,
            error: "프로젝트에 추가할 권한을 확인하지 못했습니다.",
          });
          if (reason.status === 403)
            void api.session.refreshAccess().catch(() => {});
          return;
        }
        if (!active()) return;
        setReview({
          key,
          auth,
          ticket,
          busy: false,
          response: null,
          error: messageFor(reason),
        });
      });
  };
  const confirm = () => {
    if (
      request?.source.kind !== "cue" ||
      !current?.response ||
      current.ticket !== generation.current ||
      current.busy ||
      blocked ||
      !allowed ||
      api.session.snapshot() !== auth ||
      !api.allowed("playout.edit") ||
      document.visibilityState === "hidden"
    )
      return;
    const value = playoutUrgentAddRequestSchema.parse({
      ...request,
      reviewToken: current.response.reviewToken,
    });
    generation.current++;
    pending.current?.abort();
    pending.current = null;
    setReview(null);
    onAdd(value);
  };

  if (!supported)
    return (
      <p className="playout-muted">
        {tr("항목 형식 변경은 별도로 검토해야 합니다. 현재 배치는 유지합니다.")}
      </p>
    );
  if (!allowed)
    return (
      <p className="playout-muted">
        {tr("프로젝트에 추가하려면 송출 프로젝트 편집 권한이 필요합니다.")}
      </p>
    );
  const proposal = current?.response?.proposal;
  const sequence = project.sequences.find((entry) => entry.id === sequenceId);
  return (
    <div className="source-review-urgent">
      <Button
        type="button"
        size="sm"
        variant="quiet"
        className="ui-tonal-action"
        onClick={check}
        disabled={blocked || !request || !!current?.busy}
        aria-label={tr("{{value0}} 추가 위치 확인", { value0: addition.title })}
      >
        <SearchCheck size={13} aria-hidden="true" />{" "}
        {current?.busy ? tr("배치 확인 중…") : tr("추가 위치 확인")}
      </Button>
      {current?.error && <p role="alert">{current.error}</p>}
      {proposal?.kind === "placed" && (
        <p role="status">
          {tr(
            "{{value0}}{{value1}}· {{value2}} · 폭 {{value3}}에 추가할 수 있습니다.",
            {
              value0:
                sequence?.tracks.find((track) => track.id === proposal.trackId)
                  ?.title ?? tr("선택 트랙"),
              value1: " ",
              value2: proposal.startGu,
              value3: proposal.widthGu,
            },
          )}
        </p>
      )}
      {proposal?.kind === "waiting" && (
        <p role="status">
          {tr("{{value0}} 기존 블록을 움직이지 않고 대기 목록에 담습니다.", {
            value0: reasons[proposal.reason],
          })}
        </p>
      )}
      {current?.response && (
        <>
          <Button
            type="button"
            size="sm"
            disabled={blocked || current.busy}
            onClick={confirm}
            aria-label={`${addition.title} ${proposal?.kind === "waiting" ? "대기 목록에 추가" : "프로젝트에 추가"}`}
          >
            <Plus size={13} aria-hidden="true" />{" "}
            {proposal?.kind === "waiting"
              ? tr("대기 목록에 추가")
              : tr("프로젝트에 추가")}
          </Button>
          <p className="playout-muted">
            {tr(
              "이 항목만 추가합니다. 입력·자료 준비와 PVW 확인 후 TAKE하며, 현재 출력은 바뀌지 않습니다.",
            )}
          </p>
        </>
      )}
    </div>
  );
}
