const PLAYOUT_READ_YIELD_MS = 100;

/** Give command delivery a short window before starting expensive monitor reads.
 * No data is cached. Every delayed read keeps its signal and authorization checks.
 */
export class PlayoutRequestPriority {
  private until = 0;

  command() {
    const now = performance.now();
    // A burst of commands must not keep extending an observer's wait.
    if (now >= this.until) this.until = now + PLAYOUT_READ_YIELD_MS;
  }

  readDeadline() {
    return performance.now() + PLAYOUT_READ_YIELD_MS;
  }

  wait(signal: AbortSignal, deadline: number): Promise<void> | undefined {
    const remaining = Math.min(this.until, deadline) - performance.now();
    if (remaining <= 0) return;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const aborted = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", aborted);
        reject(signal.reason);
      };
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", aborted);
        resolve();
      }, remaining);
      signal.addEventListener("abort", aborted, { once: true });
      if (signal.aborted) aborted();
    });
  }
}

export function isPlayoutObservationRead(path: string) {
  const pathname = path.split("?", 1)[0] ?? "";
  return (
    /^\/playout-observations(?:\/[^/]+)?$/.test(pathname) ||
    /^\/playout-projects\/[^/]+\/source-review$/.test(pathname) ||
    /^\/playout-projects\/[^/]+\/sessions(?:\/[^/]+(?:\/(?:controllers|commands))?)?$/.test(
      pathname,
    )
  );
}
