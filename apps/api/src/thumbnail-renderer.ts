import { type Browser, chromium } from "playwright";
import type { ThumbnailCaptureInput } from "../../studio/src/services/thumbnail-capture";
import { sha256 } from "./asset-files";

export type ThumbnailPixels = {
  poster: Buffer;
  motion: Buffer | null;
  durationMs: number;
};
export type ThumbnailRenderer = (
  input: ThumbnailCaptureInput,
  signal: AbortSignal,
) => Promise<ThumbnailPixels>;

/** An operator-controlled bundle URL. No user token, cookie or API transport enters the worker. */
export function chromiumThumbnailRenderer(entry: string): ThumbnailRenderer {
  const url = new URL(entry);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/thumbnail-capture.html") ||
    (url.protocol !== "https:" &&
      !(
        url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      ))
  )
    throw new Error("Invalid thumbnail bundle URL");
  return async (input, signal) => {
    let browser: Browser | null = null;
    const cancel = () => {
      void browser?.close().catch(() => {});
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      browser = await chromium.launch({
        headless: true,
        // Keep API credentials/provider keys out of the capture process environment.
        env: Object.fromEntries(
          [
            "PATH",
            "HOME",
            "TMPDIR",
            "LANG",
            "LC_ALL",
            "XDG_CACHE_HOME",
          ].flatMap((key) =>
            process.env[key] === undefined
              ? []
              : [[key, process.env[key] as string]],
          ),
        ),
      });
      signal.throwIfAborted();
      const context = await browser.newContext({
        viewport: { width: input.width, height: input.height },
        deviceScaleFactor: 1,
        serviceWorkers: "block",
        acceptDownloads: false,
      });
      await context.routeWebSocket(/.*/, (socket) => socket.close());
      await context.route("**/*", (route) => {
        const target = new URL(route.request().url());
        return target.origin === url.origin &&
          !target.pathname.startsWith("/api/")
          ? route.continue()
          : route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await page.goto(url.href, { waitUntil: "load" });
      await page.waitForFunction(() => !!window.thumbnailCapture);
      await page.evaluate(
        (input) => window.thumbnailCapture.prepare(input),
        input,
      );
      await page.evaluate(() => window.thumbnailCapture.start());
      const animated = !!input.html || (input.native && "kind" in input.native);
      const frames: Buffer[] = [];
      const fps = 12,
        count = animated ? 24 : 1;
      const start = Date.now();
      for (let i = 0; i < count; i++) {
        signal.throwIfAborted();
        const delay = start + (i * 1000) / fps - Date.now();
        if (delay > 0)
          await new Promise((resolve) => setTimeout(resolve, delay));
        await page.evaluate(() => window.thumbnailCapture.assertHealthy());
        frames.push(
          await page.screenshot({
            type: "png",
            omitBackground: true,
            animations: "allow",
          }),
        );
      }
      await page.evaluate(() => window.thumbnailCapture.assertHealthy());
      const poster = frames[Math.min(3, frames.length - 1)];
      if (!poster) throw new Error("thumbnail_frame_missing");
      const changed = new Set(frames.map(sha256)).size > 1;
      const motion = changed
        ? Buffer.from(
            await page.evaluate(
              ({ frames, fps }) => window.thumbnailCapture.encode(frames, fps),
              { frames: frames.map((frame) => frame.toString("base64")), fps },
            ),
            "base64",
          )
        : null;
      signal.throwIfAborted();
      return { poster, motion, durationMs: motion ? (count * 1000) / fps : 0 };
    } finally {
      signal.removeEventListener("abort", cancel);
      await browser?.close().catch(() => {});
    }
  };
}
