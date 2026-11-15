import { accountOffboardingPlanSchema } from "@webcg/contracts";
import { useId, useState } from "react";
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

export function AccountOffboarding({
  session,
  owner,
}: {
  session: StudioSession;
  owner: string;
}) {
  useLocale();
  const formId = useId();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<ReturnType<
    typeof accountOffboardingPlanSchema.parse
  > | null>(null);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [key, setKey] = useState<string | null>(() =>
    sessionStorage.getItem(`webcg:account-offboarding:${owner}`),
  );
  async function inspect() {
    setOpen(true);
    setBusy(true);
    setError("");
    try {
      setPlan(
        accountOffboardingPlanSchema.parse(
          await accountRequest(session, owner, "/account-offboarding"),
        ),
      );
    } catch (reason) {
      setError(accountMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  async function deactivate() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const pending = key ?? crypto.randomUUID();
      sessionStorage.setItem(`webcg:account-offboarding:${owner}`, pending);
      setKey(pending);
      const result = await accountRequest<{
        actorId: string;
        deactivated: boolean;
      }>(
        session,
        owner,
        "/account-offboarding/deactivate",
        { confirmation: owner },
        pending,
      );
      if (result.actorId !== owner || result.deactivated !== true)
        throw new Error("invalid_response");
      sessionStorage.removeItem(`webcg:account-offboarding:${owner}`);
      setKey(null);
      await session.signOut();
    } catch (reason) {
      if (reason instanceof AccountError && !reason.uncertain) {
        sessionStorage.removeItem(`webcg:account-offboarding:${owner}`);
        setKey(null);
      }
      setError(accountMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button variant="ghost" size="sm" onClick={() => void inspect()}>
        {tr("계정 사용 중지")}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy && !key) setOpen(next);
        }}
      >
        <DialogContent
          className="account-offboarding-dialog"
          showCloseButton={!busy && !key}
        >
          <DialogHeader>
            <DialogTitle>{tr("계정 사용 중지")}</DialogTitle>
            <DialogDescription>
              {tr(
                "모든 작업공간의 접근권한과 개인 출력용 자격을 회수하고 방송 자료는 보존합니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          {plan && (
            <>
              <p>
                {tr(
                  "참여 공간 {{value0}}개 · 소유 공간{{value1}}{{value2}}개",
                  {
                    value0: plan.memberships.length,
                    value1: " ",
                    value2: plan.ownedWorkspaces.length,
                  },
                )}
              </p>
              {plan.ownedWorkspaces.length > 0 && (
                <p role="alert">
                  {tr(
                    "먼저 소유권을 인계하거나 공간을 영구 폐쇄해 주세요:{{value0}}{{value1}}",
                    {
                      value0: " ",
                      value1: plan.ownedWorkspaces
                        .map((w) => w.name)
                        .join(", "),
                    },
                  )}
                </p>
              )}
              <p>
                {tr(
                  "개인 비공개 자료도 남으며 다른 구성원에게 자동 공개되지 않습니다. 로그인에 사용하는 외부 인증 계정은 유지됩니다. 재사용하려면 관리자 복구가 필요합니다.",
                )}
              </p>
              <label htmlFor={`${formId}-confirmation`}>
                {tr("확인할 계정 ID")}
                <Input
                  id={`${formId}-confirmation`}
                  aria-label={tr("확인할 계정 ID")}
                  value={confirmation}
                  disabled={busy || !!key}
                  onChange={(event) => setConfirmation(event.target.value)}
                />
              </label>
              <p>
                <code>{owner}</code>
              </p>
            </>
          )}
          {error && <p role="alert">{tr(error)}</p>}
          <DialogFooter>
            <Button
              variant="destructive"
              disabled={
                busy ||
                (!key &&
                  (!plan ||
                    plan.ownedWorkspaces.length > 0 ||
                    confirmation !== owner))
              }
              onClick={() => void deactivate()}
            >
              {key ? tr("같은 요청 결과 확인") : tr("계정 사용 중지")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
