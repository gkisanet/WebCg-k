// Serialized into the opaque-origin frame. Keep this function self-contained:
// no runtime imports, closures over module state, eval, or Studio capabilities.
// biome-ignore lint/correctness/noUnusedVariables: called by the host's raw bootstrap script, never imported into Studio's execution realm.
function htmlRuntimeBootstrap(identity) {
  const connect = (event) => {
    if (
      event.source !== parent ||
      event.origin !== identity.origin ||
      event.data?.event !== "webcg-html-connect" ||
      event.data?.nonce !== identity.nonce ||
      !event.ports[0]
    )
      return;
    window.removeEventListener("message", connect);
    const port = event.ports[0];
    const instance = event.data.instance,
      buildId = event.data.build;
    let clock = { nowMs: Date.now(), at: performance.now() };
    let build;
    let hooks = {};
    let state = { step: "intro", visible: true };
    let data = {};
    let active = null;
    let highest = 0;
    let playback = null;
    let prepared = false;
    let renderLoop = null;
    let renderFrame = 0;
    let renderFailed = false;
    const targets = [];
    const mounts = [];
    let exitMotion = null;
    const animations = () =>
      targets.flatMap(({ root }) =>
        [...root.querySelectorAll("*")].flatMap((node) => node.getAnimations()),
      );
    const rememberExitMotion = () => {
      if (!exitMotion) return;
      for (const animation of animations())
        if (!exitMotion.before.has(animation))
          exitMotion.animations.add(animation);
    };
    const resumeLoops = () => {
      for (const animation of animations())
        if (animation.effect?.getTiming().iterations === Infinity)
          animation.play();
    };
    const resetExitMotion = () => {
      rememberExitMotion();
      // An OUT hook can leave forwards-filled effects at opacity 0. Retire only
      // effects created by that hook; existing CSS/step/hold animations survive.
      for (const animation of exitMotion?.animations ?? []) animation.cancel();
      exitMotion = null;
    };
    const errorText = (error) => {
      const message =
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error);
      const location = error?.stack?.match(/webcg-graphic\.js:(\d+):(\d+)/);
      return location
        ? `${message} (그래픽 JS ${location[1]}행 ${location[2]}열)`
        : message;
    };
    const contextError = (error) =>
      `${active?.operation ?? "실행"}${active?.stage ? ` → ${active.stage}` : ""}: ${errorText(error)}`;
    const reply = (request, ok, error) =>
      port.postMessage({ instance, build: buildId, request, ok, state, error });
    const fault = (message) =>
      port.postMessage({
        instance,
        build: buildId,
        event: "error",
        request: active?.id,
        error: contextError(message),
      });
    const draw = () => {
      const result = renderLoop?.(performance.now());
      if (result && typeof result.then === "function") {
        // Per-frame work must be synchronous; asynchronous preparation belongs
        // in warmup(), where failure and cancellation can be awaited.
        Promise.resolve(result).catch(() => {});
        throw new Error("setRenderLoop 콜백은 비동기 함수일 수 없습니다.");
      }
    };
    const syncRenderLoop = () => {
      if (
        !prepared ||
        !state.visible ||
        playback === false ||
        !renderLoop ||
        renderFailed
      ) {
        cancelAnimationFrame(renderFrame);
        renderFrame = 0;
        return;
      }
      if (renderFrame) return;
      renderFrame = requestAnimationFrame(() => {
        renderFrame = 0;
        try {
          draw();
          syncRenderLoop();
        } catch (error) {
          renderFailed = true;
          fault(error);
        }
      });
    };
    const setRenderLoop = (callback) => {
      if (callback !== null && typeof callback !== "function")
        throw new Error("setRenderLoop에는 함수 또는 null을 전달해야 합니다.");
      renderLoop = callback;
      syncRenderLoop();
    };
    window.addEventListener("error", (e) => fault(e.error ?? e.message));
    window.addEventListener("unhandledrejection", (e) => fault(e.reason));
    document.addEventListener("securitypolicyviolation", (e) =>
      fault(`허용하지 않은 자산/실행 경로: ${e.violatedDirective}`),
    );
    const bind = () => {
      for (const { root } of targets) {
        for (const node of root.querySelectorAll("[data-field]")) {
          const key = node.dataset.field ?? "";
          if (!Object.hasOwn(data, key)) continue;
          if (node instanceof HTMLImageElement) {
            const value = String(data[key]);
            if (!value) {
              node.removeAttribute("src");
              continue;
            }
            if (!/^data:image\//i.test(value))
              throw new Error(`이미지 자산을 찾을 수 없습니다: ${key}`);
            node.src = value;
          } else node.textContent = String(data[key]);
        }
        for (const node of root.querySelectorAll("[data-step]"))
          node.hidden = node.dataset.step !== state.step;
      }
      for (const mount of mounts)
        mount.style.visibility = state.visible ? "visible" : "hidden";
    };
    const assets = async (progress) => {
      progress("서체 로딩: WebCG Preview");
      await document.fonts.load('16px "WebCG Preview"');
      for (const f of build.fontFaces ?? []) {
        progress(`서체 로딩: ${f.family}`);
        await document.fonts.load(`${f.style} ${f.weight} 16px "${f.family}"`);
      }
      await document.fonts.ready;
      progress("이미지 로딩");
      await Promise.all(
        targets.flatMap((t) =>
          [...t.root.querySelectorAll("img")]
            .filter((img) => img.hasAttribute("src"))
            .map(async (img) => {
              try {
                await img.decode();
              } catch {
                throw new Error(
                  `이미지를 불러오지 못했습니다: ${img.dataset.field ?? img.alt ?? "이미지"}`,
                );
              }
            }),
        ),
      );
    };
    port.onmessage = async ({ data: message }) => {
      if (message?.instance !== instance || message.build !== buildId) return;
      if (typeof message.playback === "boolean") {
        // Standalone previews derive playback from visibility. Compositors
        // explicitly fence loops while a visible settled pose is still off air.
        if (playback !== null) {
          playback = message.playback;
          syncRenderLoop();
        }
        return;
      }
      if (Number.isFinite(message.clockNowMs) && message.clockNowMs >= 0) {
        clock = { nowMs: message.clockNowMs, at: performance.now() };
        return;
      }
      if (message.cancel) {
        if (active && active.id === message.cancel) {
          active.abort.abort();
          renderFailed = true;
          syncRenderLoop();
        }
        return;
      }
      const { request, operation, payload } = message;
      if (!Number.isInteger(request) || request <= highest) return;
      highest = request;
      if (active) {
        active.abort.abort();
        reply(active.id, false, "새 요청으로 실행을 취소했습니다.");
      }
      const abort = new AbortController();
      active = { id: request, abort, operation, stage: "요청 수신" };
      const isCurrent = () => active?.id === request && !abort.signal.aborted;
      const progress = (stage) => {
        if (!isCurrent()) return;
        active.stage = stage;
        port.postMessage({
          instance,
          build: buildId,
          event: "progress",
          request,
          stage,
        });
      };
      const previous = { data, state };
      try {
        if (operation === "prepare") {
          if (
            build ||
            payload?.build?.version !== 1 ||
            payload.build.id !== buildId
          )
            throw new Error("지원하지 않거나 중복된 실행 준비 요청입니다.");
          build = payload.build;
          playback = payload.playbackControlled ? false : null;
          const fonts = build.doc.fonts ?? [],
            faces = build.fontFaces ?? [];
          if (
            fonts.length !== faces.length ||
            fonts.some(
              (f) =>
                !faces.some(
                  (x) =>
                    x.family === f.family &&
                    x.weight === f.font.weight &&
                    x.style === f.font.style,
                ),
            )
          )
            throw new Error("필수 서체 준비 정보가 없습니다.");
          for (const f of faces) {
            progress(`서체 파일 로딩: ${f.family}`);
            const face = new FontFace(f.family, `url("${f.source}")`, {
              weight: String(f.weight),
              style: f.style,
            });
            await face.load();
            document.fonts.add(face);
          }
          data = payload.data;
          state = payload.state;
          progress("HTML/CSS 구성");
          for (const target of build.targets) {
            const mount = document.createElement("div");
            mount.dataset.target = target.id;
            Object.assign(mount.style, {
              position: "absolute",
              left: `${target.x}px`,
              top: `${target.y}px`,
              width: `${target.width}px`,
              height: `${target.height}px`,
              overflow: "hidden",
              contain: "strict",
              containerType: "size",
            });
            const root = mount.attachShadow({ mode: "open" });
            const style = document.createElement("style");
            const defaultFace = build.doc.fonts?.find(
              (f) => f.family === build.doc.defaultFont,
            );
            style.textContent = `:host{font-weight:${defaultFace?.font.weight ?? 400};font-style:${defaultFace?.font.style ?? "normal"};font-family:'${build.doc.defaultFont ?? "WebCG Preview"}',sans-serif}body{margin:0;width:100%;height:100%;font-family:inherit}\n${build.doc.css.replace(/:root\b/g, ":host")}\n[hidden]{display:none!important}`;
            const parsed = new DOMParser().parseFromString(
              build.doc.html,
              "text/html",
            );
            for (const node of parsed.querySelectorAll(
              "script,iframe,object,embed,link,meta,base,form,input,button,textarea,select,video,audio,foreignObject",
            ))
              node.remove();
            for (const node of parsed.querySelectorAll("*"))
              for (const attr of [...node.attributes]) {
                if (
                  /^on/i.test(attr.name) ||
                  [
                    "srcdoc",
                    "href",
                    "xlink:href",
                    "srcset",
                    "action",
                    "formaction",
                    "target",
                  ].includes(attr.name)
                )
                  node.removeAttribute(attr.name);
              }
            const body = document.createElement("body");
            body.append(...parsed.body.childNodes);
            root.append(style, body);
            document.body.append(mount);
            mounts.push(mount);
            targets.push({
              id: target.id,
              width: target.width,
              height: target.height,
              root,
            });
          }
          bind();
          await assets(progress);
          progress("JavaScript 모듈 로딩");
          const url = URL.createObjectURL(
            new Blob([build.doc.js, "\n//# sourceURL=webcg-graphic.js\n"], {
              type: "text/javascript",
            }),
          );
          try {
            const module = await import(/* @vite-ignore */ url);
            if (
              module.default !== undefined &&
              typeof module.default !== "function"
            )
              throw new Error(
                "JavaScript의 default export는 동작을 반환하는 함수여야 합니다.",
              );
            progress("JavaScript 초기화(default)");
            hooks = module.default
              ? await module.default(
                  Object.freeze({
                    instance,
                    now: () => clock.nowMs + performance.now() - clock.at,
                    setRenderLoop,
                    targets: Object.freeze(targets),
                    width: build.doc.layout.grid.width,
                    height: build.doc.layout.grid.height,
                    steps: structuredClone(build.doc.steps),
                  }),
                )
              : {};
            if (!hooks || typeof hooks !== "object")
              throw new Error("실행 함수가 동작 객체를 반환해야 합니다.");
            if (
              build.doc.renderProfile === "webgl-managed" &&
              typeof hooks.warmup !== "function"
            )
              throw new Error(
                "webgl-managed는 warmup()과 setRenderLoop()가 필요합니다.",
              );
            if (build.doc.playoutMotion) {
              for (const name of [
                "settle",
                ...(build.doc.playoutMotion.in ? ["show"] : []),
                ...(build.doc.playoutMotion.out ? ["out"] : []),
              ])
                if (typeof hooks[name] !== "function")
                  throw new Error(
                    `자체 모션 선언에 필요한 ${name} 동작이 없습니다.`,
                  );
            }
          } finally {
            URL.revokeObjectURL(url);
          }
          progress("prepare() 실행");
          await hooks.prepare?.({
            data: structuredClone(data),
            step: state.step,
            signal: abort.signal,
          });
          if (isCurrent() && build.doc.renderProfile === "webgl-managed") {
            await assets(progress);
            progress("warmup() 실행: 셰이더·텍스처 준비");
            await hooks.warmup({
              data: structuredClone(data),
              step: state.step,
              signal: abort.signal,
            });
            if (isCurrent() && !renderLoop)
              throw new Error(
                "webgl-managed는 첫 프레임을 그릴 setRenderLoop()가 필요합니다.",
              );
          }
          if (isCurrent() && state.visible) {
            // A standalone preview's show() may finish from the render loop.
            // Warmup has completed; do not deadlock it behind prepare's reply.
            // Compositor candidates keep visible=false/playback=false instead.
            prepared = true;
            syncRenderLoop();
            progress("show() 실행");
            await hooks.show?.({
              data: structuredClone(data),
              step: state.step,
              signal: abort.signal,
            });
          }
          await assets(progress);
        } else if (operation === "resume-loops") {
          if (!build) throw new Error("실행 준비가 필요합니다.");
          if (state.visible) resumeLoops();
        } else if (operation === "cut") {
          progress("즉시 숨김(CUT)");
          state = { ...state, visible: false };
          bind();
          syncRenderLoop();
        } else {
          if (!build) throw new Error("실행 준비가 필요합니다.");
          if (operation === "update") data = payload.data;
          if (operation === "settle" && !build.doc.playoutMotion)
            throw new Error("즉시 상태 표현을 지원하지 않는 HTML입니다.");
          if (operation === "show" || operation === "settle") {
            const step = payload.step ?? build.doc.steps[0]?.id ?? "intro";
            if (!build.doc.steps.some((s) => s.id === step))
              throw new Error("문서에 없는 단계입니다.");
            resetExitMotion();
            state = { step, visible: true };
          }
          if (operation === "goto") {
            if (!build.doc.steps.some((s) => s.id === payload.step))
              throw new Error("문서에 없는 단계입니다.");
            if (!state.visible) resetExitMotion();
            state = { step: payload.step, visible: true };
          }
          if (["update", "show", "goto", "settle"].includes(operation)) bind();
          if (operation === "dispose") {
            prepared = false;
            syncRenderLoop();
          } else syncRenderLoop();
          const exit =
            operation === "out"
              ? {
                  before: new Set(animations()),
                  animations: new Set(exitMotion?.animations),
                }
              : null;
          if (exit) exitMotion = exit;
          try {
            progress(`${operation}() 실행`);
            const invocation = hooks[operation]?.({
              data: structuredClone(data),
              step: state.step,
              signal: abort.signal,
            });
            if (exit) rememberExitMotion();
            await invocation;
          } finally {
            if (exit && exitMotion === exit) rememberExitMotion();
          }
          if (isCurrent() && operation === "settle" && payload.resumeLoops)
            resumeLoops();
          if (isCurrent() && (operation === "out" || operation === "dispose")) {
            state = { ...state, visible: false };
            bind();
          }
          if (["update", "show", "goto", "settle"].includes(operation))
            await assets(progress);
        }
        if (isCurrent()) {
          if (
            ["prepare", "update", "show", "goto", "settle"].includes(
              operation,
            ) &&
            renderLoop
          ) {
            progress("첫 프레임 그리기");
            draw();
          }
          if (operation === "prepare") prepared = true;
          syncRenderLoop();
        }
        // Offscreen frames can suspend animation callbacks. Assets and hooks
        // have settled; allow visible frames to paint without blocking hidden
        // previews or command cleanup on a paint callback that never arrives.
        if (isCurrent()) {
          progress("화면 반영");
          const singleFrame = operation === "goto" || operation === "update";
          await new Promise((resolve) => {
            let first = 0,
              second = 0;
            const finish = () => {
              clearTimeout(timer);
              cancelAnimationFrame(first);
              cancelAnimationFrame(second);
              abort.signal.removeEventListener("abort", finish);
              resolve();
            };
            const timer = setTimeout(finish, singleFrame ? 50 : 100);
            abort.signal.addEventListener("abort", finish, { once: true });
            first = requestAnimationFrame(() => {
              if (singleFrame) finish();
              else second = requestAnimationFrame(finish);
            });
          });
        }
        if (isCurrent()) reply(request, true);
      } catch (error) {
        if (isCurrent()) {
          data = previous.data;
          state = previous.state;
          // A failed managed callback/hook must not keep drawing in the
          // background while the host reports or removes the failed instance.
          renderFailed = true;
          syncRenderLoop();
          try {
            bind();
          } catch {
            /* Report the original failure. */
          }
          reply(request, false, contextError(error));
        }
      } finally {
        if (active?.id === request) active = null;
      }
    };
  };
  window.addEventListener("message", connect);
  parent.postMessage(
    { event: "webcg-html-ready", nonce: identity.nonce },
    identity.origin,
  );
}
