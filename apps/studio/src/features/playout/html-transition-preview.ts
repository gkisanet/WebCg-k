import type { PlayoutTransitions } from "@webcg/contracts";
import type { HtmlRuntimeClient } from "@webcg/scene/html-runtime";

/** Personal rehearsal of the same opt-in lifecycle used by SessionCompositeOutput. */
export async function previewHtmlTransition(
  client: HtmlRuntimeClient,
  transition: PlayoutTransitions["in"] | undefined,
  side: "in" | "out",
  step: string,
) {
  const frame = client.frame;
  const controlled = !!client.build.doc.playoutMotion;
  if (transition?.kind === "builtin" && !client.build.doc.playoutMotion?.[side])
    throw new Error("이 HTML은 해당 방향의 자체 모션을 지원하지 않습니다.");
  const fade = async () => {
    if (transition?.kind !== "fade") return;
    const animation = frame.animate(
      [{ opacity: side === "in" ? 0 : 1 }, { opacity: side === "in" ? 1 : 0 }],
      { duration: transition.durationMs, fill: "forwards" },
    );
    try {
      await animation.finished;
      frame.style.opacity = side === "in" ? "1" : "0";
    } finally {
      animation.cancel();
    }
  };
  if (side === "in") {
    frame.style.opacity = "1";
    frame.style.visibility = "visible";
    if (transition?.kind === "fade") frame.style.opacity = "0";
    const state = await client.command(
      controlled && transition?.kind !== "builtin" ? "settle" : "show",
      { step, ...(controlled ? { resumeLoops: true } : {}) },
    );
    frame.style.visibility = "visible";
    await fade();
    return state;
  }
  await fade();
  const state = await client.command(
    controlled && transition?.kind !== "builtin" ? "cut" : "out",
  );
  frame.style.visibility = "hidden";
  return state;
}
