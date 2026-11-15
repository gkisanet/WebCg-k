import {
  HTML_OUTPUT_RUNTIME_VERSION,
  HTML_VALIDATION_METHOD,
} from "@webcg/contracts";
import { type Browser, chromium } from "playwright";
import type { HtmlValidator } from "./html-validations";

/** Trusted worker bundle only. After boot, deny all network and execute in sandboxed frames without credentials. */
export function chromiumHtmlValidator(entry: string): HtmlValidator {
  const url = new URL(entry);
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !url.pathname.endsWith("/html-validation.html") ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
    )
  )
    throw new Error("Invalid HTML validation bundle URL");
  return async (input, signal) => {
    let browser: Browser | undefined;
    const abort = () => {
      void browser?.close().catch(() => {});
    };
    signal.addEventListener("abort", abort, { once: true });
    try {
      signal.throwIfAborted();
      browser = await chromium.launch({
        headless: true,
        args: ["--js-flags=--max-old-space-size=128"],
        // Do not inherit API database credentials, provider keys or user tokens.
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
        viewport: { width: 960, height: 540 },
        deviceScaleFactor: 1,
        serviceWorkers: "block",
        acceptDownloads: false,
      });
      let executing = false;
      await context.route("**/*", (route) => {
        const target = new URL(route.request().url());
        return !executing &&
          target.origin === url.origin &&
          !target.pathname.startsWith("/api/") &&
          route.request().method() === "GET"
          ? route.continue()
          : route.abort();
      });
      await context.routeWebSocket("**/*", (socket) => socket.close());
      const page = await context.newPage();
      context.on("page", (popup) => {
        if (popup !== page) void popup.close();
      });
      page.on("dialog", (dialog) => {
        void dialog.dismiss();
      });
      page.setDefaultTimeout(10000);
      await page.goto(url.href, { waitUntil: "load", timeout: 10000 });
      await page.waitForFunction(() => !!window.htmlValidation);
      const version = await page.evaluate(() => ({
        method: window.htmlValidation.method,
        runtimeVersion: window.htmlValidation.runtimeVersion,
      }));
      if (
        version.method !== HTML_VALIDATION_METHOD ||
        version.runtimeVersion !== HTML_OUTPUT_RUNTIME_VERSION
      )
        throw new Error("worker_version_mismatch");
      executing = true;
      const initial = await page.evaluate(
        (input) => window.htmlValidation.prepare(input),
        input,
      );
      if (!initial.passed) return initial;
      const preview = await page.screenshot({
        type: "png",
        omitBackground: true,
      });
      const result = await page.evaluate(() => window.htmlValidation.finish());
      signal.throwIfAborted();
      return { ...result, ...(result.passed ? { preview } : {}) };
    } finally {
      signal.removeEventListener("abort", abort);
      await browser?.close().catch(() => {});
    }
  };
}
