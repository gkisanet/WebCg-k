import {
  type JobRole,
  jobRoleLabels,
  jobRoleSchema,
  type OnboardingReceipt,
  type SessionAccess,
} from "@webcg/contracts";
import {
  ArrowRight,
  ChevronDown,
  KeyRound,
  LogOut,
  Plus,
  Settings2,
  Shield,
  UserCheck,
  Users,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import {
  AccountError,
  accountMessage,
  accountRequest,
} from "../../services/account";
import type { StudioSession } from "../../services/session";
import { AccountOffboarding } from "./AccountOffboarding";
import { WorkspaceManagement } from "./WorkspaceManagement";

type Workspace = SessionAccess["workspaces"][number];
type Pending = {
  path: string;
  body: unknown;
  key: string;
  label: string;
  code?: string;
};
type Invitation = {
  id: string;
  access: "viewer" | "contributor";
  expiresAt: string;
};

export function JobSelect({
  value,
  onChange,
  disabled = false,
  label = tr("내 직종"),
}: {
  value: JobRole;
  onChange: (role: JobRole) => void;
  disabled?: boolean;
  label?: string;
}) {
  useLocale();
  return (
    <label className="connected-field-label">
      <span className="connected-field-title">{label}</span>
      <select
        aria-label={label}
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(jobRoleSchema.parse(e.target.value))}
        className="connected-select"
      >
        {jobRoleSchema.options.map((role) => (
          <option key={role} value={role}>
            {tr(jobRoleLabels[role])}
          </option>
        ))}
      </select>
    </label>
  );
}

function JobForm({
  workspace,
  disabled,
  write,
}: {
  workspace: Workspace;
  disabled: boolean;
  write: (p: Omit<Pending, "key">) => void;
}) {
  useLocale();
  const [role, setRole] = useState<JobRole>(workspace.jobRole ?? "other");
  const isChanged = role !== workspace.jobRole;
  return (
    <form
      className="connected-job-form"
      onSubmit={(e) => {
        e.preventDefault();
        write({
          path: `/workspaces/${encodeURIComponent(workspace.id)}/my-job`,
          body: { jobRole: role, expectedRevision: workspace.jobRevision ?? 0 },
          get label() {
            return tr("직종을 저장했습니다.");
          },
        });
      }}
    >
      <div className="connected-job-form-row">
        <JobSelect value={role} onChange={setRole} disabled={disabled} />
        <Button
          type="submit"
          variant="outline"
          disabled={disabled || !isChanged}
          className="connected-job-save-btn"
        >
          {tr("직종 저장")}
        </Button>
      </div>
    </form>
  );
}

