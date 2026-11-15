import { SVG_LIMITS, type SvgImageSource } from "@webcg/contracts";
import { useEffect, useId, useRef, useState } from "react";
import { ImageFileDrop } from "../../components/ImageFileDrop";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import { IMAGE_ACCEPT, readImageFile } from "../assets/image-file";
import { imageBytes } from "../assets/image-quality";
import type { GraphicImageDialogProps } from "./GraphicFieldControls";
import { GraphicImagePreview } from "./GraphicImageSource";

export type GraphicImageCandidate = {
  name: string;
  source: string;
  file?: File;
  vector?: SvgImageSource;
};
export type GraphicImageLibraryItem = GraphicImageCandidate & {
  id: string;
  width: number;
  height: number;
};

const GRAPHIC_IMAGE_TYPE = /^image\/(png|jpeg|webp|svg\+xml)$/;
export function validGraphicImageFile(file: Pick<File, "type" | "size">) {
  return (
    GRAPHIC_IMAGE_TYPE.test(file.type) &&
    file.size <=
      (file.type === "image/svg+xml" ? SVG_LIMITS.bytes : 8 * 1024 * 1024)
  );
}
export function validGraphicImageDimensions(width: number, height: number) {
  return width > 0 && height > 0 && width * height <= 40_000_000;
}

/** The original picker markup, with data supplied by a reference or authenticated adapter. */
export function ImageAssetPickerSurface({
  items,
  onSelect,
  loading = false,
  error = "",
  disabled = false,
}: {
  items: GraphicImageLibraryItem[];
  onSelect: (image: GraphicImageCandidate) => void;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
}) {
  useLocale();
  const [query, setQuery] = useState("");
  const id = useId();
  const shown = items.filter((item) =>
    item.name.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section
      className="image-library-picker"
      aria-label={tr("등록된 이미지 자산")}
    >
      <h3>{tr("이미지 자산에서 선택")}</h3>
      <label htmlFor={id}>
        {tr("자산 검색")}
        <input
          id={id}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      <div className="image-picker-grid">
        {shown.map((item) => (
          <button
            type="button"
            key={item.id}
            disabled={disabled}
            onClick={() =>
              onSelect({
                name: item.name,
                source: item.source,
                vector: item.vector,
              })
            }
          >
            <GraphicImagePreview source={item.source} alt="" />
            <strong>{item.name}</strong>
            <small>
              {item.width} × {item.height}
            </small>
          </button>
        ))}
      </div>
      {loading ? (
        <p role="status">{tr("이미지 자산을 확인하고 있습니다.")}</p>
      ) : error ? (
        <p role="alert">{tr(error)}</p>
      ) : (
        !shown.length && <p>{tr("선택할 이미지 자산이 없습니다.")}</p>
      )}
    </section>
  );
}

