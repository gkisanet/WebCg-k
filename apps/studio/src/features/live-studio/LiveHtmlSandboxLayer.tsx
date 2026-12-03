import type { LiveHtmlDocument } from "@webcg/contracts";
import {
  buildHtmlRuntime,
  HtmlRuntimeClient,
  htmlBuildSignature,
} from "@webcg/scene/html-runtime";
import { useEffect, useRef, useState } from "react";

/**
 * Sandboxed 1920x1080 HTML motion graphic overlay layer powered by
 * WebCg-k's opaque-origin iframe runtime (`sandbox="allow-scripts"`).
 * Reused across Studio Monitor, local transparent output (/live-output/),
 * and the AI HTML Motion Studio dialog preview.
 */
export function LiveHtmlSandboxLayer({
  document: doc,
  action,
  playTrigger = 0,
  onError,
}: {
  document: LiveHtmlDocument;
  action: "show" | "settle" | "out";
  playTrigger?: number;
  onError?: (message: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const scaleHostRef = useRef<HTMLDivElement>(null);
  const clientRef = useRef<HtmlRuntimeClient | null>(null);
  const mountedSigRef = useRef("");
  const mountedActionRef = useRef<"show" | "settle" | "out">(action);
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;
  const docRef = useRef(doc);
  docRef.current = doc;

  const [scale, setScale] = useState(0.5);
  const signature = htmlBuildSignature(doc);
  const valuesKey = JSON.stringify(doc.values);
  const firstStep = doc.steps[0]?.id ?? "main";

  // 1단계: 1920x1080 브로드캐스트 프레임을 현재 16:9 컨테이너 너비에 맞춰 정밀 스케일링합니다.
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    const syncScale = () => {
      const width = node.clientWidth;
      if (width > 0) setScale(width / docRef.current.layout.grid.width);
    };
    syncScale();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncScale);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // 2단계: HTML 빌드 시그니처가 바뀌면 새 샌드박스 iframe을 마운트합니다.
  useEffect(() => {
    const host = scaleHostRef.current;
    if (!host) return;
    const abort = new AbortController();
    let cancelled = false;
    const currentDoc = docRef.current;

    const tearDown = () => {
      clientRef.current?.destroy();
      clientRef.current = null;
      mountedSigRef.current = "";
      host.replaceChildren();
    };

    tearDown();

    void (async () => {
      try {
        const build = await buildHtmlRuntime(currentDoc, {
          signal: abort.signal,
        });
        if (cancelled || abort.signal.aborted) return;
        const client = new HtmlRuntimeClient(build, (fault) => {
          if (!cancelled) onErrorRef.current?.(fault);
        });
        client.frame.style.border = "0";
        client.frame.style.display = "block";
        client.frame.style.pointerEvents = "none";
        clientRef.current = client;
        mountedSigRef.current = signature;

        const initialAction = mountedActionRef.current;
        await client.mount(host, currentDoc.values, {
          step: firstStep,
          visible: initialAction === "settle",
        });
        if (cancelled || abort.signal.aborted) {
          client.destroy();
          return;
        }
        onErrorRef.current?.("");
        if (initialAction === "show") {
          await client.command("show", { step: firstStep });
        } else if (initialAction === "settle") {
          await client.command("settle", { step: firstStep });
        }
      } catch (cause) {
        if (cancelled || abort.signal.aborted) return;
        tearDown();
        onErrorRef.current?.(
          cause instanceof Error
            ? cause.message
            : "HTML 모션 그래픽을 실행하지 못했습니다.",
        );
      }
    })();

    return () => {
      cancelled = true;
      abort.abort();
      tearDown();
    };
  }, [firstStep, signature]);

  // 3단계: 동일 그래픽 인스턴스에서 값 변경(update)·IN 재실행·OUT 전환을 프레임 깜빡임 없이 반영합니다.
  useEffect(() => {
    mountedActionRef.current = action;
    const client = clientRef.current;
    if (!client || mountedSigRef.current !== signature || playTrigger < 0)
      return;
    const data = JSON.parse(valuesKey) as LiveHtmlDocument["values"];
    if (action === "out") {
      void client.command("out").catch(() => {});
    } else if (action === "show") {
      void client
        .command("update", { data })
        .then(() => client.command("show", { step: firstStep }))
        .catch(() => {});
    } else {
      void client
        .command("update", { data })
        .then(() => client.command("settle", { step: firstStep }))
        .catch(() => {});
    }
  }, [action, firstStep, playTrigger, signature, valuesKey]);

  return (
    <div
      ref={containerRef}
      className="ls-html-sandbox"
      data-html-revision={doc.revision}
    >
      <div
        ref={scaleHostRef}
        className="ls-html-sandbox-scale"
        style={{
          width: `${doc.layout.grid.width}px`,
          height: `${doc.layout.grid.height}px`,
          transform: `scale(${scale})`,
        }}
      />
    </div>
  );
}
