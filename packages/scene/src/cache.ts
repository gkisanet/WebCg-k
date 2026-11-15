import type {
  RenderInput,
  ResolvedSceneData,
  SceneElement,
} from "@webcg/contracts";
import { assetKey, type PreparedAssets } from "./assets";
import {
  type CompositePlan,
  MAX_RENDER_PIXELS,
  type RenderBuffer,
  type RenderBuffers,
} from "./compositing";
import type { TextLayout } from "./draw";

export const MAX_CACHE_PIXELS = 4_194_304;
export const MAX_CACHE_ENTRIES = 32;
interface Entry {
  buffer: RenderBuffer;
  text: TextLayout[];
}
export interface CacheReceipt {
  frameHit: boolean;
  nodeHits: string[];
  nodeMisses: string[];
  effectExecutions: number;
  retainedPixels: number;
  peakPixels: number;
  entries: number;
  evictions: number;
}
export function emptyCacheReceipt(): CacheReceipt {
  return {
    frameHit: false,
    nodeHits: [],
    nodeMisses: [],
    effectExecutions: 0,
    retainedPixels: 0,
    peakPixels: 0,
    entries: 0,
    evictions: 0,
  };
}

/** Runtime-owned LRU. New entries stay provisional until the frame is published. */
export class NodeCache {
  private entries = new Map<string, Entry>();
  private pending = new Map<string, Entry>();
  private capacity = 0;
  private bitmapIds = new WeakMap<ImageBitmap, number>();
  private nextBitmapId = 0;
  retainedPixels = 0;
  receipt = emptyCacheReceipt();

  private release(entry: Entry) {
    this.retainedPixels -= entry.buffer.pixels;
    entry.buffer.canvas.width = 0;
    entry.buffer.canvas.height = 0;
  }
  cancelPending() {
    for (const entry of this.pending.values()) this.release(entry);
    this.pending.clear();
  }
  clear() {
    this.cancelPending();
    for (const entry of this.entries.values()) this.release(entry);
    this.entries.clear();
  }
  begin(plannedPeak: number, enabled: boolean) {
    this.cancelPending();
    this.receipt = emptyCacheReceipt();
    this.capacity = enabled
      ? Math.min(MAX_CACHE_PIXELS, MAX_RENDER_PIXELS - plannedPeak)
      : 0;
    this.trim(0);
    this.receipt.peakPixels = this.retainedPixels;
  }
  private trim(additional: number) {
    while (
      this.entries.size &&
      (this.retainedPixels + additional > this.capacity ||
        this.entries.size + this.pending.size + (additional > 0 ? 1 : 0) >
          MAX_CACHE_ENTRIES)
    ) {
      const first = this.entries.entries().next().value;
      if (!first) break;
      this.entries.delete(first[0]);
      this.release(first[1]);
      this.receipt.evictions++;
    }
  }
  get(key: string): Entry | undefined {
    const entry = this.entries.get(key);
    if (!entry) return;
    if (entry.buffer.context.isContextLost()) {
      this.entries.delete(key);
      this.release(entry);
      return;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry;
  }
  stage(
    key: string,
    buffer: RenderBuffer,
    text: TextLayout[],
    buffers: RenderBuffers,
    dependencies: ReadonlySet<string> = new Set(),
    currentKeys: ReadonlySet<string> = new Set(),
  ) {
    if (buffer.pixels > this.capacity || this.pending.has(key)) return;
    // Do not trade reusable descendants for a larger ancestor. Preflight the
    // whole admission so an entry that cannot fit never evicts unrelated work.
    let pixels = this.retainedPixels + buffer.pixels;
    let count = this.entries.size + this.pending.size + 1;
    const victims: [string, Entry][] = [];
    // A replaced photo can be newer than unchanged sibling effects. Evict keys
    // absent from this input first, retaining LRU order within each category.
    const candidates = [...this.entries].sort(
      (a, b) => Number(currentKeys.has(a[0])) - Number(currentKeys.has(b[0])),
    );
    for (const candidate of candidates) {
      if (pixels <= this.capacity && count <= MAX_CACHE_ENTRIES) break;
      if (dependencies.has(candidate[0])) continue;
      victims.push(candidate);
      pixels -= candidate[1].buffer.pixels;
      count--;
    }
    if (pixels > this.capacity || count > MAX_CACHE_ENTRIES) return;
    const copiedText = structuredClone(text);
    if (!buffers.detach(buffer)) return;
    for (const [victimKey, victim] of victims) {
      this.entries.delete(victimKey);
      this.release(victim);
      this.receipt.evictions++;
    }
    this.pending.set(key, { buffer, text: copiedText });
    this.retainedPixels += buffer.pixels;
    this.receipt.peakPixels = Math.max(
      this.receipt.peakPixels,
      this.retainedPixels,
    );
  }
  commit(): CacheReceipt {
    for (const [key, entry] of this.pending) this.entries.set(key, entry);
    this.pending.clear();
    return {
      ...this.receipt,
      retainedPixels: this.retainedPixels,
      entries: this.entries.size,
    };
  }
  key(
    node: SceneElement,
    input: RenderInput,
    data: ResolvedSceneData,
    assets: PreparedAssets,
    plan: CompositePlan,
  ): string {
    const bitmap = (
      value: { bitmap: ImageBitmap; receipt: unknown } | undefined,
    ) => {
      if (!value) return null;
      let id = this.bitmapIds.get(value.bitmap);
      if (id === undefined) {
        id = ++this.nextBitmapId;
        this.bitmapIds.set(value.bitmap, id);
      }
      return [id, value.receipt];
    };
    const subtree = (element: SceneElement, root: boolean): unknown => {
      // Only the owning boundary is omitted; child blending/clipping is baked in.
      const drawing = root
        ? { ...element, opacity: 1, blendMode: "normal", clip: null }
        : element;
      return [
        drawing,
        element.type === "group"
          ? element.children.map((child) => subtree(child, false))
          : null,
        element.type === "text"
          ? [
              data.text.get(element.id),
              input.document.fonts.find(
                (font) => assetKey(font) === assetKey(element.font),
              ),
              assets.fonts.get(assetKey(element.font)),
              ...(element.textFormatting?.runs ?? []).flatMap((run) =>
                run.style.font
                  ? [
                      [
                        input.document.fonts.find(
                          (font) =>
                            assetKey(font) ===
                            assetKey(
                              run.style.font as NonNullable<
                                typeof run.style.font
                              >,
                            ),
                        ),
                        assets.fonts.get(assetKey(run.style.font)),
                      ],
                    ]
                  : [],
              ),
            ]
          : null,
        bitmap(assets.images.get(element.id)),
        bitmap(assets.masks.get(element.id)),
      ];
    };
    const prepared = plan.nodes.get(node.id);
    return JSON.stringify([
      input.runtimeVersion,
      input.output,
      plan.frame,
      plan.view,
      prepared?.world,
      prepared?.buffer,
      subtree(node, true),
    ]);
  }
}
