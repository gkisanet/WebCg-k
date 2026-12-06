import { useCallback, useEffect, useRef, useState } from "react";
import { tr } from "../../i18n";

export type ReferenceBackdropKind = "none" | "image" | "video" | "camera";

export type ReferenceBackdropState = {
  kind: ReferenceBackdropKind;
  label: string;
  imageUrl: string | null;
  videoUrl: string | null;
  stream: MediaStream | null;
  devices: Array<{ deviceId: string; label: string }>;
  selectedDeviceId: string;
  error: string;
};

const ALLOWED_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);
const ALLOWED_VIDEO_TYPES = new Set(["video/mp4", "video/webm"]);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const MAX_VIDEO_BYTES = 50 * 1024 * 1024;

function stopStream(stream: MediaStream | null) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore already stopped tracks during teardown.
    }
  }
}

/**
 * Host-only local preview media manager supporting static capture images,
 * looped MP4/WebM clips, and live camera/OBS Virtual Camera streams.
 * Media stays strictly in browser memory and is never uploaded or persisted.
 */
export function useReferenceBackdropMedia() {
  const [kind, setKind] = useState<ReferenceBackdropKind>("none");
  const [label, setLabel] = useState("");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [videoUrl, setVideoUrl] = useState<string | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [devices, setDevices] = useState<
    Array<{ deviceId: string; label: string }>
  >([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [error, setError] = useState("");

  const imageUrlRef = useRef<string | null>(null);
  const videoUrlRef = useRef<string | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const releaseAllMedia = useCallback(() => {
    if (imageUrlRef.current) {
      URL.revokeObjectURL(imageUrlRef.current);
      imageUrlRef.current = null;
    }
    if (videoUrlRef.current) {
      URL.revokeObjectURL(videoUrlRef.current);
      videoUrlRef.current = null;
    }
    stopStream(streamRef.current);
    streamRef.current = null;
  }, []);

  useEffect(() => {
    return () => {
      releaseAllMedia();
    };
  }, [releaseAllMedia]);

  const refreshDevices = useCallback(async () => {
    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices?.enumerateDevices
    ) {
      return [];
    }
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const videoInputs = list
        .filter((d) => d.kind === "videoinput")
        .map((d, index) => ({
          deviceId: d.deviceId,
          label: d.label.trim() || `Camera ${index + 1}`,
        }));
      setDevices(videoInputs);
      return videoInputs;
    } catch {
      return [];
    }
  }, []);

  const clearBackdrop = useCallback(() => {
    releaseAllMedia();
    setKind("none");
    setLabel("");
    setImageUrl(null);
    setVideoUrl(null);
    setStream(null);
    setError("");
  }, [releaseAllMedia]);

  const selectImageFile = useCallback(
    (file: File): boolean => {
      if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
        setError(tr("PNG, JPEG, WebP 이미지 파일만 업로드할 수 있습니다."));
        return false;
      }
      if (file.size > MAX_IMAGE_BYTES) {
        setError(tr("카메라 캡처 이미지는 10MB 이하만 지원합니다."));
        return false;
      }
      releaseAllMedia();
      const url = URL.createObjectURL(file);
      imageUrlRef.current = url;
      setKind("image");
      setLabel(file.name);
      setImageUrl(url);
      setVideoUrl(null);
      setStream(null);
      setError("");
      return true;
    },
    [releaseAllMedia],
  );

  const selectVideoFile = useCallback(
    (file: File): boolean => {
      if (!ALLOWED_VIDEO_TYPES.has(file.type)) {
        setError(tr("MP4 또는 WebM 동영상 파일만 업로드할 수 있습니다."));
        return false;
      }
      if (file.size > MAX_VIDEO_BYTES) {
        setError(tr("배경 동영상 파일은 50MB 이하만 지원합니다."));
        return false;
      }
      releaseAllMedia();
      const url = URL.createObjectURL(file);
      videoUrlRef.current = url;
      setKind("video");
      setLabel(file.name);
      setVideoUrl(url);
      setImageUrl(null);
      setStream(null);
      setError("");
      return true;
    },
    [releaseAllMedia],
  );

  const selectMediaFile = useCallback(
    (file: File): boolean => {
      if (ALLOWED_VIDEO_TYPES.has(file.type)) {
        return selectVideoFile(file);
      }
      if (ALLOWED_IMAGE_TYPES.has(file.type)) {
        return selectImageFile(file);
      }
      setError(
        tr("PNG, JPEG, WebP 이미지 또는 MP4, WebM 동영상 파일만 지원합니다."),
      );
      return false;
    },
    [selectImageFile, selectVideoFile],
  );

  const startCamera = useCallback(
    async (deviceId?: string) => {
      if (
        typeof navigator === "undefined" ||
        !navigator.mediaDevices?.getUserMedia
      ) {
        setError(tr("이 브라우저는 실시간 카메라 입력을 지원하지 않습니다."));
        return false;
      }
      try {
        const targetDeviceId = deviceId ?? selectedDeviceId;
        const nextStream = await navigator.mediaDevices.getUserMedia({
          video: targetDeviceId
            ? {
                deviceId: { exact: targetDeviceId },
                width: { ideal: 1920 },
                height: { ideal: 1080 },
              }
            : { width: { ideal: 1920 }, height: { ideal: 1080 } },
          audio: false,
        });
        releaseAllMedia();
        streamRef.current = nextStream;
        const activeTrack = nextStream.getVideoTracks()[0];
        const trackSettings = activeTrack?.getSettings();
        const actualId = trackSettings?.deviceId || targetDeviceId || "";
        setSelectedDeviceId(actualId);
        setKind("camera");
        setLabel(activeTrack?.label?.trim() || tr("실시간 카메라"));
        setStream(nextStream);
        setImageUrl(null);
        setVideoUrl(null);
        setError("");
        void refreshDevices();
        return true;
      } catch {
        setError(tr("카메라 또는 OBS 가상 카메라 연결 권한을 확인해 주세요."));
        return false;
      }
    },
    [refreshDevices, releaseAllMedia, selectedDeviceId],
  );

  return {
    state: {
      kind,
      label,
      imageUrl,
      videoUrl,
      stream,
      devices,
      selectedDeviceId,
      error,
    } satisfies ReferenceBackdropState,
    selectImageFile,
    selectVideoFile,
    selectMediaFile,
    startCamera,
    clearBackdrop,
    refreshDevices,
    setSelectedDeviceId,
  };
}
