import { ImageOff, LoaderCircle, Pause, Play, RotateCcw } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Button } from "../../components/ui/button";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import {
  acquireThumbnail,
  type CachedThumbnail,
  forgetThumbnail,
  thumbnailScope,
  verifyThumbnail,
} from "../../services/thumbnail-cache";
import "./cuesheet-thumbnail.css";

/** Cards display captured pixels. Only a visible, authorized card owns a video decoder. */
export const CuesheetThumbnail = memo(function CuesheetThumbnail({
  api,
  kind,
  id,
  revision,
  title,
}: {
  api: GraphicApi;
  kind: "native" | "html";
  id: string;
  revision: number;
  title: string;
}) {
  useLocale();
  const scopedSnapshot = useCallback(() => thumbnailScope(api), [api]);
  const auth = useSyncExternalStore(api.session.subscribe, scopedSnapshot);
  const host = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [tabVisible, setTabVisible] = useState(
    document.visibilityState === "visible",
  );
  const [reduced, setReduced] = useState(
    matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const [paused, setPaused] = useState(false),
    [attempt, retry] = useState(0);
  const key = JSON.stringify([kind, id, revision]);
  const [result, setResult] = useState<{
    key: string;
    auth: typeof auth;
    value: CachedThumbnail | null;
    error: boolean;
  } | null>(null);
  const [decoderError, setDecoderError] = useState(false);
  const retryRef = useRef(false);
  const bindVideo = useCallback((node: HTMLVideoElement | null) => {
    if (!node) return;
    return () => {
      node.pause();
      node.removeAttribute("src");
      node.load();
    };
  }, []);
  useEffect(() => {
    const node = host.current;
    if (!node) return;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(!!entry?.isIntersecting),
    );
    observer.observe(node);
    const visibility = () =>
      setTabVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", visibility);
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const changed = () => setReduced(media.matches);
    media.addEventListener("change", changed);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", visibility);
      media.removeEventListener("change", changed);
    };
  }, []);
  const active =
    visible && tabVisible && api.allowed() && api.allowed("asset.use");
  useEffect(() => {
    void attempt;
    if (!active) return;
    let live = true;
    if (retryRef.current) {
      forgetThumbnail(api, kind, id, revision);
      retryRef.current = false;
    }
    setResult(null);
    setDecoderError(false);
    const handle = acquireThumbnail(api, kind, id, revision);
    void handle.task
      .then((value) => {
        if (live && thumbnailScope(api) === auth)
          setResult({ key, auth, value, error: false });
      })
      .catch(() => {
        if (live && thumbnailScope(api) === auth)
          setResult({ key, auth, value: null, error: true });
      });
    return () => {
      live = false;
      handle.release();
    };
  }, [api, kind, id, revision, key, auth, active, attempt]);
  const current =
    result?.key === key && result.auth === auth && active ? result : null;
  const value = current?.value;
  useEffect(() => {
    if (!value || !active) return;
    const stop = new AbortController();
    let pending = false;
    const timer = setInterval(() => {
      if (pending) return;
      pending = true;
      void verifyThumbnail(api, value, stop.signal)
        .catch(() => {
          if (!stop.signal.aborted)
            setResult({ key, auth, value: null, error: true });
        })
        .finally(() => {
          pending = false;
        });
    }, 10000);
    return () => {
      clearInterval(timer);
      stop.abort();
    };
  }, [api, value, active, key, auth]);
  const failed = current?.error || (current && decoderError);
  const playing = !!value?.motion && active && !paused && !reduced && !failed;
  return (
    <div
      className="cue-library-thumb"
      ref={host}
      data-thumbnail-ref={`${kind}:${id}@${revision}`}
      data-thumbnail-key={value?.metadata.key}
      data-thumbnail-state={
        failed
          ? "error"
          : value
            ? playing
              ? "playing"
              : "poster"
            : active
              ? "loading"
              : "idle"
      }
    >
      {value ? (
        playing ? (
          <video
            ref={bindVideo}
            key={value.metadata.key}
            src={value.motion ?? undefined}
            poster={value.poster}
            autoPlay
            muted
            playsInline
            loop
            aria-label={tr(
              "{{value0}} 게시 r{{value1}} 기본 입력 모션 미리보기",
              { value0: title, value1: revision },
            )}
            onError={() => setDecoderError(true)}
          />
        ) : (
          <img
            src={value.poster}
            alt={tr("{{value0}} 게시 r{{value1}} 기본 입력 미리보기", {
              value0: title,
              value1: revision,
            })}
            onError={() => setResult({ key, auth, value: null, error: true })}
          />
        )
      ) : (
        <span
          role="img"
          aria-label={tr("{{value0}} 미리보기 {{value1}}", {
            value0: title,
            value1: failed
              ? tr("확인 필요")
              : active
                ? tr("불러오는 중")
                : tr("대기"),
          })}
        >
          {failed ? <ImageOff size={18} /> : <LoaderCircle size={18} />}
        </span>
      )}
      {failed && active ? (
        <Button
          size="icon"
          variant="outline"
          className="cue-thumbnail-control"
          title={tr("미리보기 다시 확인")}
          aria-label={tr("{{value0}} 썸네일 다시 확인", { value0: title })}
          onClick={() => {
            retryRef.current = true;
            retry((n) => n + 1);
          }}
        >
          <RotateCcw size={12} />
        </Button>
      ) : value?.motion && !reduced ? (
        <Button
          size="icon"
          variant="outline"
          className="cue-thumbnail-control"
          title={playing ? tr("모션 일시정지") : tr("모션 재생")}
          aria-label={`${title} ${playing ? "모션 일시정지" : "모션 재생"}`}
          onClick={() => setPaused((value) => !value)}
        >
          {playing ? <Pause size={12} /> : <Play size={12} />}
        </Button>
      ) : null}
    </div>
  );
});
