import {
  type GraphicPublication,
  type HtmlGraphicPublication,
  isCuesheetHtml,
  type PlayoutBlock,
} from "@webcg/contracts";
import { useRef, useState } from "react";
import {
  type MixedPreviewControl,
  MixedUsagePreview,
} from "../../components/MixedUsagePreview";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
export function TransitionPreview({
  block,
  close,
  api,
  publications,
  htmlPublications,
}: {
  block: PlayoutBlock | null;
  close: () => void;
  api: GraphicApi;
  publications: Map<string, GraphicPublication>;
  htmlPublications: Map<string, HtmlGraphicPublication>;
}) {
  useLocale();
  const control = useRef<MixedPreviewControl | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const run = async (side: "in" | "out") => {
    if (!block) return;
    setBusy(true);
    setError("");
    try {
      if (isCuesheetHtml(block.usage))
        await control.current?.run(
          side === "in" ? "show" : "out",
          block.usage.htmlStep,
        );
      else if (host.current) {
        const node = host.current,
          transition = block.transitions?.[side];
        node.style.opacity = "1";
        if (transition?.kind === "fade") {
          const animation = node.animate(
            [
              { opacity: side === "in" ? 0 : 1 },
              { opacity: side === "in" ? 1 : 0 },
            ],
            { duration: transition.durationMs },
          );
          try {
            await animation.finished;
          } finally {
            animation.cancel();
          }
        }
        node.style.opacity = side === "in" ? "1" : "0";
      }
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "전환 시험에 실패했습니다.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!block}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="playout-monitor-dialog">
        <DialogHeader>
          <DialogTitle>
            {tr("전환 시험 · {{value0}}", { value0: block?.usage.title })}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "선택 블록의 저장된 IN·OUT 설정을 개인 미리보기에서 확인합니다.",
            )}
          </DialogDescription>
        </DialogHeader>
        {block && (
          <div key={block.id} ref={host} className="playout-transition-preview">
            <MixedUsagePreview
              api={api}
              blocks={[block]}
              publications={publications}
              htmlPublications={htmlPublications}
              label={tr("전환 시험 PVW")}
              control={control}
              controlLayerId={block.id}
              onReady={setReady}
            />
          </div>
        )}
        {error && <p role="alert">{tr(error)}</p>}
        <div className="playout-tools">
          <Button disabled={!ready || busy} onClick={() => void run("in")}>
            {tr("IN 시험")}
          </Button>
          <Button
            variant="outline"
            disabled={!ready || busy}
            onClick={() => void run("out")}
          >
            {tr("OUT 시험")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
