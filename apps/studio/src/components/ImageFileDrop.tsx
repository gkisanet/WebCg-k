import { Ban, CircleAlert, FolderOpen, ImageUp, RefreshCw } from "lucide-react";
import { type DragEvent, useEffect, useId, useRef, useState } from "react";
import { tr, useLocale } from "../i18n";
import { cn } from "../lib/utils";
import "./image-file-drop.css";

const MULTIPLE = "이미지는 한 번에 한 개만 놓을 수 있습니다.";
type Drag = "accept" | "type" | "multiple";

const accepts = (accept: string, type: string) =>
  accept
    .split(",")
    .map((value) => value.trim())
    .some(
      (value) =>
        value === type ||
        (value.endsWith("/*") && type.startsWith(value.slice(0, -1))),
    );

/** Browsers expose only MIME types while dragging; an unknown type waits for the drop-time check. */
function dragKind(transfer: DataTransfer, accept: string): Drag | null {
  if (!Array.from(transfer.types).includes("Files")) return null;
  const files = Array.from(transfer.items).filter(
    (item) => item.kind === "file",
  );
  if (files.length > 1) return "multiple";
  const type = files[0]?.type ?? "";
  return type && !accepts(accept, type) ? "type" : "accept";
}

/**
 * Dashed image picker: the visually hidden native input stays the keyboard and screen reader
 * control, the labels widen the pointer target, and the zone accepts one dropped file.
 * Callers keep their own file validation so the chosen-file and dropped-file paths match.
 */
export function ImageFileDrop({
  label,
  title,
  accept,
  formats,
  limit,
  disabled = false,
  disabledHint,
  selected,
  error,
  onFile,
  onReject,
  className,
}: {
  /** Accessible name of the file input. */
  label: string;
  title?: string;
  accept: string;
  /** Short format list such as "PNG·JPG·WebP". */
  formats: string;
  limit?: string;
  disabled?: boolean;
  disabledHint?: string;
  /** A chosen local file shown in place of the drop guide. */
  selected?: { name: string; source: string; detail?: string };
  error?: string;
  onFile: (file: File) => void;
  /** Called when several files are dropped at once. */
  onReject: (message: string) => void;
  className?: string;
}) {
  useLocale();
  const id = useId();
  const depth = useRef(0);
  const [drag, setDrag] = useState<Drag | null>(null);
  useEffect(() => {
    if (disabled) {
      depth.current = 0;
      setDrag(null);
    }
  }, [disabled]);
  // A file dropped beside the zone would otherwise make the browser open it and leave the editor.
  useEffect(() => {
    const guard = (event: globalThis.DragEvent) => {
      if (
        event.defaultPrevented ||
        !event.dataTransfer?.types.includes("Files")
      )
        return;
      event.preventDefault();
      if (event.type === "dragover") event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);
  const enter = (event: DragEvent<HTMLDivElement>) => {
    const kind = dragKind(event.dataTransfer, accept);
    if (!kind || disabled) return;
    event.preventDefault();
    depth.current++;
    setDrag(kind);
  };
  const over = (event: DragEvent<HTMLDivElement>) => {
    const kind = dragKind(event.dataTransfer, accept);
    if (!kind || disabled) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDrag(kind);
  };
  const leave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    depth.current = Math.max(0, depth.current - 1);
    if (!depth.current) setDrag(null);
  };
  const drop = (event: DragEvent<HTMLDivElement>) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    depth.current = 0;
    setDrag(null);
    if (disabled) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length > 1) onReject(MULTIPLE);
    else if (files[0]) onFile(files[0]);
  };
  const hint = disabled && disabledHint ? disabledHint : formats;
  const message =
    drag === "multiple"
      ? MULTIPLE
      : drag === "type"
        ? `${formats} 파일만 놓을 수 있습니다.`
        : drag === "accept"
          ? "여기에 놓으면 이미지를 불러옵니다."
          : "이미지를 끌어 놓거나 클릭해 선택하세요.";
  // A rejected file shows the guide again so the error is not read as the earlier file's.
  const showFile = selected && !drag && !error;
  const action = (
    <span className="image-file-drop-action" aria-hidden="true">
      {showFile ? <RefreshCw size={14} /> : <FolderOpen size={14} />}
      {showFile ? tr("다른 파일 선택") : tr("파일 선택")}
    </span>
  );
  return (
    <div className={cn("image-file-drop-field", className)}>
      {title && <p className="image-file-drop-title">{title}</p>}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: Dropping is a pointer shortcut; the native file input inside stays the keyboard and screen reader control. */}
      <div
        className="image-file-drop"
        data-drag={drag ?? undefined}
        data-selected={showFile ? "" : undefined}
        data-invalid={error ? "" : undefined}
        data-disabled={disabled ? "" : undefined}
        onDragEnter={enter}
        onDragOver={over}
        onDragLeave={leave}
        onDrop={drop}
      >
        <input
          id={`${id}-file`}
          className="sr-only"
          type="file"
          accept={accept}
          disabled={disabled}
          aria-label={label}
          aria-describedby={
            [
              showFile ? `${id}-name` : `${id}-hint`,
              showFile && selected.detail ? `${id}-detail` : "",
              error ? `${id}-error` : "",
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          aria-invalid={error ? true : undefined}
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) onFile(file);
          }}
        />
        {showFile ? (
          <>
            <figure className="image-file-drop-file">
              <figcaption id={`${id}-name`}>{selected.name}</figcaption>
              <img src={selected.source} alt="" />
              {selected.detail && (
                <small id={`${id}-detail`}>{selected.detail}</small>
              )}
            </figure>
            <label htmlFor={`${id}-file`} className="image-file-drop-target">
              {action}
            </label>
          </>
        ) : (
          <label htmlFor={`${id}-file`} className="image-file-drop-target">
            <span className="image-file-drop-icon" aria-hidden="true">
              {drag && drag !== "accept" ? (
                <Ban size={20} />
              ) : (
                <ImageUp size={20} />
              )}
            </span>
            <span className="image-file-drop-text">
              <strong>{message}</strong>
              <span id={`${id}-hint`}>
                {tr(hint)}
                {limit && !(disabled && disabledHint) ? ` · ${limit}` : ""}
              </span>
            </span>
            {action}
          </label>
        )}
        {error && (
          <p className="image-file-drop-error" id={`${id}-error`} role="alert">
            <CircleAlert size={14} aria-hidden="true" />
            {tr(error)}
          </p>
        )}
      </div>
    </div>
  );
}