export function Onboarding({
  session,
  owner,
  access,
  accountLabel,
  variant = "settings",
  activeWorkspaceId,
}: {
  session: StudioSession;
  owner: string;
  access: SessionAccess | null;
  accountLabel?: string;
  /** "first-run": 초간단 1칸 진입(직종 선택 제거). "settings": /workspaces/ 내부 관리 콘솔. */
  variant?: "first-run" | "settings";
  activeWorkspaceId?: string;
}) {
  useLocale();
  const [mode, setMode] = useState<"create" | "join" | null>(
    variant === "first-run" ? "create" : null,
  );
  const [name, setName] = useState(""),
    [outlet, setOutlet] = useState("");
  const [role, setRole] = useState<JobRole>("producer"),
    [code, setCode] = useState("");
  const [pending, setPending] = useState<Pending | null>(null),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [manage, setManage] = useState<string | null>(null),
    [inviteAccess, setInviteAccess] = useState<"viewer" | "contributor">(
      "viewer",
    );
  const [issued, setIssued] = useState<{
    code: string;
    expiresAt: string;
    workspaceId: string;
  } | null>(null);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [invitationVersion, setInvitationVersion] = useState(0);

  const retainedAccess = useRef(access);
  if (access) retainedAccess.current = access;
  const displayedAccess = access ?? retainedAccess.current;
  const live = useRef(true),
    running = useRef(false);

  useEffect(
    () => () => {
      live.current = false;
    },
    [],
  );

  useEffect(() => {
    void invitationVersion;
    let current = true;
    setInvitations([]);
    if (manage && access)
      void accountRequest<{ items: Invitation[] }>(
        session,
        owner,
        `/workspaces/${encodeURIComponent(manage)}/invitations`,
      )
        .then((r) => {
          if (current) setInvitations(r.items);
        })
        .catch((e) => {
          if (current) setError(accountMessage(e));
        });
    return () => {
      current = false;
    };
  }, [session, owner, manage, access, invitationVersion]);

  const execute = async (command: Pending) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await accountRequest<OnboardingReceipt>(
        session,
        owner,
        command.path,
        command.body,
        command.key,
      );
      if (!live.current) return;
      setPending(null);
      setMessage(command.label);
      if (command.code && result.expiresAt)
        setIssued({
          code: command.code,
          expiresAt: result.expiresAt,
          workspaceId: result.workspaceId,
        });
      if (
        command.path === "/workspaces" ||
        command.path === "/workspace-joins"
      ) {
        if (variant === "settings") setMode(null);
        setName("");
        setOutlet("");
        setCode("");
      }
      if (command.path.endsWith("/revoke")) setIssued(null);
      if (/\/invitations(?:\/[^/]+\/revoke)?$/.test(command.path))
        setInvitationVersion((version) => version + 1);
      await session.retry();
    } catch (e) {
      if (!live.current) return;
      setError(accountMessage(e));
      if (e instanceof AccountError && !e.uncertain) {
        setPending(null);
        if (e.code === "revision_conflict" || e.code === "forbidden")
          await session.retry();
      }
    } finally {
      running.current = false;
      if (live.current) setBusy(false);
    }
  };

  const write = (input: Omit<Pending, "key">) => {
    if (pending || running.current) return;
    const command = { ...input, key: crypto.randomUUID() };
    setPending(command);
    void execute(command);
  };

  const disabled = busy || !!pending;

  if (displayedAccess?.suspended)
    return (
      <div className="connected-onboarding">
        <p role="status">
          {tr("사용 중지된 계정입니다. 방송 자료는 보존되어 있습니다.")}
        </p>
        <AccountOffboarding session={session} owner={owner} />
        <Button variant="ghost" onClick={() => void session.signOut()}>
          {tr("로그아웃")}
        </Button>
      </div>
    );

  // 1. 첫 진입 모드(로그인 직후 워크스페이스가 0개일 때만 표시):
  // 직종·매체·초대관리 없이 '작업공간 이름' 1칸으로 즉시 시작합니다.
  if (variant === "first-run") {
    const firstMode = mode ?? "create";
    return (
      <div className="connected-onboarding connected-onboarding-first">
        {accountLabel && <p className="connected-account">{accountLabel}</p>}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{tr(error)}</p>}
        {pending && !busy && (
          <Button onClick={() => void execute(pending)}>
            {tr("기존 요청 확인")}
          </Button>
        )}

        <form
          className="connected-first-run-form"
          aria-label={
            firstMode === "create"
              ? tr("워크스페이스 생성")
              : tr("워크스페이스 참여")
          }
          onSubmit={(e) => {
            e.preventDefault();
            const trimmedName = name.trim();
            write(
              firstMode === "create"
                ? {
                    path: "/workspaces",
                    body: {
                      name: trimmedName,
                      outlet: outlet.trim() || trimmedName,
                      jobRole: "producer",
                    },
                    get label() {
                      return tr("작업공간을 만들었습니다.");
                    },
                  }
                : {
                    path: "/workspace-joins",
                    body: { code: code.trim(), jobRole: "producer" },
                    get label() {
                      return tr("작업공간에 참여했습니다.");
                    },
                  },
            );
          }}
        >
          {firstMode === "create" ? (
            <label htmlFor="workspace-name" className="connected-field-label">
              <span className="connected-field-title">
                {tr("작업공간 이름")}
              </span>
              <Input
                id="workspace-name"
                required
                maxLength={80}
                placeholder={tr("예: 내 라이브 스튜디오, 뉴스 제작실")}
                value={name}
                disabled={disabled}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
          ) : (
            <label htmlFor="join-code" className="connected-field-label">
              <span className="connected-field-title">{tr("초대 코드")}</span>
              <Input
                id="join-code"
                required
                pattern="[a-f0-9]{64}"
                maxLength={64}
                placeholder={tr("전달받은 64자리 초대 코드 붙여넣기")}
                value={code}
                disabled={disabled}
                onChange={(e) => setCode(e.target.value.trim())}
              />
            </label>
          )}

          <Button type="submit" disabled={disabled}>
            {busy
              ? tr("준비 중…")
              : firstMode === "create"
                ? tr("스튜디오 시작하기")
                : tr("초대 코드로 입장")}
            <ArrowRight size={16} />
          </Button>
        </form>

        <div className="login-auth-switch">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => setMode(firstMode === "create" ? "join" : "create")}
          >
            {firstMode === "create"
              ? tr("초대 코드로 합류하기")
              : tr("새 작업공간 직접 만들기")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() =>
              void session.signOut().catch((e) => setError(accountMessage(e)))
            }
          >
            <LogOut size={14} />
            {tr("로그아웃")}
          </Button>
        </div>
      </div>
    );
  }

  // 2. 앱 내부 설정 모드 (/workspaces/):
  // 데스크탑 2컬럼 레이아웃으로 공간 전환, 직종 변경, 멤버·초대 관리, 계정 관리를 체계적으로 제공합니다.
  return (
    <div className="connected-onboarding connected-onboarding-settings">
      <div className="connected-settings-topbar">
        <div className="connected-settings-account">
          <strong>{accountLabel ?? owner}</strong>
          <span>
            {tr("소속 작업공간 {{value0}}개", {
              value0: displayedAccess?.workspaces.length ?? 0,
            })}
          </span>
        </div>
        <div className="connected-onboarding-actions">
          <Button
            variant={mode === "create" ? "default" : "outline"}
            size="sm"
            disabled={disabled}
            onClick={() => setMode(mode === "create" ? null : "create")}
          >
            <Plus size={15} />
            {tr("새 공간 만들기")}
          </Button>
          <Button
            variant={mode === "join" ? "default" : "outline"}
            size="sm"
            disabled={disabled}
            onClick={() => setMode(mode === "join" ? null : "join")}
          >
            <Users size={15} />
            {tr("초대로 참여")}
          </Button>
        </div>
      </div>

      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{tr(error)}</p>}
      {pending && !busy && (
        <Button onClick={() => void execute(pending)}>
          {tr("기존 요청 확인")}
        </Button>
      )}

      {mode && (
        <form
          className="connected-onboarding-form"
          aria-label={
            mode === "create"
              ? tr("워크스페이스 생성")
              : tr("워크스페이스 참여")
          }
          onSubmit={(e) => {
            e.preventDefault();
            const trimmedName = name.trim();
            write(
              mode === "create"
                ? {
                    path: "/workspaces",
                    body: {
                      name: trimmedName,
                      outlet: outlet.trim() || trimmedName,
                      jobRole: role,
                    },
                    get label() {
                      return tr("작업공간을 만들었습니다.");
                    },
                  }
                : {
                    path: "/workspace-joins",
                    body: { code: code.trim(), jobRole: role },
                    get label() {
                      return tr("작업공간에 참여했습니다.");
                    },
                  },
            );
          }}
        >
          <div className="connected-form-header">
            <h2>
              {mode === "create"
                ? tr("새 워크스페이스")
                : tr("워크스페이스 참여")}
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="connected-form-close-btn"
              onClick={() => setMode(null)}
            >
              {tr("닫기")}
            </Button>
          </div>
          <div className="connected-form-grid">
            {mode === "create" ? (
              <>
                <label
                  htmlFor="workspace-name"
                  className="connected-field-label"
                >
                  <span className="connected-field-title">
                    {tr("워크스페이스 이름")}
                  </span>
                  <Input
                    id="workspace-name"
                    required
                    maxLength={80}
                    value={name}
                    disabled={disabled}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
                <label
                  htmlFor="workspace-outlet"
                  className="connected-field-label"
                >
                  <span className="connected-field-title">
                    {tr("매체 이름")}
                  </span>
                  <Input
                    id="workspace-outlet"
                    maxLength={80}
                    placeholder={tr("예: 뉴스채널 (미입력 시 공간명 사용)")}
                    value={outlet}
                    disabled={disabled}
                    onChange={(e) => setOutlet(e.target.value)}
                  />
                </label>
              </>
            ) : (
              <label htmlFor="join-code" className="connected-field-label">
                <span className="connected-field-title">{tr("초대 코드")}</span>
                <Input
                  id="join-code"
                  required
                  pattern="[a-f0-9]{64}"
                  maxLength={64}
                  value={code}
                  disabled={disabled}
                  onChange={(e) => setCode(e.target.value.trim())}
                />
              </label>
            )}
            <JobSelect value={role} onChange={setRole} disabled={disabled} />
          </div>
          <div className="connected-form-actions">
            <Button disabled={disabled} className="connected-form-submit-btn">
              {busy
                ? tr("저장 중…")
                : mode === "create"
                  ? tr("공간 생성")
                  : tr("공간 참여")}
            </Button>
          </div>
        </form>
      )}

      <div className="connected-workspaces connected-workspaces-grid">
        {displayedAccess?.workspaces.map((w) => {
          const isCurrent = activeWorkspaceId === w.id;
          return (
            <article
              className="connected-workspace-card"
              data-current={isCurrent ? "true" : "false"}
              key={w.id}
            >
              <div className="connected-workspace-card-header">
                <div className="connected-workspace-title-row">
                  <strong className="connected-workspace-name">
                    {w.name ?? w.id}
                  </strong>
                  {isCurrent && (
                    <span className="connected-current-badge">
                      {tr("현재 공간")}
                    </span>
                  )}
                  {w.outlet && w.outlet !== w.name && (
                    <span className="connected-outlet-badge">{w.outlet}</span>
                  )}
                </div>
                <div className="connected-role-tag">
                  {tr(jobRoleLabels[w.jobRole ?? "other"])} ·{" "}
                  {w.canManage
                    ? tr("공간 관리자")
                    : w.capabilities.includes("cuesheet.edit")
                      ? tr("제작 참여")
                      : tr("열람")}
                </div>
              </div>
              {w.state && w.state !== "active" ? (
                <Button disabled className="connected-workspace-open-btn">
                  {tr("폐쇄된 작업공간")}
                </Button>
              ) : (
                <Button
                  asChild
                  variant={isCurrent ? "outline" : "default"}
                  className="connected-workspace-open-btn"
                >
                  <a href={`/dashboard/?workspace=${encodeURIComponent(w.id)}`}>
                    {isCurrent ? tr("대시보드로 이동") : tr("작업공간 열기")}
                    <ArrowRight size={15} />
                  </a>
                </Button>
              )}
              <details className="connected-workspace-settings-details">
                <summary className="connected-workspace-settings-summary">
                  <span className="connected-summary-label">
                    <Settings2 size={14} />
                    <span>{tr("직종 및 공간 설정")}</span>
                  </span>
                  <ChevronDown
                    size={14}
                    className="connected-summary-chevron"
                  />
                </summary>
                <div className="connected-workspace-settings-panel">
                  <div className="connected-settings-section">
                    <div className="connected-settings-title">
                      <UserCheck size={14} />
                      <span>{tr("내 직종 설정")}</span>
                    </div>
                    <JobForm
                      key={`${w.id}:${w.jobRevision ?? 0}`}
                      workspace={w}
                      disabled={
                        disabled ||
                        (w.state !== undefined && w.state !== "active")
                      }
                      write={write}
                    />
                  </div>
                  {w.canManage && (
                    <div className="connected-settings-section connected-admin-section">
                      <div className="connected-settings-title">
                        <Shield size={14} />
                        <span>{tr("멤버 및 초대 관리")}</span>
                      </div>
                      <WorkspaceManagement
                        session={session}
                        owner={owner}
                        workspaceId={w.id}
                      />
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={
                          disabled ||
                          (w.state !== undefined && w.state !== "active")
                        }
                        className="connected-manage-trigger-btn"
                        onClick={() => {
                          setManage(manage === w.id ? null : w.id);
                          setIssued(null);
                        }}
                      >
                        <Users size={14} />
                        {tr("멤버 초대 관리")}
                      </Button>
                      {manage === w.id && (
                        <section
                          className="connected-invitations"
                          aria-label={tr("멤버 초대 관리")}
                        >
                          <p className="connected-invite-desc">
                            {tr(
                              "초대는 24시간 동안 한 명이 사용할 수 있습니다.",
                            )}
                          </p>
                          <label className="connected-field-label">
                            <span className="connected-field-title">
                              {tr("초대 권한")}
                            </span>
                            <select
                              aria-label={tr("초대 권한")}
                              value={inviteAccess}
                              disabled={disabled}
                              className="connected-select"
                              onChange={(e) =>
                                setInviteAccess(
                                  e.target.value === "contributor"
                                    ? "contributor"
                                    : "viewer",
                                )
                              }
                            >
                              <option value="viewer">
                                {tr("열람 — 보기만")}
                              </option>
                              <option value="contributor">
                                {tr("제작 참여 — 편집·게시·송출 준비")}
                              </option>
                            </select>
                          </label>
                          <Button
                            disabled={disabled}
                            size="sm"
                            className="connected-create-invite-btn"
                            onClick={() => {
                              const next = Array.from(
                                crypto.getRandomValues(new Uint8Array(32)),
                                (n) => n.toString(16).padStart(2, "0"),
                              ).join("");
                              write({
                                path: `/workspaces/${encodeURIComponent(w.id)}/invitations`,
                                body: { code: next, access: inviteAccess },
                                code: next,
                                get label() {
                                  return tr(
                                    "초대 코드를 만들었습니다. 참여할 사람에게 직접 전달해 주세요.",
                                  );
                                },
                              });
                            }}
                          >
                            <KeyRound size={14} />
                            {tr("초대 코드 만들기")}
                          </Button>
                          {issued?.workspaceId === w.id && (
                            <label
                              htmlFor="issued-code"
                              className="connected-field-label connected-issued-code-label"
                            >
                              <span className="connected-field-title">
                                {tr("새 초대 코드")}
                              </span>
                              <Input
                                id="issued-code"
                                readOnly
                                value={issued.code}
                                className="connected-issued-code-input"
                                onFocus={(e) => e.target.select()}
                              />
                              <small className="connected-issued-code-hint">
                                {tr(
                                  "{{value0}}까지 · 화면을 나가면 코드를 다시 볼 수 없습니다.",
                                  {
                                    value0: new Date(
                                      issued.expiresAt,
                                    ).toLocaleString("ko-KR"),
                                  },
                                )}
                              </small>
                            </label>
                          )}
                          {invitations.length > 0 && (
                            <div className="connected-invitation-list-wrap">
                              <span className="connected-invitation-list-heading">
                                {tr("발급된 초대 목록 ({{value0}})", {
                                  value0: invitations.length,
                                })}
                              </span>
                              <ul className="connected-invitation-list">
                                {invitations.map((i) => (
                                  <li
                                    key={i.id}
                                    className="connected-invitation-item"
                                  >
                                    <div className="connected-invitation-info">
                                      <span className="connected-invitation-badge">
                                        {i.access === "viewer"
                                          ? tr("열람")
                                          : tr("제작 참여")}
                                      </span>
                                      <span className="connected-invitation-time">
                                        {tr("{{value0}}까지", {
                                          value0: new Date(
                                            i.expiresAt,
                                          ).toLocaleString("ko-KR"),
                                        })}
                                      </span>
                                    </div>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      disabled={disabled}
                                      className="connected-revoke-btn"
                                      onClick={() =>
                                        write({
                                          path: `/workspaces/${encodeURIComponent(w.id)}/invitations/${i.id}/revoke`,
                                          body: {},
                                          get label() {
                                            return tr("초대를 취소했습니다.");
                                          },
                                        })
                                      }
                                    >
                                      {tr("초대 취소")}
                                    </Button>
                                  </li>
                                ))}
                              </ul>
                            </div>
                          )}
                        </section>
                      )}
                    </div>
                  )}
                </div>
              </details>
            </article>
          );
        })}
      </div>

      {displayedAccess?.nextCursor && (
        <Button
          variant="outline"
          disabled={disabled}
          onClick={() =>
            void session.more().catch((e) => setError(accountMessage(e)))
          }
        >
          {tr("작업공간 더 보기")}
        </Button>
      )}

      <footer className="connected-account-footer">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() =>
            void session.signOut().catch((e) => setError(accountMessage(e)))
          }
        >
          <LogOut size={15} />
          {tr("로그아웃")}
        </Button>
        <AccountOffboarding session={session} owner={owner} />
      </footer>
    </div>
  );
}
