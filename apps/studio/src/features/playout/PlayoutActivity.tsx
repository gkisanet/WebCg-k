import {
  type PlayoutProject,
  type PlayoutProjectHistory,
  playoutProjectHistorySchema,
} from "@webcg/contracts";
import { Bell, RefreshCw } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { ResourceTable } from "../../connected/library/ResourceTable";
import { formatLocale, tr, useLocale, useTranslator } from "../../i18n";
import { type GraphicApi, messageFor } from "../../services/api";
import "./playout-activity.css";

export const playoutEditLabel = (kind: string) =>
  ({
    "playout.create": "프로젝트 생성",
    "playout.convert": "그리드 배치 변환",
    "sequence.duplicate": "시퀀스 복제",
    "sequence.rename": "시퀀스 이름 변경",
    "sequence.time-plan": "시간 계획 수정",
    "sequence.range": "송출 구간 수정",
    "block.place": "블록 배치 변경",
    "blocks.place": "블록 함께 배치 변경",
    "blocks.duplicate": "블록 복제",
    "blocks.delete": "블록 삭제",
    "blocks.revert": "블록 편집 되돌리기",
    "block.swap": "블록 순서 교환",
    "block.text": "프로젝트 문구 수정",
    "waiting.text": "대기 그래픽 문구 수정",
    "block.input": "프로젝트 입력 수정",
    "waiting.input": "대기 그래픽 입력 수정",
    "block.html": "HTML 입력 수정",
    "waiting.html": "대기 HTML 입력 수정",
    "block.motion-step": "모션 시작 단계 수정",
    "waiting.motion-step": "대기 모션 시작 단계 수정",
    "block.transitions": "등장·퇴장 전환 변경",
    "block.step-boundaries": "단계 분할선 이동",
    "track.add": "트랙 추가",
    "track.lock": "트랙 잠금 변경",
    "track.visibility": "트랙 표시 변경",
    "marker.upsert": "마커 수정",
    "marker.delete": "마커 삭제",
    "playout.source.apply": "큐시트 변경 선택 반영",
    "playout.urgent.add": "그래픽 긴급 추가",
    "playout.waiting.place": "대기 그래픽 배치",
  })[kind] ?? "프로젝트 수정";
