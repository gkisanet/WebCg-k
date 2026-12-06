import { Camera, Film, ImagePlus, Trash2, Video } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { tr, useLocale } from "../../i18n";
import type { ReferenceBackdropState } from "./useReferenceBackdropMedia";

export function ReferenceMediaLayer({
  state,
  className,
  alt,
}: {
  state: Pick<
    ReferenceBackdropState,
    "kind" | "imageUrl" | "videoUrl" | "stream"
  >;
  className?: string;
  alt: string;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);

  useEffect(() => {
    const node = videoRef.current;
    if (!node) return;
    if (state.kind === "camera" && state.stream) {
      node.srcObject = state.stream;
      void node.play().catch(() => {});
      return () => {
        node.srcObject = null;
      };
    }
    node.srcObject = null;
  }, [state.kind, state.stream]);

  if (state.kind === "image" && state.imageUrl) {
    return <img src={state.imageUrl} alt={alt} className={className} />;
  }
  if (state.kind === "video" && state.videoUrl) {
    return (
      <video
        src={state.videoUrl}
        className={className}
        autoPlay
        loop
        muted
        playsInline
        tabIndex={-1}
      />
    );
  }
  if (state.kind === "camera" && state.stream) {
    return (
      <video
        ref={videoRef}
        className={className}
        autoPlay
        muted
        playsInline
        tabIndex={-1}
      />
    );
  }
  return null;
}

export function ReferenceBackdropMenu({
  media,
  onSelectFile,
  onStartCamera,
  onClear,
  onRefreshDevices,
  buttonLabel,
  ariaLabel,
  iconOnly = false,
  variant = "ghost",
  size = "sm",
}: {
  media: ReferenceBackdropState;
  onSelectFile: (file: File) => void;
  onStartCamera: (deviceId?: string) => Promise<boolean> | undefined;
  onClear: () => void;
  onRefreshDevices?: () => Promise<unknown>;
  buttonLabel?: string;
  ariaLabel?: string;
  iconOnly?: boolean;
  variant?: "ghost" | "outline" | "quiet";
  size?: "xs" | "sm" | "icon-xs";
}) {
  useLocale();
  const imageInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const active = media.kind !== "none";

  return (
    <>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="sr-only"
        aria-label={
          ariaLabel
            ? `${ariaLabel} · ${tr("참고 이미지 파일 선택")}`
            : tr("참고 이미지 파일 선택")
        }
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onSelectFile(file);
        }}
      />
      <input
        ref={videoInputRef}
        type="file"
        accept="video/mp4,video/webm"
        className="sr-only"
        aria-label={
          ariaLabel
            ? `${ariaLabel} · ${tr("참고 동영상 파일 선택")}`
            : tr("참고 동영상 파일 선택")
        }
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) onSelectFile(file);
        }}
      />
      <DropdownMenu
        onOpenChange={(open) => {
          if (open) void onRefreshDevices?.();
        }}
      >
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant={variant}
            size={iconOnly ? "icon-xs" : size}
            aria-label={ariaLabel}
            aria-pressed={active}
            title={
              media.error ||
              (active
                ? tr("참고 화면: {{value0}}", { value0: media.label })
                : tr("참고 카메라·영상 배경 설정"))
            }
          >
            {media.kind === "camera" ? (
              <Video size={14} aria-hidden="true" />
            ) : media.kind === "video" ? (
              <Film size={14} aria-hidden="true" />
            ) : (
              <Camera size={14} aria-hidden="true" />
            )}
            {!iconOnly && <span>{buttonLabel ?? tr("참고 화면")}</span>}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => imageInputRef.current?.click()}>
            <ImagePlus size={14} aria-hidden="true" />
            {tr("스튜디오 캡처 이미지 열기")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => videoInputRef.current?.click()}>
            <Film size={14} aria-hidden="true" />
            {tr("로컬 동영상 루프 재생 (MP4/WebM)")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void onStartCamera()}>
            <Video size={14} aria-hidden="true" />
            {tr("실시간 카메라 · OBS 가상 카메라 연결")}
          </DropdownMenuItem>
          {media.devices.length > 0 && (
            <>
              <DropdownMenuSeparator />
              {media.devices.map((device) => (
                <DropdownMenuItem
                  key={device.deviceId}
                  onSelect={() => void onStartCamera(device.deviceId)}
                >
                  <Camera size={13} aria-hidden="true" />
                  {device.label}
                </DropdownMenuItem>
              ))}
            </>
          )}
          {active && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onClear}>
                <Trash2 size={14} aria-hidden="true" />
                {tr("참고 화면 끄기")}
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
