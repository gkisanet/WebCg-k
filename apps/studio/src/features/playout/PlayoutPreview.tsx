import {
  canonicalJson,
  type GraphicPublication,
  type HtmlGraphicPublication,
  isCuesheetHtml,
  type PlayoutBlock,
  playoutUsageReference,
} from "@webcg/contracts";
import { MAX_RENDER_PIXELS } from "@webcg/scene";
import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  type MixedPreviewControl,
  MixedUsagePreview,
} from "../../components/MixedUsagePreview";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import { MonitorViewport } from "./MonitorViewport";

type Props = {
  api: GraphicApi;
  serverNow?: () => number;
  onReady?: (ready: boolean) => void;
  blocks: PlayoutBlock[];
  standbyBlocks?: PlayoutBlock[];
  publications: Map<string, GraphicPublication>;
  htmlPublications?: Map<string, HtmlGraphicPublication>;
};
type Plane = { key: string; block: PlayoutBlock; shown: boolean };
function keyFor(block: PlayoutBlock, props: Props) {
  const ref = playoutUsageReference(block.usage);
  const key = `${ref.id}@${ref.revision}`;
  return canonicalJson([
    block.id,
    isCuesheetHtml(block.usage)
      ? { ...block.usage, htmlStep: "", htmlInputs: {} }
      : block.usage,
    block.transitions,
    isCuesheetHtml(block.usage)
      ? props.htmlPublications?.get(key)
      : props.publications.get(key),
  ]);
}
function PreviewPlane({
  plane,
  props,
  active,
  exiting,
  prepared,
  remove,
  reportError,
  frameReady,
  zIndex,
}: {
  plane: Plane;
  props: Props;
  active: boolean;
  exiting: boolean;
  prepared: (key: string, ready: boolean, pixels: number) => void;
  remove: (key: string) => void;
  reportError: (key: string, error: string) => void;
  frameReady: (key: string, ready: boolean) => void;
  zIndex: number;
}) {
  useLocale();
  const control = useRef<MixedPreviewControl | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const receiveReady = useCallback(
    (ready: boolean) => {
      setReady(ready);
      frameReady(plane.key, ready);
    },
    [frameReady, plane.key],
  );
  const report = useCallback(
    (value: boolean, pixels: number) => prepared(plane.key, value, pixels),
    [plane.key, prepared],
  );
  const fault = useCallback(
    (error: string) => reportError(plane.key, error),
    [plane.key, reportError],
  );
  const html = isCuesheetHtml(plane.block.usage);
  const nativeEntered = useRef(false);
  const transition = plane.block.transitions?.[exiting ? "out" : "in"];
  const duration = transition?.kind === "fade" ? transition.durationMs : 0;
  useLayoutEffect(() => {
    const node = host.current;
    if (html || !active || !ready || !node) return;
    // Freeze the current frame before changing direction. OUT may interrupt IN,
    // and a quick re-selection may interrupt OUT on the same prepared plane.
    const from = nativeEntered.current
      ? Number(getComputedStyle(node).opacity)
      : 0;
    const to = exiting ? 0 : 1;
    nativeEntered.current = true;
    node.style.opacity = String(from);
    let cancelled = false;
    let animation: Animation | undefined;
    const finish = () => {
      if (cancelled) return;
      // Persist the last frame before removing the animation effect or asking
      // React to unmount. Otherwise the underlying opacity of 1 flashes back.
      node.style.opacity = String(to);
      animation?.cancel();
      if (exiting) remove(plane.key);
    };
    if (duration && from !== to) {
      animation = node.animate([{ opacity: from }, { opacity: to }], {
        duration,
        fill: "forwards",
      });
      void animation.finished.then(finish, () => {});
    } else finish();
    return () => {
      cancelled = true;
      node.style.opacity = getComputedStyle(node).opacity;
      animation?.cancel();
    };
  }, [html, active, ready, exiting, duration, plane.key, remove]);
  const leaving = useRef(exiting);
  leaving.current = exiting;
  const [outRunning, setOutRunning] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!html || !exiting || !ready || outRunning) return;
    setOutRunning(true);
    void (async () => {
      await control.current?.run("out");
      if (!mounted.current) return;
      if (leaving.current) remove(plane.key);
      // Reconcile with the latest requested step after OUT, without replaying
      // an IN already queued by a step change during the exit.
      else await control.current?.run("activate");
    })()
      .catch(() => {
        if (mounted.current && leaving.current) remove(plane.key);
      })
      .finally(() => {
        if (mounted.current) setOutRunning(false);
      });
  }, [html, exiting, ready, plane.key, remove, outRunning]);
  return (
    <div
      ref={host}
      data-pvw-plane={plane.block.id}
      data-pvw-active={active}
      data-pvw-exiting={exiting}
      style={{
        position: "absolute",
        inset: 0,
        visibility: active ? "visible" : "hidden",
        opacity: active ? 1 : 0,
        pointerEvents: "none",
        zIndex,
      }}
    >
      <MixedUsagePreview
        serverNow={props.serverNow}
        api={props.api}
        blocks={[plane.block]}
        publications={props.publications}
        htmlPublications={props.htmlPublications}
        label={`PVW · ${plane.block.usage.title}`}
        active={active}
        onError={fault}
        onPrepared={report}
        onReady={receiveReady}
        control={control}
        controlLayerId={plane.block.id}
      />
    </div>
  );
}
/** Stable planes keep running; incoming planes prepare off screen before the IN/OUT handoff. */
function PreviewScene(props: Props) {
  useLocale();
  const desired = props.blocks.map((block) => ({
    key: keyFor(block, props),
    block,
    shown: false,
  }));
  const wanted = new Set(desired.map((p) => p.key));
  const warm = (props.standbyBlocks ?? [])
    .map((block) => ({ key: keyFor(block, props), block, shown: false }))
    .filter((p) => !wanted.has(p.key));
  const selection = canonicalJson([
    desired.map((p) => [
      p.key,
      isCuesheetHtml(p.block.usage) ? p.block.usage.htmlStep : null,
      isCuesheetHtml(p.block.usage) ? p.block.usage.htmlInputs : null,
    ]),
    warm.map((p) => p.key),
  ]);
  const [scene, setScene] = useState({
    selection,
    planes: [...desired, ...warm].slice(0, 16),
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [frames, setFrames] = useState<Record<string, boolean>>({});
  const frameReady = useCallback(
    (key: string, ready: boolean) =>
      setFrames((old) => (old[key] === ready ? old : { ...old, [key]: ready })),
    [],
  );
  const reportError = useCallback(
    (key: string, error: string) =>
      setErrors((old) => (old[key] === error ? old : { ...old, [key]: error })),
    [],
  );
  const [receipts, setReceipts] = useState<
    Record<string, { ready: boolean; pixels: number }>
  >({});
  if (scene.selection !== selection) {
    const old = new Map(scene.planes.map((p) => [p.key, p]));
    const order = new Map(scene.planes.map((p, index) => [p.key, index]));
    setScene({
      selection,
      planes: [
        ...desired.map((p) =>
          old.has(p.key) ? { ...p, shown: old.get(p.key)?.shown ?? false } : p,
        ),
        ...scene.planes.filter((p) => p.shown && !wanted.has(p.key)),
        ...warm
          .filter((p) => !old.get(p.key)?.shown)
          .map((p) => old.get(p.key) ?? p),
      ]
        .slice(0, 16)
        // Moving a retained iframe's ancestor reloads its document and loses
        // the MessagePort. Keep DOM order; paint order is a separate z-index.
        .sort(
          (a, b) =>
            (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size),
        ),
    });
  }
  const receive = useCallback(
    (key: string, ready: boolean, pixels: number) =>
      setReceipts((old) =>
        old[key]?.ready === ready && old[key]?.pixels === pixels
          ? old
          : { ...old, [key]: { ready, pixels } },
      ),
    [],
  );
  const remove = useCallback((key: string) => {
    setScene((old) => ({
      ...old,
      planes: old.planes.filter((p) => p.key !== key),
    }));
    setReceipts((old) => {
      const next = { ...old };
      delete next[key];
      return next;
    });
  }, []);
  const budgetError =
    scene.planes.reduce((sum, p) => sum + (receipts[p.key]?.pixels ?? 0), 0) >
    MAX_RENDER_PIXELS
      ? "미리보기 메모리 한도를 넘었습니다. 그래픽 수나 크기를 줄여 주세요."
      : "";
  const error = budgetError || desired.map((p) => errors[p.key]).find(Boolean);
  const prepared = !error && desired.every((p) => receipts[p.key]?.ready);
  const frameComplete =
    prepared && desired.length > 0 && desired.every((p) => frames[p.key]);
  useEffect(
    () => props.onReady?.(frameComplete),
    [props.onReady, frameComplete],
  );
  const activateKey = canonicalJson(prepared ? desired.map((p) => p.key) : []);
  useEffect(() => {
    const keys = new Set<string>(JSON.parse(activateKey));
    setScene((old) =>
      old.planes.some((p) => keys.has(p.key) && !p.shown)
        ? {
            ...old,
            planes: old.planes.map((p) =>
              keys.has(p.key) ? { ...p, shown: true } : p,
            ),
          }
        : old,
    );
  }, [activateKey]);
  const [slow, setSlow] = useState(false);
  const paintOrder = new Map(
    [...scene.planes.filter((plane) => !wanted.has(plane.key)), ...desired].map(
      (plane, index) => [plane.key, index],
    ),
  );
  useEffect(() => {
    void selection;
    setSlow(false);
    if (prepared) return;
    const timer = setTimeout(() => setSlow(true), 800);
    return () => clearTimeout(timer);
  }, [prepared, selection]);
  return (
    <div
      className="playout-preview"
      role="img"
      aria-label={tr("프로젝트 PVW 합성 미리보기")}
      data-status={prepared ? "ready" : "waiting"}
    >
      {!budgetError &&
        scene.planes.map((plane) => (
          <PreviewPlane
            key={plane.key}
            plane={plane}
            frameReady={frameReady}
            props={props}
            active={plane.shown || (prepared && wanted.has(plane.key))}
            exiting={prepared && plane.shown && !wanted.has(plane.key)}
            prepared={receive}
            remove={remove}
            reportError={reportError}
            zIndex={paintOrder.get(plane.key) ?? 0}
          />
        ))}
      {!desired.length && !scene.planes.some((p) => p.shown) && (
        <div className="playout-monitor-message">
          {tr("이 위치에 그래픽이 없습니다.")}
        </div>
      )}
      {(slow || error) && (
        <div
          className="playout-pvw-preparing"
          role={error ? "alert" : "status"}
        >
          {error || tr("다음 그래픽 준비 중")}{" "}
          <button
            type="button"
            onClick={() => {
              setReceipts({});
              setErrors({});
              setScene({ selection: "", planes: [] });
            }}
          >
            {tr("다시 확인")}
          </button>
        </div>
      )}
    </div>
  );
}
export const PlayoutPreview = memo(function PlayoutPreview(props: Props) {
  useLocale();
  const auth = useSyncExternalStore(
    props.api.session.subscribe,
    props.api.session.snapshot,
  );
  const authority = useRef({ auth, api: props.api, generation: 0 });
  if (authority.current.auth !== auth || authority.current.api !== props.api)
    authority.current = {
      auth,
      api: props.api,
      generation: authority.current.generation + 1,
    };
  return (
    <MonitorViewport>
      {props.api.allowed("asset.use") ? (
        <PreviewScene key={authority.current.generation} {...props} />
      ) : (
        <p role="alert">{tr("자산 접근을 다시 확인하세요.")}</p>
      )}
    </MonitorViewport>
  );
});
