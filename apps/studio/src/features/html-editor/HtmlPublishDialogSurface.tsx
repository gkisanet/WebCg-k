import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import { useHtmlAssets } from "./HtmlAssetSource";
import { validateHtmlAiPreview } from "./html-ai-client";
import type { HtmlGraphic } from "./html-graphic-document";
import { prepareHtmlPublication } from "./html-publication";

export function HtmlPublishDialogSurface({
  graphic,
  blocked,
  workspaceId,
  canPublish: canDesign,
  programs,
  onPublish,
  onOpenChange,
  validate,
  review,
  submitBlocked = false,
  isPending,
  recovery,
}: {
  graphic: HtmlGraphic;
  blocked: boolean;
  workspaceId: string;
  canPublish: boolean;
  programs: { id: string; title: string }[];
  onPublish: (programId: string, signal: AbortSignal) => void | Promise<void>;
  onOpenChange?: (open: boolean) => void;
  validate?: (programId: string, signal: AbortSignal) => Promise<void>;
  review?: ReactNode;
  submitBlocked?: boolean;
  isPending?: () => boolean;
  recovery?: {
    busy: boolean;
    error: string;
    label: string;
    run: () => Promise<boolean>;
  };
}) {
  useLocale();
  const fetchAsset = useHtmlAssets();
  const workspace = { id: workspaceId };
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [program, setProgram] = useState(
    graphic.programId ??
      programs.find((p) => p.title === graphic.program)?.id ??
      "",
  );
  const abort = useRef<AbortController | null>(null);
  const latest = useRef({
    graphic,
    canDesign,
    blocked,
    workspace: workspace.id,
  });
  latest.current = { graphic, canDesign, blocked, workspace: workspace.id };
  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    if (recovery && !open) {
      setOpen(true);
      onOpenChange?.(true);
    }
  }, [recovery, open, onOpenChange]);
  const close = (value: boolean) => {
    if (!value && isPending?.()) return;
    if (!value) {
      abort.current?.abort();
      abort.current = null;
      setBusy(false);
    }
    setError("");
    setOpen(value);
    onOpenChange?.(value);
  };
  if (!canDesign) return null;
  const last = graphic.publications?.at(-1);
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger asChild>
        <Button
          variant="outline"
          disabled={
            blocked ||
            last?.document.revision === graphic.document.revision ||
            !graphic.document.html.trim()
          }
          title={
            blocked
              ? tr("작업본과 코드를 먼저 저장하세요.")
              : tr("저장본을 큐시트에서 사용할 수 있게 게시합니다.")
          }
        >
          {tr("라이브러리에 게시")}
        </Button>
      </DialogTrigger>
      <DialogContent className="cue-work-dialog catalog-publish-dialog">
        <DialogHeader>
          <DialogTitle>{tr("HTML 그래픽 게시")}</DialogTitle>
          <DialogDescription>
            {tr(
              "저장본으로 게시 r{{value0}}을 만듭니다. 개인 시험값은 제외합니다.",
              { value0: (last?.revision ?? 0) + 1 },
            )}
          </DialogDescription>
        </DialogHeader>
        <label>
          {tr("프로그램")}
          <select
            value={program}
            disabled={busy || !!recovery}
            onChange={(e) => setProgram(e.target.value)}
          >
            <option value="">{tr("공용")}</option>
            {programs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
              </option>
            ))}
          </select>
        </label>
        {review}
        {recovery?.error && <p role="alert">{recovery.error}</p>}
        {busy && (
          <p role="status">
            {tr("기본 입력과 단계 실행을 검사하고 있습니다.")}
          </p>
        )}
        {error && <p role="alert">{tr(error)}</p>}
        <DialogFooter>
          <Button
            variant="outline"
            disabled={busy || !!recovery}
            onClick={() => close(false)}
          >
            {tr("취소")}
          </Button>
          <Button
            disabled={
              busy || (recovery ? recovery.busy : blocked || submitBlocked)
            }
            onClick={async () => {
              if (recovery) {
                if (await recovery.run()) close(false);
                return;
              }
              const controller = new AbortController();
              abort.current = controller;
              setBusy(true);
              setError("");
              try {
                const publication = prepareHtmlPublication(graphic);
                if (validate) await validate(program, controller.signal);
                else
                  await validateHtmlAiPreview(
                    publication.document,
                    {},
                    controller.signal,
                    fetchAsset,
                  );
                controller.signal.throwIfAborted();
                const now = latest.current;
                if (
                  !now.canDesign ||
                  now.blocked ||
                  now.workspace !== workspace.id ||
                  now.graphic.version !== graphic.version ||
                  (now.graphic.publications?.length ?? 0) !==
                    (graphic.publications?.length ?? 0)
                )
                  throw new Error(
                    "검사 중 저장본이나 권한이 바뀌었습니다. 현재 내용을 확인한 뒤 다시 게시하세요.",
                  );
                await onPublish(program, controller.signal);
                controller.signal.throwIfAborted();
                close(false);
              } catch (cause) {
                if (!controller.signal.aborted)
                  setError(
                    cause instanceof Error
                      ? cause.message
                      : "게시 검사를 완료하지 못했습니다.",
                  );
              } finally {
                if (abort.current === controller) {
                  abort.current = null;
                  setBusy(false);
                }
              }
            }}
          >
            {recovery?.label ?? tr("검사 후 게시")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
