type Entry<T> = {
  key: string;
  abort: AbortController;
  promise: Promise<T>;
  pins: number;
  failed: boolean;
  ready: { value: T } | null;
};

/** One selected candidate plus any candidate currently consumed by TAKE.
 * Selecting another PVW may cancel speculative work, never an acquired TAKE.
 * Values are immutable server preparations; this cache grants no execution rights. */
export class PositionPreparationCache<T> {
  private selected: Entry<T> | null = null;
  private entries = new Set<Entry<T>>();

  private select(key: string, load: (signal: AbortSignal) => Promise<T>) {
    if (this.selected?.key === key && !this.selected.failed)
      return this.selected;
    this.clear();
    const abort = new AbortController();
    const entry: Entry<T> = {
      key,
      abort,
      pins: 0,
      failed: false,
      ready: null,
      promise: Promise.resolve().then(() => {
        abort.signal.throwIfAborted();
        return load(abort.signal);
      }),
    };
    this.entries.add(entry);
    this.selected = entry;
    // A speculative failure is retried on the next explicit acquisition.
    void entry.promise.then(
      (value) => {
        entry.ready = { value };
      },
      () => {
        entry.failed = true;
      },
    );
    return entry;
  }

  warm(key: string, load: (signal: AbortSignal) => Promise<T>) {
    return this.select(key, load).promise;
  }

  acquire(key: string, load: (signal: AbortSignal) => Promise<T>) {
    const entry = this.select(key, load);
    entry.pins++;
    let released = false;
    return {
      promise: entry.promise,
      ready: entry.ready,
      release: () => {
        if (released) return;
        released = true;
        entry.pins--;
        if (this.selected !== entry && !entry.pins) this.discard(entry);
      },
    };
  }

  private discard(entry: Entry<T>) {
    entry.abort.abort();
    this.entries.delete(entry);
  }

  clear() {
    const previous = this.selected;
    this.selected = null;
    if (previous && !previous.pins) this.discard(previous);
  }

  dispose() {
    this.selected = null;
    for (const entry of this.entries) this.discard(entry);
  }
}
