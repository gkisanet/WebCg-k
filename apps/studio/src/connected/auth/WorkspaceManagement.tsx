import {
  type WorkspaceManagementStatus,
  workspaceManagementReceiptSchema,
  workspaceManagementRequestSchema,
  workspaceManagementStatusSchema,
} from "@webcg/contracts";
import { useEffect, useId, useRef, useState } from "react";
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
import {
  AccountError,
  accountMessage,
  accountRequest,
} from "../../services/account";
import type { StudioSession } from "../../services/session";
import "./offboarding.css";

type Command = {
  action: string;
  body: ReturnType<typeof workspaceManagementRequestSchema.parse>;
  key: string;
};
const labels: Record<string, string> = {
  graphics: "방송 그래픽",
  catalog: "그리드·HTML",
  imagesAndFonts: "이미지·폰트",
  bundles: "묶음",
  programs: "프로그램",
  cuesheets: "큐시트",
  projects: "송출 프로젝트",
};
export function WorkspaceManagement({
  session,
  owner,
  workspaceId,
}: {
  session: StudioSession;
  owner: string;
  workspaceId: string;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const formId = useId();
  const [state, setState] = useState<WorkspaceManagementStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [successor, setSuccessor] = useState("");
  const [backup, setBackup] = useState("");
  const command = useRef<Command | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const base = `/workspaces/${encodeURIComponent(workspaceId)}/workspace-management`;
  const storage = `webcg:workspace-management:${owner}:${workspaceId}`;
  async function inspect() {
    setOpen(true);
    setBusy(true);
    setError("");
    try {
      const saved = sessionStorage.getItem(storage);
      if (saved) {
        const value = JSON.parse(saved);
        if (typeof value.action === "string" && typeof value.key === "string")
          command.current = {
            action: value.action,
            key: value.key,
            body: workspaceManagementRequestSchema.parse(value.body),
          };
      }
      const result = workspaceManagementStatusSchema.parse(
        await accountRequest(session, owner, base),
      );
      if (result.workspaceId !== workspaceId)
        throw new Error("invalid_response");
      if (live.current) setState(result);
    } catch (reason) {
      if (live.current) setError(accountMessage(reason));
    } finally {
      if (live.current) setBusy(false);
    }
  }
  async function execute(action: string) {
    if (busy || (!state && !command.current)) return;
    setBusy(true);
    setError("");
    try {
      const pending = command.current ?? {
        action,
        key: crypto.randomUUID(),
        body: workspaceManagementRequestSchema.parse({
          expectedRevision: state?.revision,
          confirmation,
          ...(action === "transfer" ? { successorActorId: successor } : {}),
          ...(action === "purge" ? { backupReference: backup } : {}),
        }),
      };
      if (!command.current) {
        sessionStorage.setItem(storage, JSON.stringify(pending));
        command.current = pending;
      }
      let result: WorkspaceManagementStatus;
      const receipt = workspaceManagementReceiptSchema.parse(
        await accountRequest(
          session,
          owner,
          `${base}/operations/${pending.key}`,
        ),
      );
      if (receipt.status === "committed") result = receipt.result;
      else
        result = workspaceManagementStatusSchema.parse(
          await accountRequest(
            session,
            owner,
            `${base}/${pending.action}`,
            pending.body,
            pending.key,
          ),
        );
      if (result.workspaceId !== workspaceId)
        throw new Error("invalid_response");
      command.current = null;
      sessionStorage.removeItem(storage);
      if (live.current) {
        setState(result);
        setConfirmation("");
      }
      await session.refreshAccess();
      if (pending.action === "transfer" || pending.action === "purge")
        setOpen(false);
    } catch (reason) {
      if (reason instanceof AccountError && !reason.uncertain) {
        command.current = null;
        sessionStorage.removeItem(storage);
      }
      if (live.current) setError(accountMessage(reason));
    } finally {
      if (live.current) setBusy(false);
    }
  }
  const pending = !!command.current;
  const confirmed = confirmation === workspaceId;
  return (
    <>
      <Button variant="outline" size="sm" onClick={() => void inspect()}>
        {tr("공간 정리·소유권 인계")}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy && !pending) setOpen(next);
        }}
      >
        <DialogContent
          className="workspace-management-dialog"
          showCloseButton={!busy && !pending}
        >
          <DialogHeader>
            <DialogTitle>{tr("공간 정리·소유권 인계")}</DialogTitle>
            <DialogDescription>{state?.name ?? workspaceId}</DialogDescription>
          </DialogHeader>
          {state && (
            <>
              <p>
                {tr("현재 상태:{{value0}}{{value1}}", {
                  value0: " ",
                  value1:
                    state.state === "active"
                      ? tr("사용 중")
                      : state.state === "closed"
                        ? tr("폐쇄·자료 보존")
                        : state.state === "deletion_pending"
                          ? tr("영구 폐쇄 대기")
                          : tr("영구 폐쇄"),
                })}
              </p>
              <p>
                {Object.entries(state.counts)
                  .map(([key, count]) =>
                    tr("{{value0}} {{value1}}건", {
                      value0: tr(labels[key] ?? key),
                      value1: count,
                    }),
                  )
                  .join(" · ")}
              </p>
              <p>
                {tr(
                  "폐쇄하면 구성원 접근과 출력용 자격을 차단하고 자료를 보존합니다. 복원해도 이전 출력용 자격은 되살아나지 않습니다.",
                )}
              </p>
              {state.blockedReason && <p role="alert">{state.blockedReason}</p>}
              <label>
                {tr("인계할 구성원")}
                <select
                  aria-label={tr("인계할 구성원")}
                  value={successor}
                  disabled={busy || pending}
                  onChange={(event) => setSuccessor(event.target.value)}
                >
                  <option value="">{tr("구성원 선택")}</option>
                  {state.successors.map((member) => (
                    <option key={member.id} value={member.id}>
                      {member.label}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                {tr(
                  "인계는 공간 관리 권한을 넘깁니다. 개인 비공개 자료의 소유권은 유지됩니다.",
                )}
              </p>
              <label htmlFor={`${formId}-confirmation`}>
                {tr("확인할 작업공간 ID")}{" "}
                <Input
                  id={`${formId}-confirmation`}
                  aria-label={tr("확인할 작업공간 ID")}
                  value={confirmation}
                  readOnly={busy || pending}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </label>
              <p>
                <code>{workspaceId}</code>
              </p>
              {state.purgeAfter && (
                <>
                  <p>
                    {tr("영구 폐쇄 가능일:{{value0}}{{value1}}", {
                      value0: " ",
                      value1: new Date(state.purgeAfter).toLocaleString(
                        "ko-KR",
                      ),
                    })}
                  </p>
                  <label htmlFor={`${formId}-backup`}>
                    {tr("확인한 백업 위치·기록")}
                    <Input
                      id={`${formId}-backup`}
                      aria-label={tr("확인한 백업 위치·기록")}
                      value={backup}
                      disabled={busy || pending}
                      onChange={(event) => setBackup(event.target.value)}
                    />
                  </label>
                  <p>
                    {tr(
                      "백업과 복원 결과를 확인한 뒤 기록을 입력하세요. 영구 폐쇄 후에는 복원할 수 없습니다. 방송 참조·감사·출처 자료는 보존될 수 있습니다.",
                    )}
                  </p>
                </>
              )}
            </>
          )}
          {error && <p role="alert">{tr(error)}</p>}
          <DialogFooter>
            {pending ? (
              <Button disabled={busy} onClick={() => void execute("")}>
                {tr("같은 요청 결과 확인")}
              </Button>
            ) : (
              <>
                <Button
                  variant="outline"
                  disabled={busy}
                  onClick={() => void inspect()}
                >
                  {tr("상태 다시 확인")}
                </Button>
                <Button
                  variant="outline"
                  disabled={busy || !confirmed || !successor}
                  onClick={() => void execute("transfer")}
                >
                  {tr("소유권 인계")}
                </Button>
                {state?.state === "active" && (
                  <Button
                    variant="destructive"
                    disabled={busy || !confirmed || !!state.blockedReason}
                    onClick={() => void execute("close")}
                  >
                    {tr("공간 폐쇄")}
                  </Button>
                )}
                {(state?.state === "closed" ||
                  state?.state === "deletion_pending") && (
                  <Button
                    disabled={busy || !confirmed}
                    onClick={() => void execute("restore")}
                  >
                    {tr("공간 복원")}
                  </Button>
                )}
                {state?.state === "closed" && (
                  <Button
                    variant="destructive"
                    disabled={busy || !confirmed}
                    onClick={() => void execute("schedule-deletion")}
                  >
                    {tr("영구 폐쇄 예약")}
                  </Button>
                )}
                {state?.state === "deletion_pending" && (
                  <Button
                    variant="destructive"
                    disabled={
                      busy ||
                      !confirmed ||
                      !backup.trim() ||
                      !state.purgeAfter ||
                      Date.parse(state.purgeAfter) > Date.now()
                    }
                    onClick={() => void execute("purge")}
                  >
                    {tr("영구 폐쇄")}
                  </Button>
                )}
              </>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
