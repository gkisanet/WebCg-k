import type { Page } from "@playwright/test";

/** Model browsers that suspend Web Animations in hidden preview iframes. */
export async function pauseHiddenHtmlAnimations(page: Page) {
  const install = () => {
    if (window.parent !== window) {
      let shown = true;
      const paused = new Set<Animation>();
      const animate = Element.prototype.animate;
      window.addEventListener("message", (event) => {
        if (
          event.source !== parent ||
          event.data?.event !== "test-preview-visible"
        )
          return;
        shown = event.data.visible === true;
        if (shown) {
          for (const animation of paused)
            if (animation.playState === "paused") animation.play();
          paused.clear();
        }
      });
      Element.prototype.animate = function (this: Element, frames, options) {
        const animation = animate.call(this, frames, options);
        if (!shown) {
          animation.pause();
          paused.add(animation);
        }
        return animation;
      };
    } else {
      const notify = (frame: HTMLIFrameElement) => {
        if (frame.matches(".hg-runtime-frame"))
          frame.contentWindow?.postMessage(
            {
              event: "test-preview-visible",
              visible: frame.style.visibility !== "hidden",
            },
            "*",
          );
      };
      window.addEventListener("message", (event) => {
        if (event.data?.event === "webcg-html-ready")
          for (const frame of document.querySelectorAll("iframe"))
            if (frame.contentWindow === event.source) notify(frame);
      });
      new MutationObserver((records) => {
        for (const record of records)
          if (record.target instanceof HTMLIFrameElement) notify(record.target);
      }).observe(document, {
        subtree: true,
        attributes: true,
        attributeFilter: ["style"],
      });
    }
  };
  await page.addInitScript(install);
  await page.evaluate(install);
}