export function GraphicImageDialogSurface({
  open,
  onOpenChange,
  onApply,
  items,
  options = [],
  description,
  disabled = false,
  canUpload = true,
  libraryLoading = false,
  libraryError = "",
  resolveCandidate,
}: GraphicImageDialogProps & {
  items: GraphicImageLibraryItem[];
  options?: GraphicImageCandidate[];
  description: string;
  disabled?: boolean;
  canUpload?: boolean;
  libraryLoading?: boolean;
  libraryError?: string;
  resolveCandidate?: (
    candidate: GraphicImageCandidate,
    signal: AbortSignal,
  ) => Promise<GraphicImageCandidate>;
}) {
  useLocale();
  const [candidate, setCandidate] = useState<
    (GraphicImageCandidate & { width?: number; height?: number }) | undefined
  >(options[0]);
  const [error, setError] = useState("");
  const [applyError, setApplyError] = useState(false);
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  const operation = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!candidate && options[0]) setCandidate(options[0]);
  }, [candidate, options]);
  useEffect(() => {
    if (!open || disabled) {
      generation.current++;
      operation.current?.abort();
      setLoading(false);
    }
  }, [open, disabled]);
  useEffect(
    () => () => {
      generation.current++;
      operation.current?.abort();
    },
    [],
  );
  const select = (image: GraphicImageCandidate) => {
    generation.current++;
    operation.current?.abort();
    setLoading(false);
    setError("");
    setApplyError(false);
    setCandidate(image);
  };
  const changeOpen = (value: boolean) => {
    if (!value) {
      generation.current++;
      operation.current?.abort();
      setLoading(false);
    }
    onOpenChange(value);
  };
  const rejectFile = (message: string) => {
    generation.current++;
    operation.current?.abort();
    setLoading(false);
    setApplyError(false);
    setError(message);
  };
  const readFile = async (file: File) => {
    const ticket = ++generation.current;
    operation.current?.abort();
    setError("");
    setApplyError(false);
    setLoading(false);
    if (
      !(
        validGraphicImageFile(file) ||
        (!file.type &&
          /\.svg$/i.test(file.name) &&
          file.size <= 8 * 1024 * 1024)
      )
    ) {
      setError(
        GRAPHIC_IMAGE_TYPE.test(file.type)
          ? "8MB 이하 PNG·JPG·WebP 또는 256KiB 이하 SVG 파일을 선택하세요."
          : "PNG·JPG·WebP·SVG 형식만 불러올 수 있습니다. 다른 파일을 선택하세요.",
      );
      return;
    }
    setLoading(true);
    try {
      const image = await readImageFile(file, { dataUrl: true });
      if (ticket === generation.current)
        setCandidate({
          name: file.name.slice(0, 120),
          source: image.source,
          file,
          vector: image.vector
            ? { ...image.vector, origin: "asset" }
            : undefined,
          width: image.width,
          height: image.height,
        });
    } catch (error) {
      if (ticket === generation.current)
        setError(
          error instanceof Error
            ? error.message
            : "이미지를 열 수 없습니다. 다른 파일을 선택하세요.",
        );
    } finally {
      if (ticket === generation.current) setLoading(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogContent className="ga-dialog">
        <DialogHeader>
          <DialogTitle>{tr("이미지 선택")}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <ImageAssetPickerSurface
          items={items}
          onSelect={select}
          loading={libraryLoading}
          error={libraryError}
          disabled={disabled}
        />
        <div className="ga-image-options">
          {options.map((asset) => (
            <button
              type="button"
              key={`${asset.source}:${asset.name}`}
              disabled={disabled}
              aria-pressed={candidate?.source === asset.source}
              onClick={() => select(asset)}
            >
              <GraphicImagePreview source={asset.source} alt={asset.name} />
              <span>{asset.name}</span>
            </button>
          ))}
        </div>
        <ImageFileDrop
          title={tr("내 이미지 파일")}
          label={tr("내 이미지 파일")}
          accept={IMAGE_ACCEPT}
          formats="PNG·JPG·WebP·SVG"
          limit={tr("이미지 8MB · SVG 256KiB 이하")}
          disabled={disabled || !canUpload}
          disabledHint={
            !disabled && !canUpload
              ? "이미지 업로드 권한이 없어 등록된 이미지만 고를 수 있습니다."
              : undefined
          }
          selected={
            candidate?.file
              ? {
                  name: candidate.name,
                  source: candidate.source,
                  detail: `${candidate.width} × ${candidate.height}px · ${imageBytes(candidate.file.size)}`,
                }
              : undefined
          }
          error={error && !applyError ? error : undefined}
          onFile={(file) => void readFile(file)}
          onReject={rejectFile}
        />
        {candidate && !candidate.file && (
          <figure className="ga-image-candidate">
            <GraphicImagePreview
              source={candidate.source}
              alt={tr("적용할 이미지")}
            />
            <figcaption>{candidate.name}</figcaption>
          </figure>
        )}
        {error && applyError && <p role="alert">{tr(error)}</p>}
        {loading && <p role="status">{tr("이미지를 확인하고 있습니다.")}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => changeOpen(false)}>
            {tr("취소")}
          </Button>
          <Button
            disabled={
              disabled || !candidate || (!!error && !applyError) || loading
            }
            onClick={async () => {
              if (!candidate || disabled) return;
              const ticket = ++generation.current;
              operation.current?.abort();
              const abort = new AbortController();
              operation.current = abort;
              setLoading(true);
              setError("");
              setApplyError(false);
              try {
                const resolved = resolveCandidate
                  ? await resolveCandidate(candidate, abort.signal)
                  : candidate;
                if (abort.signal.aborted || ticket !== generation.current)
                  return;
                await onApply(resolved.source, resolved.name, resolved.vector);
                if (!abort.signal.aborted && ticket === generation.current)
                  changeOpen(false);
              } catch (error) {
                if (!abort.signal.aborted && ticket === generation.current) {
                  setApplyError(true);
                  setError(
                    error instanceof Error
                      ? error.message
                      : "이미지를 적용할 수 없습니다. 다시 시도하세요.",
                  );
                }
              } finally {
                if (ticket === generation.current) setLoading(false);
              }
            }}
          >
            {tr("이미지 적용")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