const executionLabels = {
  take: "TAKE",
  position: "위치 TAKE",
  update: "UPDATE · 입력 갱신",
  next: "NEXT · 다음 단계",
  out: "OUT",
  cut: "CUT · 전체 중단",
  whiteboard: "판서 변경",
  "html-control": "HTML 직접 조작",
};
const statusLabels = {
  accepted: "접수",
  preparing: "준비 중",
  applied: "적용 확인",
  failed: "실패",
  unconfirmed: "확인 필요",
};
const timeLabel = (at: number) =>
  new Date(at).toLocaleString(formatLocale(), {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

/** Fetch only while the dialog/history panel is used; never add a TAKE poll. */
export function usePlayoutActivity(
  api: GraphicApi,
  projectId: string,
  refreshKey: string,
  active: boolean,
) {
  const auth = useSyncExternalStore(
    api.session.subscribe,
    api.session.snapshot,
  );
  const allowed = api.allowed("draft.read");
  const scope = `${api.workspace}:${api.owner}:${projectId}`;
  const [result, setResult] = useState<{
    scope: string;
    auth: typeof auth;
    data: PlayoutProjectHistory;
  } | null>(null);
  const [failure, setFailure] = useState<{
    scope: string;
    message: string;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    void refreshKey;
    void attempt;
    if (!active || !allowed) {
      setLoading(false);
      return;
    }
    const abort = new AbortController();
    setLoading(true);
    setFailure(null);
    void api
      .request(`/playout-projects/${encodeURIComponent(projectId)}/history`, {
        signal: abort.signal,
      })
      .then((value) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth)
          setResult({
            scope,
            auth,
            data: playoutProjectHistorySchema.parse(value),
          });
      })
      .catch((e) => {
        if (!abort.signal.aborted && api.session.snapshot() === auth) {
          setResult(null);
          setFailure({ scope, message: messageFor(e) });
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [api, auth, projectId, scope, active, allowed, refreshKey, attempt]);
  return {
    data:
      allowed && result?.scope === scope && result.auth === auth
        ? result.data
        : null,
    error: !allowed
      ? "송출 작업 기록을 확인할 권한이 없습니다."
      : failure?.scope === scope
        ? failure.message
        : "",
    loading,
    refresh: () => retry((n) => n + 1),
  };
}
export type PlayoutActivityState = ReturnType<typeof usePlayoutActivity>;
type ActivityRow = {
  id: string;
  at: number;
  kind: "execution" | "edit";
  action: string;
  target: string;
  details: string;
  status: string;
  actor: string;
};

export function PlayoutActivityList({
  project,
  activity,
  fieldLabels,
  currentActorId,
}: {
  project: PlayoutProject;
  activity: PlayoutActivityState;
  fieldLabels?: ReadonlyMap<string, string>;
  currentActorId?: string;
}) {
  "use memo";
  const tr = useTranslator();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("all");
  const rows = useMemo(() => {
    const names = new Map(
      project.sequences.flatMap((sequence) =>
        [...sequence.blocks, ...(sequence.waiting ?? [])].map((block) => [
          block.id,
          block.usage.title,
        ]),
      ),
    );
    const edits: ActivityRow[] = (activity.data?.items ?? []).map((item) => ({
      id: `edit:${item.id}`,
      at: new Date(item.at).getTime(),
      kind: "edit",
      action: playoutEditLabel(item.action),
      target: item.targetIds?.length
        ? item.targetIds
            .map((id) => names.get(id) ?? "삭제된 그래픽")
            .join(" · ")
        : (project.sequences.find((sequence) => sequence.id === item.sequenceId)
            ?.title ?? project.title),
      details: [
        item.beforeRevision
          ? `r${item.beforeRevision} → r${item.afterRevision}`
          : item.afterRevision
            ? `r${item.afterRevision}`
            : "",
        item.fieldIds?.length
          ? `입력 ${item.fieldIds.length}개 (${item.fieldIds.map((id) => fieldLabels?.get(id) ?? id).join(", ")})`
          : "",
      ]
        .filter(Boolean)
        .join(" · "),
      status: "저장 완료",
      actor:
        item.actorLabel && item.actorLabel !== item.actorId
          ? item.actorLabel
          : item.actorId === currentActorId
            ? "나"
            : "사용자",
    }));
    const executions: ActivityRow[] = (activity.data?.executions ?? []).map(
      (item) => ({
        id: `execution:${item.sessionId}:${item.id}`,
        at: item.acceptedAtMs,
        kind: "execution",
        action: executionLabels[item.kind],
        target: item.targetId
          ? (names.get(item.targetId) ?? item.titles.join(" · ")) || "그래픽"
          : item.titles.join(" · ") || "빈 출력",
        details: [
          item.appliedAtMs !== null
            ? `적용 ${timeLabel(item.appliedAtMs)}`
            : "",
          item.reason ? `사유: ${item.reason}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
        status: statusLabels[item.status],
        actor:
          item.actorLabel !== item.actorId
            ? item.actorLabel
            : item.actorId === currentActorId
              ? "나"
              : "사용자",
      }),
    );
    return [...edits, ...executions].sort(
      (a, b) => b.at - a.at || b.id.localeCompare(a.id),
    );
  }, [project, activity.data, fieldLabels, currentActorId]);
  const filtered = rows.filter(
    (row) =>
      (kind === "all" || kind === row.kind) &&
      (!query.trim() ||
        `${row.action} ${row.target} ${row.details} ${row.actor} ${row.status}`
          .toLocaleLowerCase()
          .includes(query.trim().toLocaleLowerCase())),
  );
  return (
    <section
      className="playout-activity-list"
      aria-label={tr("송출 작업 기록")}
      aria-busy={activity.loading}
    >
      <div className="playout-activity-toolbar">
        <Input
          aria-label={tr("송출 작업 기록 검색")}
          placeholder={tr("작업·그래픽·사용자 검색")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select
          aria-label={tr("송출 작업 종류")}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="all">{tr("전체 작업")}</option>
          <option value="execution">{tr("송출 조작")}</option>
          <option value="edit">{tr("프로젝트 수정")}</option>
        </select>
        <Button
          variant="outline"
          size="sm"
          disabled={activity.loading}
          onClick={activity.refresh}
          aria-label={tr("송출 작업 기록 새로고침")}
        >
          <RefreshCw size={14} />
          {tr(" 새로고침")}
        </Button>
      </div>
      {activity.error && <p role="alert">{activity.error}</p>}
      {activity.loading && (
        <p role="status">{tr("기록을 불러오고 있습니다.")}</p>
      )}
      <ResourceTable
        rows={filtered}
        rowId={(row) => row.id}
        label={tr("송출 작업 기록")}
        resetKey={`${query}:${kind}`}
        columns={[
          {
            id: "at",
            title: "시각",
            value: (row) => row.at,
            render: (row) => (
              <time dateTime={new Date(row.at).toISOString()}>
                {timeLabel(row.at)}
              </time>
            ),
          },
          {
            id: "action",
            title: "작업",
            value: (row) => row.action,
            render: (row) => tr(row.action),
          },
          {
            id: "target",
            title: "대상·변경",
            value: (row) => row.target,
            render: (row) => (
              <span className="playout-activity-target">
                <span>{row.target}</span>
                {row.details && <small>{row.details}</small>}
              </span>
            ),
          },
          {
            id: "status",
            title: "결과",
            value: (row) => row.status,
            render: (row) => tr(row.status),
          },
          { id: "actor", title: "작업자", value: (row) => row.actor },
        ]}
      />
      <p className="playout-activity-caption">
        {tr(
          "최근 송출 조작·프로젝트 수정 각 50건 · 시각은 요청 접수 기준입니다.",
        )}
      </p>
    </section>
  );
}

export function PlayoutActivityDialog({
  open,
  change,
  projectTitle,
  pendingCount = 0,
  children,
}: {
  open: boolean;
  change: (open: boolean) => void;
  projectTitle: string;
  pendingCount?: number;
  children: ReactNode;
}) {
  useLocale();
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="header-notification"
          aria-label={tr("송출 작업 기록 열기{{value0}}", {
            value0: pendingCount ? ` · 미적용 ${pendingCount}개` : "",
          })}
          title={tr("송출 작업 기록")}
        >
          <Bell size={19} />
          {pendingCount > 0 && (
            <span className="header-notification-count" aria-hidden="true">
              {pendingCount > 99 ? "99+" : pendingCount}
            </span>
          )}
        </Button>
      </DialogTrigger>
      <DialogContent className="playout-activity-dialog">
        <DialogHeader>
          <DialogTitle>{tr("송출 작업 기록")}</DialogTitle>
          <DialogDescription>{projectTitle}</DialogDescription>
        </DialogHeader>
        <div className="playout-activity-body">{children}</div>
      </DialogContent>
    </Dialog>
  );
}
