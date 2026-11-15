import { type Capability, htmlImageValueSchema } from "@webcg/contracts";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { graphicImageAssetPath } from "../../features/graphic-editor/graphic-image-source";
import { HtmlAssetImage } from "../../features/html-editor/HtmlAssetImage";
import type {
  HtmlField,
  HtmlValue,
} from "../../features/html-editor/html-graphic-document";
import { tr, useLocale } from "../../i18n";
import type { StoredAsset } from "../../services/api";
import { useWorkspaceApi } from "../context";
import { ConnectedGraphicImageDialog } from "../graphic-editor/GraphicImageDialog";
export function ConnectedHtmlPhoto({
  field,
  value,
  change,
  disabled,
  scope,
  capability = "draft.edit",
  onBusyChange,
  inputId,
}: {
  field: HtmlField;
  value: HtmlValue;
  change: (value: HtmlValue) => void;
  disabled: boolean;
  scope: "private" | "workspace";
  capability?: Capability;
  onBusyChange?: (busy: boolean) => void;
  inputId?: string;
}) {
  useLocale();
  const api = useWorkspaceApi();
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [assetLabel, setAssetLabel] = useState<{
    source: string;
    name: string;
  } | null>(null);
  const parsed = htmlImageValueSchema.safeParse(value);
  const image = parsed.success ? parsed.data : null;
  const source = image?.asset.url ?? "";
  const latest = useRef({ disabled, capability });
  latest.current = { disabled, capability };
  useEffect(() => {
    if (!source) return;
    const abort = new AbortController(),
      auth = api.session.snapshot();
    void (async () => {
      try {
        const target = graphicImageAssetPath(source, api.base, location.origin);
        const asset = api.asset(
          await api.request<StoredAsset>(target.path, { signal: abort.signal }),
        );
        if (
          !abort.signal.aborted &&
          api.session.snapshot() === auth &&
          asset.kind === "image" &&
          asset.id === target.id &&
          asset.revision === target.revision
        )
          setAssetLabel({ source, name: asset.metadata?.title ?? asset.name });
      } catch {
        /* The image loader separately reports unavailable bytes. */
      }
    })();
    return () => abort.abort();
  }, [api, source]);
  const generation = useRef(0);
  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);
  useEffect(() => () => onBusyChange?.(false), [onBusyChange]);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  return (
    <div className="hg-image-input">
      <HtmlAssetImage
        value={value}
        alt={tr("{{value0}} 이미지", { value0: field.label })}
      />
      {image && (
        <small className="html-selected-asset">
          {assetLabel?.source === source ? assetLabel.name : field.label}
          <br />
          {image.width} × {image.height} · r{image.asset.revision}
        </small>
      )}
      <Button
        id={inputId}
        aria-label={tr("사진 선택")}
        type="button"
        variant="outline"
        disabled={disabled || busy}
        onClick={() => setOpen(true)}
      >
        {tr("사진 선택")}
      </Button>
      {!!value && (
        <Button
          type="button"
          variant="ghost"
          disabled={disabled || busy}
          aria-label={tr("{{value0}} 사진 비우기", { value0: field.label })}
          onClick={() => change("")}
        >
          {tr("사진 비우기")}
        </Button>
      )}
      {busy && <p role="status">{tr("사진을 가져오는 중…")}</p>}
      {error && <p role="alert">{tr(error)}</p>}
      <ConnectedGraphicImageDialog
        api={api}
        scope={scope}
        capability={capability}
        open={open}
        onOpenChange={(next) => {
          if (!next) {
            generation.current++;
            setBusy(false);
          }
          setOpen(next);
        }}
        disabled={disabled}
        onApply={async (source) => {
          const ticket = ++generation.current;
          setBusy(true);
          setError("");
          try {
            const target = graphicImageAssetPath(
              source,
              api.base,
              location.origin,
            );
            const auth = api.session.snapshot();
            const asset = api.asset(
              await api.request<StoredAsset>(target.path),
            );
            if (
              asset.kind !== "image" ||
              asset.id !== target.id ||
              asset.revision !== target.revision ||
              asset.descriptor.url !== source ||
              (scope === "workspace" && !asset.access.workspaceUsable)
            )
              throw new Error("선택한 사진 자산을 다시 확인하세요.");
            const selected = htmlImageValueSchema.parse({
              kind: "image-asset",
              asset: asset.descriptor,
              sha256: asset.sha256,
              byteLength: asset.byteLength,
              width: asset.width,
              height: asset.height,
            });
            if (api.session.snapshot() !== auth)
              throw new Error("자산 접근을 다시 확인하세요.");
            if (
              ticket !== generation.current ||
              latest.current.disabled ||
              !api.allowed(latest.current.capability)
            )
              throw new Error(
                "사진을 적용할 권한과 현재 선택을 다시 확인하세요.",
              );
            change(selected);
          } catch (cause) {
            if (ticket === generation.current)
              setError(
                cause instanceof Error
                  ? cause.message
                  : "사진을 가져오지 못했습니다.",
              );
            throw cause;
          } finally {
            if (ticket === generation.current) setBusy(false);
          }
        }}
      />
    </div>
  );
}
