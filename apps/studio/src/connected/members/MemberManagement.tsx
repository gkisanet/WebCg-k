import type { PaginationState, SortingState } from "@tanstack/react-table";
import {
  capabilities,
  hasAutomaticPlayoutQualification,
  invitationPageSchema,
  type JobRole,
  jobRoleLabels,
  jobRoleSchema,
  type ManagedMember,
  managedMemberPageSchema,
} from "@webcg/contracts";
import { Copy, Plus, RefreshCw, Search, Users } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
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
import {
  CollectionPaginationSurface,
  CollectionTableSurface,
  useCollectionTableSurface,
} from "../../features/library/CollectionTableSurface";
import { tr, useLocale } from "../../i18n";
import type { Item } from "../../model";
import { AccountError, accountMessage } from "../../services/account";
import { type GraphicApi, messageFor } from "../../services/api";
import { useWorkspaceApi } from "../context";
import {
  invitationCode,
  type MemberCommand,
  type PendingMemberCommand,
  recoverMemberCommand,
  restoreMemberCommand,
  sendMemberCommand,
} from "./member-management-client";
import "./members.css";

const capabilityLabels: Record<(typeof capabilities)[number], string> = {
  "draft.read": "작업공간 조회",
  "draft.edit": "방송 그래픽 편집",
  "graphic.publish": "방송 그래픽 게시",
  "graphic.share": "자산 전체 공유",
  "graphic.fork": "전체 공유 가져오기",
  "cuesheet.edit": "큐시트 편집",
  "playout.edit": "송출 프로젝트 편집",
  "asset.use": "자산 사용",
  "asset.upload": "자산 업로드",
  "font.register": "서체 등록",
  "playout.rehearse": "송출 조작 자격 (명시적 허용)",
};
type Invitation = {
  id: string;
  access: "viewer" | "contributor";
  expiresAt: string;
};

export function MemberManagement() {
  useLocale();
  const api = useWorkspaceApi();
  return (
    <MemberManagementSurface key={`${api.owner}:${api.workspace}`} api={api} />
  );
}

