import { Link, useBlocker } from "@tanstack/react-router";
import {
  type ManagedResourceKind,
  managedResourceLabels,
  RESOURCE_ARCHIVE_RETENTION_DAYS,
  type ResourceLifecycleStatus,
  resourceLifecycleStatusSchema,
} from "@webcg/contracts";
import { Archive, MoreHorizontal, RotateCcw, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { tr, useLocale } from "../../i18n";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { GlobalShareBrowser } from "./GlobalSharing";

export function canArchive(api: GraphicApi, kind: ManagedResourceKind) {
  return (
    api.allowed(
      kind === "image"
        ? "asset.upload"
        : kind === "font"
          ? "font.register"
          : kind === "cuesheet"
            ? "cuesheet.edit"
            : kind === "project"
              ? "playout.edit"
              : "draft.edit",
    ) &&
    (!(kind === "font" || kind === "image") || api.allowed("asset.use"))
  );
}
const listPaths = {
  graphic: "/graphics/",
  image: "/assets/",
  font: "/fonts/",
  grid: "/grids/",
  html: "/html-graphics/",
  bundle: "/bundles/",
  cuesheet: "/cuesheets/",
  program: "/programs/",
  project: "/playout/",
} as const;
export function ArchiveNavigation({
  kind,
  archived = false,
  changed,
}: {
  kind: ManagedResourceKind;
  archived?: boolean;
  changed?: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const globalKind = ["graphic", "grid", "html", "image", "font"].includes(kind)
    ? (kind as "graphic" | "grid" | "html" | "image" | "font")
    : null;
  if (!canArchive(api, kind) && !globalKind) return null;
  return (
    <nav className="resource-archive-tabs" aria-label={tr("자료 목록 탭")}>
      {canArchive(api, kind) && (
        <>
          <Button asChild variant={archived ? "ghost" : "secondary"} size="sm">
            <Link
              to={listPaths[kind]}
              search={{ workspace: api.workspace }}
              aria-current={!archived ? "page" : undefined}
            >
              {kind === "font" ? tr("전체 폰트") : tr("사용 중")}
            </Link>
          </Button>
          <Button asChild variant={archived ? "secondary" : "ghost"} size="sm">
            <Link
              to="/archive/"
              search={{ workspace: api.workspace, kind }}
              aria-current={archived ? "page" : undefined}
            >
              <Archive size={15} />
              {tr("아카이브")}
            </Link>
          </Button>
        </>
      )}
      {globalKind && <GlobalShareBrowser kind={globalKind} changed={changed} />}
    </nav>
  );
}

/** The confirmation uses a server snapshot and retains one command across ambiguous retries. */
export function ResourceArchiveAction({
  kind,
  id,
  title,
  action = "archive",
  menu = false,
  changed,
}: {
  kind: ManagedResourceKind;
  id: string;
  title: string;
  action?: "archive" | "trash" | "restore" | "purge";
  menu?: boolean;
  changed: () => void;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const current = useRef(api);
  const pendingNavigation = useRef(false);
  current.current = api;
  const [open, setOpen] = useState(false),
    [status, setStatus] = useState<ResourceLifecycleStatus | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const [command, setCommand] = useState<{
    key: string;
    body: { expectedRevision: number; lifecycleRevision: number };
  } | null>(null);
  const active = () => current.current === api && canArchive(api, kind);
  const base = `/resources/${kind}/${encodeURIComponent(id)}`;
  const label =
    action === "archive"
      ? kind === "font"
        ? "작업공간에서 제외"
        : "아카이브로 이동"
      : action === "restore"
        ? kind === "font"
          ? "작업공간에 복원"
          : "복원"
        : action === "trash"
          ? "삭제 예약"
          : "영구 삭제";
  const Icon =
    action === "archive" ? Archive : action === "restore" ? RotateCcw : Trash2;
  useBlocker({
    shouldBlockFn: () => pendingNavigation.current && canArchive(api, kind),
    enableBeforeUnload: !!command && canArchive(api, kind),
  });
  if (!canArchive(api, kind)) return null;
  const inspect = async () => {
    setStatus(null);
    setError("");
    setOpen(true);
    setBusy(true);
    try {
      const value = resourceLifecycleStatusSchema.parse(
        await api.request(`${base}/lifecycle`),
      );
      if (active()) setStatus(value);
    } catch (e) {
      if (current.current === api) setError(messageFor(e));
    } finally {
      if (current.current === api) setBusy(false);
    }
  };
  const submit = async () => {
    if (busy || !status || !active()) return;
    const pending = command ?? {
      key: crypto.randomUUID(),
      body: {
        expectedRevision: status.revision,
        lifecycleRevision: status.lifecycleRevision,
      },
    };
    setCommand(pending);
    pendingNavigation.current = true;
    setBusy(true);
    setError("");
    try {
      let result: unknown;
      if (command) {
        const receipt = await api.request<{ status: string; result?: unknown }>(
          `/resources/${kind}/operations/${action}/${pending.key}`,
        );
        if (receipt.status === "committed") result = receipt.result;
      }
      if (!result)
        result = await api.json(
          `${base}/${action}`,
          "POST",
          pending.body,
          pending.key,
        );
      const checked = resourceLifecycleStatusSchema.parse(result);
      if (checked.kind !== kind || checked.id !== id)
        throw new Error("invalid_response");
      if (active()) {
        pendingNavigation.current = false;
        setCommand(null);
        setOpen(false);
        changed();
      }
    } catch (e) {
      if (current.current === api) {
        if (e instanceof RequestError && e.status < 500 && e.status !== 401) {
          setCommand(null);
          pendingNavigation.current = false;
        }
        setError(messageFor(e));
      }
    } finally {
      if (current.current === api) setBusy(false);
    }
  };
  return (
    <>
      {menu ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={tr("{{value0}} 더보기", { value0: title })}
              title={tr("더보기")}
            >
              <MoreHorizontal size={16} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void inspect()}>
              <Icon size={15} />
              {label}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Button
          variant="ghost"
          size="sm"
          aria-label={`${title} ${label}`}
          title={label}
          onClick={() => void inspect()}
        >
          <Icon size={15} />
          {(action !== "archive" || kind === "font") && label}
        </Button>
      )}
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!busy && !command) setOpen(next);
        }}
      >
        <DialogContent showCloseButton={!busy && !command}>
          <DialogHeader>
            <DialogTitle>{label}</DialogTitle>
            <DialogDescription>
              {tr(managedResourceLabels[kind])} · {title}
            </DialogDescription>
          </DialogHeader>
          <p>
            {action === "archive"
              ? kind === "font"
                ? tr(
                    "이 작업공간의 제작용 목록에서 제외하고 계속 보관합니다. 자동 삭제되지 않으며 언제든 복원할 수 있습니다.",
                  )
                : tr(
                    "일반 목록에서 숨기고 장기 보관합니다. 자동 삭제되지 않으며 아카이브에서 복원할 수 있습니다.",
                  )
              : action === "restore"
                ? kind === "font"
                  ? tr("이 작업공간의 제작용 폰트 목록으로 복원합니다.")
                  : tr("사용 중 목록으로 복원합니다.")
                : action === "trash"
                  ? tr(
                      "삭제 대기로 옮깁니다. {{value0}}일 뒤 자동 삭제 대상이 되며 그전에는 복원하거나 장기 보관으로 돌릴 수 있습니다.",
                      { value0: RESOURCE_ARCHIVE_RETENTION_DAYS },
                    )
                  : tr(
                      "영구 삭제하면 복원할 수 없습니다. 기존 방송 저장본이 참조하는 자료는 송출을 위해 유지됩니다.",
                    )}
          </p>
          {status?.purgeAfter && action !== "restore" && (
            <p>
              {tr("자동 삭제 예정:{{value0}}{{value1}}", {
                value0: " ",
                value1: new Date(status.purgeAfter).toLocaleString("ko-KR"),
              })}
            </p>
          )}
          {status?.blockedReason && action !== "restore" && (
            <p role="alert">{status.blockedReason}</p>
          )}
          {error && <p role="alert">{tr(error)}</p>}
          {busy && (
            <p role="status">
              {command
                ? tr("처리 결과를 확인하는 중…")
                : tr("자료 상태를 확인하는 중…")}
            </p>
          )}
          {command && !busy && (
            <p role="status">
              {tr(
                "처리 결과가 확인되지 않았습니다. 같은 요청의 결과를 다시 확인하세요.",
              )}
            </p>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              disabled={busy || !!command}
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            {(!status || error) && !busy && !command && (
              <Button variant="outline" onClick={() => void inspect()}>
                {tr("다시 확인")}
              </Button>
            )}
            <Button
              variant={action === "purge" ? "destructive" : "default"}
              disabled={
                busy ||
                !status ||
                ((action === "trash" || action === "purge") &&
                  !status.canDelete) ||
                !!(status.blockedReason && action !== "restore")
              }
              onClick={() => void submit()}
            >
              {command ? tr("결과 다시 확인") : label}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
