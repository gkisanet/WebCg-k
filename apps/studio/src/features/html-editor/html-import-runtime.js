// Compatibility runs only inside the existing opaque HTML execution frame.
// biome-ignore lint/correctness/noUnusedVariables: embedded as module source by html-import.ts.
function createImportedGraphic(graphic, setup, sourceHtml, bodyAttributes) {
  const native = globalThis;
  const nativeDocument = native.document;
  const instances = [];
  try {
    for (const target of graphic.targets) {
      const root = target.root;
      const body = root.querySelector("body");
      // Classic code can create DOM in this sandbox already. Recreate its local
      // body so ordinary addEventListener controls survive the display sanitizer.
      if (sourceHtml !== null) {
        const parsed = new native.DOMParser().parseFromString(
          sourceHtml,
          "text/html",
        );
        body.replaceChildren(...parsed.body.childNodes);
      }
      for (const [name, value] of bodyAttributes)
        body.setAttribute(name, value);
      const callbacks = { ready: [], data: [], show: [], hide: [] };
      const readyEvents = [];
      const listeners = [];
      const timeouts = new Set(),
        intervals = new Set(),
        frames = new Set();
      const local = Object.create(null);
      let current = {},
        ready = false,
        disposed = false;
      const cleanup = () => {
        disposed = true;
        for (const id of timeouts) native.clearTimeout(id);
        for (const id of intervals) native.clearInterval(id);
        for (const id of frames) native.cancelAnimationFrame(id);
        for (const [object, type, callback, options] of listeners)
          object.removeEventListener(type, callback, options);
        timeouts.clear();
        intervals.clear();
        frames.clear();
      };
      const timeout = (callback, delay, ...args) => {
        if (typeof callback !== "function")
          throw new Error(
            "문자열 타이머는 지원하지 않습니다. 함수 콜백을 사용하세요.",
          );
        const id = native.setTimeout(() => {
          timeouts.delete(id);
          if (!disposed) callback.apply(window, args);
        }, delay);
        timeouts.add(id);
        return id;
      };
      const interval = (callback, delay, ...args) => {
        if (typeof callback !== "function")
          throw new Error(
            "문자열 타이머는 지원하지 않습니다. 함수 콜백을 사용하세요.",
          );
        const id = native.setInterval(() => {
          if (!disposed) callback.apply(window, args);
        }, delay);
        intervals.add(id);
        return id;
      };
      const frame = (callback) => {
        const id = native.requestAnimationFrame((time) => {
          frames.delete(id);
          if (!disposed) callback.call(window, time);
        });
        frames.add(id);
        return id;
      };
      const listen = (object, type, callback, options) => {
        if (type === "DOMContentLoaded" || type === "load") {
          readyEvents.push([type, callback]);
          return;
        }
        object.addEventListener(type, callback, options);
        listeners.push([object, type, callback, options]);
      };
      const document = new Proxy(nativeDocument, {
        get(object, key) {
          if (key === "body" || key === "documentElement") return body;
          if (key === "head") return root;
          if (key === "readyState") return ready ? "complete" : "loading";
          if (key === "querySelector")
            return (selector) => root.querySelector(selector);
          if (key === "querySelectorAll")
            return (selector) => root.querySelectorAll(selector);
          if (key === "getElementById")
            return (id) => root.getElementById(String(id));
          if (key === "getElementsByClassName")
            return (name) =>
              root.querySelectorAll(`.${native.CSS.escape(String(name))}`);
          if (key === "getElementsByTagName")
            return (name) => root.querySelectorAll(String(name));
          if (key === "addEventListener")
            return (type, callback, options) =>
              listen(root, type, callback, options);
          if (key === "removeEventListener")
            return (type, callback, options) => {
              const index = readyEvents.findIndex(
                (item) => item[0] === type && item[1] === callback,
              );
              if (index >= 0) readyEvents.splice(index, 1);
              root.removeEventListener(type, callback, options);
            };
          if (["write", "open", "close"].includes(key))
            return () => {
              throw new Error(
                "document.write/open/close는 지원하지 않습니다. DOM을 갱신하세요.",
              );
            };
          const value = Reflect.get(object, key, object);
          return typeof value === "function" ? value.bind(object) : value;
        },
      });
      const api = {
        onReady: (callback) => callbacks.ready.push(callback),
        onData: (callback) => callbacks.data.push(callback),
        onShow: (callback) => callbacks.show.push(callback),
        onHide: (callback) => callbacks.hide.push(callback),
        getData: () => current,
        get data() {
          return current;
        },
      };
      let window;
      const members = {
        document,
        webcgk: api,
        innerWidth: target.width,
        innerHeight: target.height,
        setTimeout: timeout,
        setInterval: interval,
        requestAnimationFrame: frame,
        clearTimeout: (id) => {
          timeouts.delete(id);
          native.clearTimeout(id);
        },
        clearInterval: (id) => {
          intervals.delete(id);
          native.clearInterval(id);
        },
        cancelAnimationFrame: (id) => {
          frames.delete(id);
          native.cancelAnimationFrame(id);
        },
        addEventListener: (type, callback, options) =>
          listen(native, type, callback, options),
        removeEventListener: (type, callback, options) =>
          native.removeEventListener(type, callback, options),
      };
      window = new Proxy(native, {
        get(object, key) {
          if (["window", "self", "globalThis"].includes(key)) return window;
          if (Object.hasOwn(local, key)) return local[key];
          if (Object.hasOwn(members, key)) return members[key];
          const value = Reflect.get(object, key, object);
          return typeof value === "function" && !/^[A-Z]/.test(String(key))
            ? value.bind(object)
            : value;
        },
        set(_object, key, value) {
          local[key] = value;
          return true;
        },
      });
      const render = (data, step) => {
        current = data;
        for (const node of root.querySelectorAll("[data-step]"))
          node.hidden = node.getAttribute("data-step") !== step;
        for (const node of root.querySelectorAll("[data-field]")) {
          const value = data[node.getAttribute("data-field")];
          if (value === undefined) continue;
          if (node.tagName === "IMG")
            node.setAttribute("src", String(value ?? ""));
          else node.textContent = String(value ?? "");
        }
        for (const node of root.querySelectorAll("[data-cg-bind]")) {
          for (const rule of node
            .getAttribute("data-cg-bind")
            .trim()
            .split(/\s+/)) {
            const split = rule.indexOf(":");
            const property = split > 0 ? rule.slice(0, split) : "";
            const key = split > 0 ? rule.slice(split + 1) : rule;
            if (data[key] === undefined) continue;
            const value = String(data[key] ?? "");
            if (
              ["src", "alt", "title", "placeholder", "value"].includes(property)
            ) {
              if (property !== "src" || !value || /^data:image\//i.test(value))
                node.setAttribute(property, value);
            } else node.textContent = value;
          }
        }
        for (const node of root.querySelectorAll("[data-cg-class]")) {
          for (const rule of node
            .getAttribute("data-cg-class")
            .trim()
            .split(/\s+/)) {
            const [name, key] = rule.split(":");
            if (name && key) node.classList.toggle(name, !!data[key]);
          }
        }
        for (const node of root.querySelectorAll("[data-cg-if]"))
          node.hidden = !data[node.getAttribute("data-cg-if")];
      };
      const emit = async (name, data) => {
        for (const callback of callbacks[name]) await callback(data);
      };
      try {
        setup.call(
          window,
          document,
          window,
          api,
          timeout,
          members.clearTimeout,
          interval,
          members.clearInterval,
          frame,
          members.cancelAnimationFrame,
          window,
          window,
        );
      } catch (error) {
        cleanup();
        throw error;
      }
      instances.push({
        cleanup,
        async run(name, context) {
          render(context.data, context.step);
          if (!ready) {
            ready = true;
            for (const [type, callback] of readyEvents)
              await callback.call(document, new native.Event(type));
            if (typeof local.onload === "function")
              await local.onload.call(window, new native.Event("load"));
            await emit("ready", context.data);
          }
          await emit("data", context.data);
          if (name === "show") await emit("show", context.data);
          if (name === "out") await emit("hide", context.data);
        },
      });
    }
  } catch (error) {
    for (const instance of instances) instance.cleanup();
    throw error;
  }
  const run = (name) => async (context) => {
    for (const instance of instances) await instance.run(name, context);
  };
  return {
    prepare: run("prepare"),
    show: run("show"),
    update: run("update"),
    goto: run("goto"),
    out: run("out"),
    dispose() {
      for (const instance of instances) instance.cleanup();
    },
  };
}
