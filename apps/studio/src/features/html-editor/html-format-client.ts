import type { HtmlCodeLanguage } from "./html-code-tools";

type Result = { formatted: string; cursorOffset: number };
let worker: Worker | undefined;
let serial = 0;
const pending = new Map<
  number,
  {
    resolve: (value: Result) => void;
    reject: (error: Error) => void;
    timeout: ReturnType<typeof setTimeout>;
  }
>();
function fail() {
  for (const task of pending.values()) {
    clearTimeout(task.timeout);
    task.reject(
      new Error("코드 정렬을 완료하지 못했습니다. 입력 코드는 보존했습니다."),
    );
  }
  pending.clear();
  worker?.terminate();
  worker = undefined;
}
export function formatHtmlCode(
  language: HtmlCodeLanguage,
  source: string,
  cursor = 0,
): Promise<Result> {
  if (!worker) {
    worker = new Worker(new URL("./html-format-worker.ts", import.meta.url), {
      type: "module",
    });
    worker.onmessage = (
      event: MessageEvent<{ id: number; result?: Result; error?: string }>,
    ) => {
      const task = pending.get(event.data.id);
      if (!task) return;
      clearTimeout(task.timeout);
      pending.delete(event.data.id);
      if (event.data.result) task.resolve(event.data.result);
      else
        task.reject(
          new Error(event.data.error ?? "코드 정렬을 완료하지 못했습니다."),
        );
    };
    worker.onerror = fail;
  }
  const id = ++serial;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, timeout: setTimeout(fail, 15000) });
    worker?.postMessage({ id, language, source, cursor });
  });
}
