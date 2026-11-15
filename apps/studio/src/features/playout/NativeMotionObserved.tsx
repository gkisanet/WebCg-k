import {
  type NativeMotionPlayoutInput,
  nativeMotionPreparationInput,
  type PlayoutMotionSample,
} from "@webcg/contracts";
import {
  prepareSceneMotionPlayer,
  type SceneMotionPlayer,
  SceneRuntime,
} from "@webcg/scene";
import { useEffect, useRef } from "react";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import { frozenProgramAssetFetcher } from "../../services/frozen-program-assets";
import { workspaceAssetFetcher } from "../../services/workspace-assets";
import type { PgmWatchFrame } from "./pgm-watch-model";

/** Reconstruct only the renderer's last confirmed position. Never issue a
 * command, advance a step, or start an independent preview clock in PGM. */
export function NativeMotionObserved({
  api,
  input,
  sample,
  frame,
  stamp,
  notify,
  authorized,
}: {
  api: GraphicApi;
  input: NativeMotionPlayoutInput;
  sample?: PlayoutMotionSample;
  frame: PgmWatchFrame;
  stamp: string;
  notify: (ready: boolean, error?: string) => void;
  authorized: () => boolean;
}) {
  useLocale();
  const host = useRef<HTMLDivElement>(null),
    canvas = useRef<HTMLCanvasElement>(null);
  const player = useRef<SceneMotionPlayer | null>(null);
  const latest = useRef({ input, sample, frame, notify });
  latest.current = { input, sample, frame, notify };
  const draw = useRef(() => {});
  draw.current = () => {
    if (!authorized() || !player.current) return;
    const { input, sample, notify } = latest.current;
    if (!sample || sample.step !== input.step) {
      notify(false, "모션 재생 위치를 확인하지 못했습니다.");
      return;
    }
    try {
      const state = player.current.seek(sample.step, sample.timeMs);
      notify(
        state.frame.status === "ready",
        state.frame.status === "ready" ? undefined : "관측 모션 준비 실패",
      );
    } catch {
      notify(false, "관측 모션 준비 실패");
    }
  };
  useEffect(() => {
    void stamp;
    const node = canvas.current,
      container = host.current;
    if (!node || !container) return;
    let stopped = false,
      generation = 0;
    const { input, frame } = latest.current;
    const transport = workspaceAssetFetcher({
      apiOrigin: location.origin,
      workspaceId: api.workspace,
      accessToken: () =>
        authorized() ? api.session.accessToken() : Promise.resolve(null),
    });
    const runtime = new SceneRuntime(node, undefined, {
      fetchAsset: frozenProgramAssetFetcher({
        manifest: frame.assets,
        fetchAsset: transport,
        isAuthorized: authorized,
      }),
    });
    const update = async () => {
      const request = ++generation;
      player.current?.dispose();
      player.current = null;
      latest.current.notify(false);
      if (!container.clientWidth || !container.clientHeight || !authorized())
        return;
      try {
        const prepared = await prepareSceneMotionPlayer(
          runtime,
          nativeMotionPreparationInput(input),
          {
            left: 0,
            top: 0,
            width: container.clientWidth,
            height: container.clientHeight,
            dpr: devicePixelRatio,
          },
        );
        if (stopped || request !== generation || !authorized()) {
          prepared.player?.dispose();
          return;
        }
        if (!prepared.player) throw Error("motion_observation_failed");
        player.current = prepared.player;
        draw.current();
      } catch {
        if (!stopped && request === generation)
          latest.current.notify(false, "관측 모션 준비 실패");
      }
    };
    const observer = new ResizeObserver(() => void update());
    observer.observe(container);
    void update();
    return () => {
      stopped = true;
      generation++;
      observer.disconnect();
      player.current?.dispose();
      player.current = null;
      runtime.dispose();
      node.width = node.height = 0;
    };
  }, [api, stamp, authorized]);
  useEffect(() => {
    void sample;
    draw.current();
  }, [sample]);
  return (
    <div ref={host} style={{ position: "absolute", inset: 0 }}>
      <canvas ref={canvas} role="img" aria-label={tr("PGM 모션 관측 프레임")} />
    </div>
  );
}
