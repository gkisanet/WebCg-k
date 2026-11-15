import type { PlayoutOutputSnapshot } from "@webcg/contracts";

/** Reuse only work validated against the exact current DB documents and base frame.
 * No authority, lease, renderer permit or mutable execution state is cached.
 * Entries are private copies; changed/corrupt documents always run validation again.
 */
export class PreparedPositionCache {
  private readonly entries = new Map<
    string,
    { snapshot: PlayoutOutputSnapshot; bytes: number }
  >();
  private bytes = 0;

  constructor(
    private readonly maxEntries = 16,
    private readonly maxBytes = 4 * 1024 * 1024,
  ) {}

  resolve(
    binding: unknown[],
    build: () => PlayoutOutputSnapshot,
  ): PlayoutOutputSnapshot {
    const key = JSON.stringify(binding);
    const found = this.entries.get(key);
    if (found) {
      this.entries.delete(key);
      this.entries.set(key, found);
      return structuredClone(found.snapshot);
    }
    const snapshot = build();
    // Count string storage conservatively and bound both entry count and content size.
    const bytes = 2 * (key.length + JSON.stringify(snapshot).length);
    if (this.maxEntries > 0 && bytes <= this.maxBytes) {
      while (
        this.entries.size >= this.maxEntries ||
        this.bytes + bytes > this.maxBytes
      ) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.bytes -= this.entries.get(oldest)?.bytes ?? 0;
        this.entries.delete(oldest);
      }
      this.entries.set(key, { snapshot: structuredClone(snapshot), bytes });
      this.bytes += bytes;
    }
    return snapshot;
  }
}