function MemberManagementSurface({ api }: { api: GraphicApi }) {
  useLocale();
  const storageKey = `webcg:members:pending:${api.owner}:${api.workspace}`;
  const [pending, setPending] = useState<PendingMemberCommand | null>(() => {
    try {
      return restoreMemberCommand(sessionStorage.getItem(storageKey));
    } catch {
      return null;
    }
  });
  const [members, setMembers] = useState<ManagedMember[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(false);
  const [error, setError] = useState(""),
    [message, setMessage] = useState("");
  const [loadError, setLoadError] = useState("");
  const [query, setQuery] = useState(""),
    [roleFilter, setRoleFilter] = useState("all");
  const [sorting, setSorting] = useState<SortingState>([]);
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  });
  const [selected, setSelected] = useState<ManagedMember | null>(null);
  const [jobRole, setJobRole] = useState<JobRole>("other");
  const [grants, setGrants] = useState<string[]>([]);
  const [revoke, setRevoke] = useState(false),
    [inviteOpen, setInviteOpen] = useState(false);
  const [inviteAccess, setInviteAccess] = useState<"viewer" | "contributor">(
    "viewer",
  );
  const [issued, setIssued] = useState<{
    code: string;
    expiresAt: string;
  } | null>(null);
  const [unknown, setUnknown] = useState(false);
  const memberOpener = useRef<HTMLElement | null>(null);
  const inviteOpener = useRef<HTMLElement | null>(null);
  const drafts = useRef(
    new Map<
      string,
      {
        revision: number;
        authorityRevision: number;
        jobRole: JobRole;
        grants: string[];
      }
    >(),
  );
  const running = useRef(false),
    live = useRef(true),
    readGeneration = useRef(0);
  const refresh = useCallback(async () => {
    const generation = ++readGeneration.current;
    setLoading(true);
    setLoadError("");
    try {
      const [all, invites] = await Promise.all([
        (async () => {
          const items: ManagedMember[] = [];
          let after: string | null = null;
          do {
            const page = managedMemberPageSchema.parse(
              await api.request(
                `/member-management?limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`,
              ),
            );
            items.push(...page.items);
            after = page.nextCursor;
          } while (after);
          return items;
        })(),
        api
          .request("/invitations")
          .then((value) => invitationPageSchema.parse(value)),
      ]);
      if (live.current && generation === readGeneration.current) {
        setMembers(all);
        setInvitations(invites.items);
      }
    } catch (e) {
      if (live.current && generation === readGeneration.current)
        setLoadError(messageFor(e));
    } finally {
      if (live.current && generation === readGeneration.current)
        setLoading(false);
    }
  }, [api]);
  useEffect(() => {
    live.current = true;
    void refresh();
    const onFocus = () => {
      void api.session.retry();
      void refresh();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      live.current = false;
      window.removeEventListener("focus", onFocus);
    };
  }, [api, refresh]);

  function retain(value: PendingMemberCommand | null) {
    // A tab-local journal retains the original key/body after a lost response or reload.
    if (value) sessionStorage.setItem(storageKey, JSON.stringify(value));
    else sessionStorage.removeItem(storageKey);
    setPending(value);
  }
  async function execute(command: PendingMemberCommand, recover = false) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = recover
        ? await recoverMemberCommand(api, command)
        : await sendMemberCommand(api, command);
      if (!live.current) return;
      if (!result) {
        setUnknown(true);
        setMessage(
          "아직 처리 결과가 없습니다. 같은 요청 재시도로 원래 요청만 다시 보낼 수 있습니다.",
        );
        return;
      }
      if (
        command.command.kind === "invite" &&
        "expiresAt" in result &&
        typeof result.expiresAt === "string"
      ) {
        setIssued({
          code: command.command.body.code,
          expiresAt: result.expiresAt,
        });
        setInviteOpen(true);
      }
      if (command.command.kind === "cancel") setIssued(null);
      retain(null);
      setUnknown(false);
      setSelected(null);
      setRevoke(false);
      setMessage(
        command.command.kind === "invite"
          ? "초대 코드를 만들었습니다."
          : command.command.kind === "cancel"
            ? "초대를 취소했습니다."
            : command.command.kind === "revoke"
              ? "구성원의 작업공간 접근을 회수했습니다."
              : "구성원 권한을 저장했습니다.",
      );
      await refresh();
      await api.session.retry();
    } catch (e) {
      if (!live.current) return;
      setError(
        e instanceof AccountError
          ? e.code === "revision_conflict"
            ? "다른 창에서 구성원 정보가 변경되었습니다. 창을 닫고 최신 구성원을 다시 선택해 주세요."
            : e.code === "resource_in_use"
              ? "이 구성원의 송출이 진행 중입니다. 출력을 종료하고 조작권을 반납한 뒤 다시 회수해 주세요."
              : e.code === "not_found"
                ? "현재 작업공간에서 구성원을 찾을 수 없습니다. 목록을 다시 확인해 주세요."
                : accountMessage(e)
          : "결과를 확인하지 못했습니다. 결과 확인으로 기존 요청을 확인해 주세요.",
      );
      if (e instanceof AccountError && !e.uncertain) {
        retain(null);
        setUnknown(false);
        await refresh();
      }
    } finally {
      running.current = false;
      if (live.current) setBusy(false);
    }
  }
  function write(command: MemberCommand) {
    if (pending || running.current) return;
    const value = { key: crypto.randomUUID(), command };
    try {
      retain(value);
    } catch {
      setError(
        "요청 복구 정보를 보관할 수 없습니다. 브라우저의 세션 저장소 사용을 허용해 주세요.",
      );
      return;
    }
    setUnknown(false);
    void execute(value);
  }
  const disabled = busy || !!pending;
  const workspaceName =
    api.session
      .snapshot()
      .access?.workspaces.find((w) => w.id === api.workspace)?.name ??
    api.workspace;
  const items: Item[] = members.map((member) => ({
    id: member.actorId,
    title: member.label,
    owner: member.isOwner ? "소유자" : "구성원",
    program: member.jobRole,
    status: "활성",
    date: "",
    detail: "",
    variant: 0,
  }));
  const memberById = new Map(members.map((m) => [m.actorId, m]));
  function openMember(item: Item) {
    const member = memberById.get(item.id);
    if (!member || disabled) return;
    memberOpener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setSelected(member);
    const draft = drafts.current.get(member.actorId);
    const retained =
      draft?.revision === member.revision &&
      draft.authorityRevision === member.authorityRevision
        ? draft
        : null;
    setJobRole(retained?.jobRole ?? member.jobRole);
    setGrants(retained?.grants ?? member.capabilities);
    setRevoke(false);
    setError("");
  }
  function closeMember() {
    if (disabled) return;
    if (selected)
      drafts.current.set(selected.actorId, {
        revision: selected.revision,
        authorityRevision: selected.authorityRevision,
        jobRole,
        grants,
      });
    setSelected(null);
  }
  const model = useCollectionTableSurface({
    items,
    filter: {
      query,
      archive: "all",
      program: roleFilter,
      status: "all",
      dateFrom: "",
      dateTo: "",
      undated: true,
    },
    sorting,
    pagination,
    onSortingChange: setSorting,
    onPaginationChange: setPagination,
    customColumns: [
      {
        id: "name",
        get label() {
          return tr("이름");
        },
        width: 240,
        render: (item) => (
          <button
            type="button"
            className="table-title"
            disabled={disabled}
            onClick={() => openMember(item)}
          >
            <Users size={16} />
            <strong>{item.title}</strong>
          </button>
        ),
      },
      {
        id: "program",
        get label() {
          return tr("업무 역할");
        },
        width: 130,
        value: (item) => jobRoleLabels[item.program as JobRole],
        render: (item) => jobRoleLabels[item.program as JobRole],
      },
      {
        id: "owner",
        get label() {
          return tr("관리 권한");
        },
        width: 110,
        render: (item) => item.owner,
      },
      {
        id: "workspace",
        get label() {
          return tr("작업공간");
        },
        width: 160,
        value: () => workspaceName,
        render: () => workspaceName,
      },
      {
        id: "status",
        get label() {
          return tr("상태");
        },
        width: 75,
        render: () => "활성",
      },
      {
        id: "open",
        get label() {
          return tr("상세");
        },
        width: 100,
        render: (item) => (
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            onClick={() => openMember(item)}
            aria-label={tr("{{value0}} 권한 보기", { value0: item.title })}
          >
            {tr("권한 보기")}
          </Button>
        ),
      },
    ],
  });
  return (
    <section className="page members-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">{tr("운영 관리")}</div>
          <h1>{tr("구성원·권한")}</h1>
          <p>
            {tr("{{value0}} 구성원과 맡은 업무를 관리합니다.", {
              value0: workspaceName,
            })}
          </p>
        </div>
        <div className="members-actions">
          <Button
            variant="outline"
            disabled={loading || disabled}
            onClick={() => void refresh()}
          >
            <RefreshCw size={16} />
            {tr("새로고침")}
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              inviteOpener.current =
                document.activeElement instanceof HTMLElement
                  ? document.activeElement
                  : null;
              setInviteOpen(true);
              setError("");
            }}
          >
            <Plus size={16} />
            {tr("구성원 초대")}
          </Button>
        </div>
      </div>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{tr(error)}</p>}
      {pending && (
        <div className="panel members-recovery" role="status">
          <p>
            {tr(
              "처리 결과를 확인할 요청이 있습니다. 확인 전까지 추가 변경을 잠급니다.",
            )}
          </p>
          <Button disabled={busy} onClick={() => void execute(pending, true)}>
            {tr("결과 확인")}
          </Button>
          {unknown && (
            <Button disabled={busy} onClick={() => void execute(pending)}>
              {tr("같은 요청 재시도")}
            </Button>
          )}
        </div>
      )}
      <div className="collection-toolbar">
        <label className="members-search" htmlFor="member-search">
          <Search size={16} />
          <Input
            id="member-search"
            aria-label={tr("구성원 검색")}
            placeholder={tr("이름 검색")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPagination({ ...pagination, pageIndex: 0 });
            }}
          />
        </label>
        <label>
          {tr("직종")}{" "}
          <select
            aria-label={tr("직종 필터")}
            value={roleFilter}
            onChange={(e) => {
              setRoleFilter(e.target.value);
              setPagination({ ...pagination, pageIndex: 0 });
            }}
          >
            <option value="all">{tr("모든 직종")}</option>
            {jobRoleSchema.options.map((role) => (
              <option key={role} value={role}>
                {tr(jobRoleLabels[role])}
              </option>
            ))}
          </select>
        </label>
      </div>
      {loadError ? (
        <div role="alert">
          <p>{tr(loadError)}</p>
          <Button variant="outline" onClick={() => void refresh()}>
            {tr("다시 불러오기")}
          </Button>
        </div>
      ) : loading && members.length === 0 ? (
        <p role="status">{tr("구성원을 불러오고 있습니다.")}</p>
      ) : (
        <>
          <CollectionTableSurface model={model} label={tr("구성원")} />
          {!model.table.getRowModel().rows.length && (
            <p role="status">{tr("조건에 맞는 구성원이 없습니다.")}</p>
          )}
          <CollectionPaginationSurface model={model} label={tr("구성원")} />
        </>
      )}
      <section className="panel members-invitations">
        <div className="section-heading">
          <div>
            <h2>{tr("발급된 초대")}</h2>
            <p>
              {tr(
                "24시간 동안 한 명만 사용할 수 있습니다. 참여자는 작업공간의 ‘초대로 참여’에서 코드를 입력합니다.",
              )}
            </p>
          </div>
        </div>
        {!invitations.length && <p>{tr("사용 가능한 초대가 없습니다.")}</p>}
        <ul>
          {invitations.map((invitation) => (
            <li key={invitation.id}>
              <span>
                {tr("{{value0}}{{value1}}· {{value2}}까지", {
                  value0:
                    invitation.access === "viewer"
                      ? tr("조회·자산 사용")
                      : tr("제작 참여"),
                  value1: " ",
                  value2: new Date(invitation.expiresAt).toLocaleString(
                    "ko-KR",
                  ),
                })}
              </span>
              <Button
                variant="outline"
                disabled={disabled}
                onClick={() =>
                  write({
                    kind: "cancel",
                    invitationId: invitation.id,
                    body: {},
                  })
                }
              >
                {tr("초대 취소")}
              </Button>
            </li>
          ))}
        </ul>
      </section>
      <Dialog
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) closeMember();
        }}
      >
        <DialogContent
          className="members-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = memberOpener.current;
            if (target?.isConnected) target.focus();
            else document.getElementById("member-search")?.focus();
          }}
          showCloseButton={!disabled}
          onEscapeKeyDown={(event) => {
            if (disabled) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {selected?.label} · {revoke ? tr("접근 회수") : tr("직종·권한")}
            </DialogTitle>
            <DialogDescription>
              {tr(
                "관리 권한은 작업공간 소유자에게 있습니다. 직종과 기능 권한, 송출 세션 조작권은 별도로 적용됩니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          {error && <p role="alert">{tr(error)}</p>}
          {pending && (
            <Button disabled={busy} onClick={() => void execute(pending, true)}>
              {tr("결과 확인")}
            </Button>
          )}
          {pending && unknown && (
            <Button disabled={busy} onClick={() => void execute(pending)}>
              {tr("같은 요청 재시도")}
            </Button>
          )}
          {selected?.isOwner ? (
            <p>
              {tr(
                "소유자의 접근·권한은 이 화면에서 변경할 수 없습니다. 내 직종은 작업공간 화면에서 변경할 수 있습니다.",
              )}
            </p>
          ) : revoke ? (
            <p>
              {tr(
                "{{value0}}님의 작업공간 접근을 회수합니다. 다시 참여하려면 새 초대가 필요합니다. 기존 제작 자료는 보존됩니다.",
                { value0: selected?.label },
              )}
            </p>
          ) : (
            <>
              <label>
                {tr("직종")}
                <select
                  aria-label={tr("구성원 직종")}
                  value={jobRole}
                  disabled={disabled}
                  onChange={(e) =>
                    setJobRole(jobRoleSchema.parse(e.target.value))
                  }
                >
                  {jobRoleSchema.options.map((role) => (
                    <option key={role} value={role}>
                      {tr(jobRoleLabels[role])}
                    </option>
                  ))}
                </select>
              </label>
              <fieldset disabled={disabled} className="members-capabilities">
                <legend>{tr("기능 권한")}</legend>
                {capabilities.map((capability) => (
                  <label key={capability}>
                    <input
                      type="checkbox"
                      checked={grants.includes(capability)}
                      disabled={capability === "draft.read"}
                      onChange={(e) =>
                        setGrants(
                          e.target.checked
                            ? [...grants, capability]
                            : grants.filter((cap) => cap !== capability),
                        )
                      }
                    />
                    {tr(capabilityLabels[capability])}
                  </label>
                ))}
              </fieldset>
              <p>
                {tr(
                  "디자이너·송출 운영은 직종에 따라 송출 조작 자격이 자동 부여됩니다. 실제 조작은 세션 조작권을 가져온 뒤 가능합니다.",
                )}
                {hasAutomaticPlayoutQualification(jobRole) &&
                  tr(" 현재 선택한 직종에 자동 자격이 적용됩니다.")}
              </p>
            </>
          )}
          <DialogFooter>
            {selected && !selected.isOwner && (
              <>
                <Button
                  variant="outline"
                  disabled={disabled}
                  onClick={() => setRevoke(!revoke)}
                >
                  {revoke ? tr("권한 편집으로") : tr("접근 회수")}
                </Button>
                <Button
                  disabled={disabled}
                  onClick={() =>
                    write(
                      revoke
                        ? {
                            kind: "revoke",
                            actorId: selected.actorId,
                            body: {
                              expectedRevision: selected.revision,
                              expectedAuthorityRevision:
                                selected.authorityRevision,
                            },
                          }
                        : {
                            kind: "save",
                            actorId: selected.actorId,
                            body: {
                              expectedRevision: selected.revision,
                              expectedAuthorityRevision:
                                selected.authorityRevision,
                              jobRole,
                              capabilities: capabilities.filter((cap) =>
                                grants.includes(cap),
                              ),
                            },
                          },
                    )
                  }
                >
                  {busy
                    ? tr("처리 중…")
                    : revoke
                      ? tr("접근 회수 확인")
                      : tr("권한 저장")}
                </Button>
              </>
            )}
            <Button variant="outline" disabled={disabled} onClick={closeMember}>
              {tr("닫기")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={inviteOpen}
        onOpenChange={(open) => {
          if (!disabled) setInviteOpen(open);
        }}
      >
        <DialogContent
          className="members-dialog"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const target = inviteOpener.current;
            if (target?.isConnected) target.focus();
            else document.getElementById("member-search")?.focus();
          }}
          showCloseButton={!disabled}
          onEscapeKeyDown={(event) => {
            if (disabled) event.preventDefault();
          }}
        >
          <DialogHeader>
            <DialogTitle>{tr("구성원 초대")}</DialogTitle>
            <DialogDescription>
              {tr(
                "초대 코드를 참여할 사람에게 직접 전달해 주세요. 코드는 24시간 동안 한 명이 사용할 수 있습니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          {error && <p role="alert">{tr(error)}</p>}
          {pending && (
            <Button disabled={busy} onClick={() => void execute(pending, true)}>
              {tr("결과 확인")}
            </Button>
          )}
          {pending && unknown && (
            <Button disabled={busy} onClick={() => void execute(pending)}>
              {tr("같은 요청 재시도")}
            </Button>
          )}
          <label>
            {tr("초대 권한")}
            <select
              aria-label={tr("초대 권한")}
              value={inviteAccess}
              disabled={disabled}
              onChange={(e) =>
                setInviteAccess(e.target.value as "viewer" | "contributor")
              }
            >
              <option value="viewer">{tr("조회·자산 사용")}</option>
              <option value="contributor">{tr("제작 참여")}</option>
            </select>
          </label>
          <p>
            {tr(
              "참여자가 직종을 선택합니다. 관리 권한은 부여되지 않으며 기능 권한은 참여 후 변경할 수 있습니다.",
            )}
          </p>
          {issued && (
            <div className="members-issued">
              <label htmlFor="member-invite-code">
                {tr("새 초대 코드")}
                <Input
                  id="member-invite-code"
                  aria-label={tr("새 초대 코드")}
                  readOnly
                  value={issued.code}
                  onFocus={(e) => e.target.select()}
                />
              </label>
              <Button
                variant="outline"
                disabled={disabled}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(issued.code);
                    setMessage("초대 코드를 복사했습니다.");
                  } catch {
                    setError("코드를 선택해 직접 복사해 주세요.");
                  }
                }}
              >
                <Copy size={16} />
                {tr("코드 복사")}
              </Button>
              <p>
                {tr("{{value0}}까지 사용 가능", {
                  value0: new Date(issued.expiresAt).toLocaleString("ko-KR"),
                })}
              </p>
            </div>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={disabled}
              onClick={() => setInviteOpen(false)}
            >
              {tr("닫기")}
            </Button>
            <Button
              disabled={disabled}
              onClick={() =>
                write({
                  kind: "invite",
                  body: { code: invitationCode(), access: inviteAccess },
                })
              }
            >
              {busy ? tr("처리 중…") : tr("초대 코드 만들기")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
