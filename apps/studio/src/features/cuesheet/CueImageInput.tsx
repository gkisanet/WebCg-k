import { ImagePlus, Maximize2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ImageFileDrop } from "../../components/ImageFileDrop";
import { GraphicPreview } from "../../components/ui";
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
import { ImageAssetPicker } from "../assets/ImageAssetTools";
import type { UsageEntry } from "../graphic-editor/graphic-usage";
import { UsagePreview } from "../library/UsagePreview";

type Picture = { image: string; imageSource?: string };
export function CueImageInput({
  image,
  imageSource,
  onChange,
}: Picture & { onChange: (image: Picture) => void }) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [candidate, setCandidate] = useState<Picture>({ image, imageSource });
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const generation = useRef(0);
  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  return (
    <div className="cue-image-actions">
      <Dialog
        open={open}
        onOpenChange={(value) => {
          generation.current++;
          setLoading(false);
          if (value) {
            setCandidate({ image, imageSource });
            setError("");
          }
          setOpen(value);
        }}
      >
        <DialogTrigger asChild>
          <Button type="button" variant="outline">
            <ImagePlus size={16} />
            {imageSource ? tr("이미지 바꾸기") : tr("이미지 선택")}
          </Button>
        </DialogTrigger>
        <DialogContent className="cue-work-dialog cue-image-dialog">
          <DialogHeader>
            <DialogTitle>{tr("방송 이미지 선택")}</DialogTitle>
            <DialogDescription>
              {tr(
                "내 기기의 PNG·JPEG·WebP·GIF 이미지를 선택합니다. 최대 2MB이며 현재 목업 세션에서만 사용합니다. 사진을 바꿔도 그래픽의 크롭·색 보정 설정은 유지됩니다.",
              )}
            </DialogDescription>
          </DialogHeader>
          <ImageAssetPicker
            onSelect={(asset) => {
              generation.current++;
              setLoading(false);
              setError("");
              setCandidate({ image: asset.name, imageSource: asset.source });
            }}
          />
          <ImageFileDrop
            className="cue-image-file"
            title={tr("이미지 파일")}
            label={tr("이미지 파일")}
            accept="image/png,image/jpeg,image/webp,image/gif"
            formats="PNG·JPEG·WebP·GIF"
            limit={tr("2MB 이하")}
            error={error}
            onReject={(message) => {
              generation.current++;
              setLoading(false);
              setError(message);
            }}
            onFile={async (file) => {
              const ticket = ++generation.current;
              setError("");
              setLoading(false);
              if (
                !/^image\/(png|jpeg|webp|gif)$/.test(file.type) ||
                file.size > 2 * 1024 * 1024
              ) {
                setError(
                  "PNG·JPEG·WebP·GIF 형식의 2MB 이하 파일을 선택하세요.",
                );
                return;
              }
              setLoading(true);
              try {
                const source = await new Promise<string>((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(String(reader.result));
                  reader.onerror = () => reject(new Error("읽기 실패"));
                  reader.readAsDataURL(file);
                });
                const preview = new window.Image();
                preview.src = source;
                await preview.decode();
                if (preview.naturalWidth * preview.naturalHeight > 40_000_000)
                  throw new Error("이미지 크기 초과");
                if (ticket === generation.current)
                  setCandidate({
                    image: file.name.slice(0, 160),
                    imageSource: source,
                  });
              } catch {
                if (ticket === generation.current)
                  setError(
                    "이미지를 열 수 없습니다. 정상적인 이미지 파일을 선택하세요.",
                  );
              } finally {
                if (ticket === generation.current) setLoading(false);
              }
            }}
          />
          {loading && <p role="status">{tr("이미지를 확인하고 있습니다.")}</p>}
          {candidate.imageSource && (
            <figure className="cue-image-candidate">
              <img src={candidate.imageSource} alt={tr("선택한 방송 이미지")} />
              <figcaption>{candidate.image}</figcaption>
            </figure>
          )}
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                generation.current++;
                setOpen(false);
              }}
            >
              {tr("취소")}
            </Button>
            <Button
              disabled={!candidate.imageSource || loading || !!error}
              onClick={() => {
                onChange(candidate);
                generation.current++;
                setOpen(false);
              }}
            >
              {tr("이미지 적용")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {imageSource && (
        <Button
          type="button"
          variant="ghost"
          onClick={() => onChange({ image: "", imageSource: undefined })}
        >
          <X size={15} />
          {tr("이미지 제거")}
        </Button>
      )}
    </div>
  );
}

export function CueEntryPreview({
  entry,
  title,
  variant,
  headline,
  imageSource,
}: {
  entry?: UsageEntry;
  title: string;
  variant: number;
  headline: string;
  imageSource?: string;
}) {
  useLocale();
  const preview = entry ? (
    <UsagePreview entry={entry} title={title} />
  ) : (
    <GraphicPreview
      title={title}
      variant={variant}
      headline={headline}
      imageSource={imageSource}
    />
  );
  return (
    <>
      {preview}
      <Dialog>
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="cue-preview-expand"
          >
            <Maximize2 size={15} />
            {tr("미리보기 확대")}
          </Button>
        </DialogTrigger>
        <DialogContent className="cue-expanded-preview">
          <DialogHeader>
            <DialogTitle>{tr("방송 그래픽 미리보기")}</DialogTitle>
            <DialogDescription>
              {tr("현재 입력을 반영한 정적 예시입니다.")}
            </DialogDescription>
          </DialogHeader>
          {preview}
        </DialogContent>
      </Dialog>
    </>
  );
}
