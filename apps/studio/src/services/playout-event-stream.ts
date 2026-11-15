import type { PlayoutEventsReceipt } from "@webcg/contracts";

export type PlayoutEventChanges = {
  execution: boolean;
  observation: boolean;
  controllers: boolean;
};
export const allPlayoutChanges: PlayoutEventChanges = {
  execution: true,
  observation: true,
  controllers: true,
};
type Listener = {
  signal: AbortSignal;
  changed: (changes: PlayoutEventChanges) => void | Promise<void>;
  disposed: Promise<void>;
  close: () => void;
};

/** One authenticated subscription per GraphicApi (actor/workspace). No state or
 * authority cache: hints only trigger each consumer's existing authorized reads.
 */
export class PlayoutEventStream {
  private listeners = new Set<Listener>();
  private running:
    | { stop: AbortController; latest?: PlayoutEventsReceipt }
    | undefined;

  constructor(
    private readonly read: (
      after: string | undefined,
      signal: AbortSignal,
    ) => Promise<PlayoutEventsReceipt>,
    private readonly allowed: () => boolean,
  ) {}

  watch(signal: AbortSignal, changed: Listener["changed"]): Promise<void> {
    if (signal.aborted || !this.allowed()) return Promise.resolve();
    let resolve!: () => void;
    const disposed = new Promise<void>((done) => {
      resolve = done;
    });
    const listener: Listener = {
      signal,
      changed,
      disposed,
      close: () => remove(),
    };
    const remove = () => {
      signal.removeEventListener("abort", remove);
      this.listeners.delete(listener);
      resolve();
      if (!this.listeners.size) {
        this.running?.stop.abort();
        this.running = undefined;
      }
    };
    this.listeners.add(listener);
    signal.addEventListener("abort", remove, { once: true });
    if (signal.aborted) remove();
    else if (!this.running) {
      const run = { stop: new AbortController() };
      this.running = run;
      void this.loop(run);
    } else if (this.running.latest) {
      // A new view cannot inherit another view's earlier state read.
      void this.notify(listener, allPlayoutChanges);
    }
    return disposed;
  }

  private async notify(listener: Listener, changes: PlayoutEventChanges) {
    if (listener.signal.aborted || !this.allowed()) return;
    // A disposed or failing consumer cannot strand the remaining subscribers.
    await Promise.race([
      Promise.resolve().then(() => {
        if (!listener.signal.aborted && this.allowed())
          return listener.changed(changes);
      }),
      listener.disposed,
    ]).catch(() => {});
  }

  private async loop(run: NonNullable<PlayoutEventStream["running"]>) {
    const signal = run.stop.signal;
    try {
      while (!signal.aborted && this.allowed()) {
        try {
          const next = await this.read(run.latest?.cursor, signal);
          if (signal.aborted || !this.allowed()) return;
          const previous = run.latest;
          run.latest = next;
          if (previous?.cursor !== next.cursor) {
            const changes =
              previous?.topics && next.topics
                ? {
                    execution:
                      previous.topics.execution !== next.topics.execution,
                    observation:
                      previous.topics.observation !== next.topics.observation,
                    controllers:
                      previous.topics.controllers !== next.topics.controllers,
                  }
                : allPlayoutChanges;
            await Promise.allSettled(
              [...this.listeners].map((listener) =>
                this.notify(listener, changes),
              ),
            );
          }
        } catch {
          if (signal.aborted || !this.allowed()) return;
          run.latest = undefined;
          await new Promise<void>((resolve) => {
            const done = () => {
              clearTimeout(timer);
              signal.removeEventListener("abort", done);
              resolve();
            };
            const timer = setTimeout(done, 1500);
            signal.addEventListener("abort", done, { once: true });
            if (signal.aborted) done();
          });
        }
      }
    } finally {
      if (this.running === run) {
        for (const listener of [...this.listeners]) listener.close();
      }
    }
  }
}
