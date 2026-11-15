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
    let build;
    let hooks = {};
    let state = { step: "intro", visible: true };
    let data = {};
    let active = null;
    let highest = 0;
    const targets = [];
    const mounts = [];
    const errorText = (error) =>
      error instanceof Error ? error.message : String(error);
    const reply = (request, ok, error) =>
      port.postMessage({ instance, build: buildId, request, ok, state, error });
    const fault = (message) =>
      port.postMessage({
        instance,
        build: buildId,
        event: "error",
        error: message,
      });
    window.addEventListener("error", (e) => fault(e.message));
    window.addEventListener("unhandledrejection", (e) =>
      fault(errorText(e.reason)),
    );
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
    const assets = async () => {
      await document.fonts.ready;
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
      if (message.cancel) {
        if (active && active.id === message.cancel) active.abort.abort();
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
      active = { id: request, abort };
      const isCurrent = () => active?.id === request && !abort.signal.aborted;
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
          data = payload.data;
          state = payload.state;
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
            style.textContent = `${build.doc.css.replace(/:root\b/g, ":host")}\n:host{font-family:'WebCG Preview',sans-serif}body{margin:0;width:100%;height:100%;font-family:inherit} [hidden]{display:none!important}`;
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
          await assets();
          const url = URL.createObjectURL(
            new Blob([build.doc.js], { type: "text/javascript" }),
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
            hooks = module.default
              ? await module.default(
                  Object.freeze({
                    instance,
                    targets: Object.freeze(targets),
                    width: build.doc.layout.grid.width,
                    height: build.doc.layout.grid.height,
                    steps: structuredClone(build.doc.steps),
                  }),
                )
              : {};
            if (!hooks || typeof hooks !== "object")
              throw new Error("실행 함수가 동작 객체를 반환해야 합니다.");
          } finally {
            URL.revokeObjectURL(url);
          }
          await hooks.prepare?.({
            data: structuredClone(data),
            step: state.step,
            signal: abort.signal,
          });
          if (isCurrent() && state.visible)
            await hooks.show?.({
              data: structuredClone(data),
              step: state.step,
              signal: abort.signal,
            });
          await assets();
        } else if (operation === "cut") {
          state = { ...state, visible: false };
          bind();
        } else {
          if (!build) throw new Error("실행 준비가 필요합니다.");
          if (operation === "update") data = payload.data;
          if (operation === "show")
            state = { step: build.doc.steps[0]?.id ?? "intro", visible: true };
          if (operation === "goto") {
            if (!build.doc.steps.some((s) => s.id === payload.step))
              throw new Error("문서에 없는 단계입니다.");
            state = { step: payload.step, visible: true };
          }
          if (["update", "show", "goto"].includes(operation)) bind();
          await hooks[operation]?.({
            data: structuredClone(data),
            step: state.step,
            signal: abort.signal,
          });
          if (isCurrent() && (operation === "out" || operation === "dispose")) {
            state = { ...state, visible: false };
            bind();
          }
          if (operation === "update") await assets();
        }
        if (isCurrent()) reply(request, true);
      } catch (error) {
        if (isCurrent()) {
          data = previous.data;
          state = previous.state;
          try {
            bind();
          } catch {
            /* Report the original failure. */
          }
          reply(request, false, errorText(error));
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
