import { CircleAlert } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import "./playout-alert-band.css";

/** Studio-only caption overlay; renderer output never includes operator notices. */
export function PlayoutAlertBand({
  messages,
  actions,
  overlay = false,
}: {
  messages: readonly (string | null | undefined | false)[];
  actions?: ReactNode;
  overlay?: boolean;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const notices = [
    ...new Set(messages.filter((message): message is string => !!message)),
  ];
  useEffect(() => {
    if (!notices.length) setOpen(false);
  }, [notices.length]);
  return (
    <div className="playout-alert-slot" data-overlay={overlay}>
      {notices.length > 0 && (
        <Dialog open={open} onOpenChange={setOpen}>
          <div className="playout-alert-band" role="alert" aria-atomic="true">
            <CircleAlert size={14} aria-hidden="true" />
            <span className="playout-alert-label">{tr("알림")}</span>
            <DialogTrigger asChild>
              <button
                type="button"
                className="playout-alert-message"
                title={notices.join("\n")}
                aria-label={tr("알림 전체 보기: {{value0}}", {
                  value0: notices.join(" · "),
                })}
              >
                {notices.join(" · ")}
              </button>
            </DialogTrigger>
            {actions && <div className="playout-alert-actions">{actions}</div>}
          </div>
          <DialogContent className="playout-dialog playout-alert-dialog">
            <DialogHeader>
              <DialogTitle>{tr("송출 중요 알림")}</DialogTitle>
              <DialogDescription>
                {tr("현재 작업과 출력 연결을 확인하세요.")}
              </DialogDescription>
            </DialogHeader>
            {notices.map((message) => (
              <p key={message}>{message}</p>
            ))}
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}
