import {
  type CuesheetItem,
  canonicalJson,
  type GraphicBundle,
  type GraphicBundleDraft,
  isCuesheetSection,
  parseGraphicBundle,
  parseGraphicBundleDraft,
} from "@webcg/contracts";
import type { GraphicApi } from "../../services/api";
import {
  GraphicWrite,
  type GraphicWriteAction,
  type GraphicWriteCommand,
  type GraphicWriteState,
} from "../../services/graphic-write";
import type { StudioSession } from "../../services/session";
import type { BundleReview } from "./bundle-review";

export type BundleResult = {
  bundle?: GraphicBundle;
  draft?: GraphicBundleDraft;
};
type BundleCreation = Pick<
  GraphicBundle,
  "programId" | "designRef" | "slotKeys"
>;
type Plan = {
  source: GraphicBundle | null;
  id: string;
  title: string;
  items: CuesheetItem[];
  draft: GraphicBundleDraft | null;
  creation?: BundleCreation;
  slotKeys?: GraphicBundle["slotKeys"];
  step: "create" | "open" | "save" | "publish";
};
export type BundleWriteState = GraphicWriteState & {
  plan: Readonly<Plan> | null;
  draft: GraphicBundleDraft | null;
  running: boolean;
  completed: GraphicBundle | null;
  conflictPlan: Readonly<Plan> | null;
};

/** Each receipt must describe the actual frozen request, not merely a plausible ID. */
function validateResult(
  api: GraphicApi,
  raw: BundleResult,
  command: Readonly<GraphicWriteCommand>,
  plan: Plan,
): BundleResult {
  const body = command.body as {
    id?: string;
    title?: string;
    items?: CuesheetItem[];
    programId?: string | null;
    designRef?: GraphicBundle["designRef"];
    slotKeys?: GraphicBundle["slotKeys"];
    sourceRevision?: number;
    expectedRevision?: number | null;
    expectedDraftRevision?: number;
  };
  const same = (a: unknown, b: unknown) =>
    canonicalJson(a) === canonicalJson(b);
  const matchesSource = (value: GraphicBundle | GraphicBundleDraft) =>
    value.workspaceId === api.workspace &&
    value.id === plan.id &&
    value.programId === (plan.source?.programId ?? null) &&
    same(value.designRef, plan.source?.designRef ?? null);
  if (command.action === "bundle.publish") {
    const bundle = parseGraphicBundle(raw.bundle);
    if (
      bundle.workspaceId !== api.workspace ||
      bundle.id !== body.id ||
      bundle.programId !== body.programId ||
      !same(bundle.designRef, body.designRef) ||
      bundle.revision !== 1 ||
      bundle.title !== body.title ||
      !same(bundle.items, body.items) ||
      !same(bundle.slotKeys, body.slotKeys)
    )
      throw Error("invalid_response");
    return { bundle };
  }
  const draft = parseGraphicBundleDraft(raw.draft);
  if (!matchesSource(draft)) throw Error("invalid_response");
  if (command.action === "bundle.draft.open") {
    if (
      draft.revision !== (body.expectedRevision ?? 0) + 1 ||
      draft.sourceRevision !== body.sourceRevision ||
      !plan.source ||
      draft.title !== plan.source.title ||
      !same(draft.items, plan.source.items) ||
      !same(draft.slotKeys, plan.source.slotKeys)
    )
      throw Error("invalid_response");
    return { draft };
  }
  if (command.action === "bundle.draft.save") {
    if (
      draft.revision !== (body.expectedRevision ?? 0) + 1 ||
      draft.sourceRevision !== plan.draft?.sourceRevision ||
      draft.title !== body.title ||
      !same(draft.items, body.items) ||
      !same(draft.slotKeys, body.slotKeys)
    )
      throw Error("invalid_response");
    return { draft };
  }
  if (command.action !== "bundle.release.publish" || !plan.draft)
    throw Error("invalid_response");
  const bundle = parseGraphicBundle(raw.bundle);
  if (
    !matchesSource(bundle) ||
    bundle.revision <= (plan.source?.revision ?? 0) ||
    draft.revision !== (body.expectedDraftRevision ?? 0) + 1 ||
    draft.sourceRevision !== bundle.revision ||
    bundle.title !== plan.draft.title ||
    draft.title !== bundle.title ||
    !same(bundle.items, plan.draft.items) ||
    !same(draft.items, bundle.items) ||
    !same(bundle.slotKeys, plan.draft.slotKeys) ||
    !same(draft.slotKeys, bundle.slotKeys)
  )
    throw Error("invalid_response");
  return { bundle, draft };
}

/** One explicit save spans several server operations. A lost response freezes the
 * entire reviewed recipe until the exact operation is recovered or replayed. */
export class BundleWrite {
  private plan: Plan | null = null;
  private draft: GraphicBundleDraft | null = null;
  private running = false;
  private completed: GraphicBundle | null = null;
  private conflictPlan: Plan | null = null;
  private listeners = new Set<() => void>();
  private writer: GraphicWrite<BundleResult>;
  private state: BundleWriteState;
  constructor(api: GraphicApi) {
    this.writer = new GraphicWrite(api, (result, command) => {
      if (!this.plan) throw Error("bundle_plan_missing");
      return validateResult(api, result, command, this.plan);
    });
    this.state = this.snapshotValue();
    this.writer.subscribe(() => this.publish());
  }
  private snapshotValue(): BundleWriteState {
    return {
      ...this.writer.snapshot(),
      plan: this.plan,
      draft: this.draft,
      running: this.running,
      completed: this.completed,
      conflictPlan: this.conflictPlan,
    };
  }
  private publish() {
    this.state = this.snapshotValue();
    for (const listener of this.listeners) listener();
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  submit(input: {
    source: GraphicBundle | null;
    id: string;
    title: string;
    items: CuesheetItem[];
    draft: GraphicBundleDraft | null;
    creation?: BundleCreation;
    slotKeys?: GraphicBundle["slotKeys"];
  }) {
    if (
      this.plan ||
      this.running ||
      this.completed ||
      this.conflictPlan ||
      this.writer.snapshot().pending
    )
      return Promise.resolve(null);
    this.writer.clearError();
    this.plan = structuredClone({
      ...input,
      step: !input.source ? "create" : input.draft ? "save" : "open",
    });
    this.draft = input.draft ? structuredClone(input.draft) : null;
    return this.run();
  }
  recover = () => this.run("recover");
  retry = () => this.run("retry");
  clearError = () => this.writer.clearError();
  acknowledge = () => {
    this.completed = null;
    this.publish();
  };
  acceptReview = () => {
    if (this.running || this.writer.snapshot().pending) return;
    this.conflictPlan = null;
    this.writer.clearError();
    this.publish();
  };
  private command(
    plan: Plan,
  ): [GraphicWriteAction, string, "POST" | "PUT", unknown] {
    const path = `/bundles/${encodeURIComponent(plan.id)}`;
    if (plan.step === "create")
      return [
        "bundle.publish",
        "/bundles",
        "POST",
        {
          id: plan.id,
          title: plan.title,
          programId: plan.creation?.programId ?? null,
          items: plan.items,
          designRef: plan.creation?.designRef ?? null,
          slotKeys: plan.creation?.slotKeys ?? {},
        },
      ];
    if (plan.step === "open")
      return [
        "bundle.draft.open",
        `${path}/draft`,
        "POST",
        {
          sourceRevision: plan.source?.revision,
          expectedRevision: null,
        },
      ];
    if (!plan.draft) throw Error("bundle_draft_missing");
    if (plan.step === "publish")
      return [
        "bundle.release.publish",
        `${path}/releases`,
        "POST",
        {
          expectedDraftRevision: plan.draft.revision,
        },
      ];
    const ids = new Set(
      plan.items.filter((i) => !isCuesheetSection(i)).map((i) => i.id),
    );
    return [
      "bundle.draft.save",
      `${path}/draft`,
      "PUT",
      {
        expectedRevision: plan.draft.revision,
        title: plan.title,
        items: plan.items,
        slotKeys: Object.fromEntries(
          Object.entries(plan.slotKeys ?? plan.draft.slotKeys).filter(([id]) =>
            ids.has(id),
          ),
        ),
      },
    ];
  }
  private async run(
    recovery?: "recover" | "retry",
  ): Promise<GraphicBundle | null> {
    if (!this.plan || this.running) return null;
    this.running = true;
    this.publish();
    try {
      while (this.plan) {
        const result: BundleResult | null = recovery
          ? await this.writer[recovery]()
          : await this.writer.execute(...this.command(this.plan));
        recovery = undefined;
        if (!result) {
          if (!this.writer.snapshot().pending) {
            if (this.writer.snapshot().conflict && this.plan.source)
              this.conflictPlan = structuredClone(this.plan);
            this.plan = null;
          }
          return null;
        }
        if (result.draft) this.draft = result.draft;
        if (result.bundle) {
          this.completed = result.bundle;
          this.plan = null;
          return result.bundle;
        }
        if (!result.draft) throw Error("bundle_draft_missing");
        this.plan = {
          ...this.plan,
          draft: result.draft,
          step: this.plan.step === "open" ? "save" : "publish",
        };
        this.publish();
      }
      return null;
    } catch (error) {
      if (!this.writer.snapshot().pending) this.plan = null;
      throw error;
    } finally {
      this.running = false;
      this.publish();
    }
  }
}
const sessions = new WeakMap<StudioSession, Map<string, BundleWrite>>();
/** Route changes retain pending recipes; another account or workspace never adopts them. */
export function bundleWriteFor(api: GraphicApi, surface: string) {
  let writers = sessions.get(api.session);
  if (!writers) {
    writers = new Map();
    sessions.set(api.session, writers);
  }
  const identity = JSON.stringify([api.owner, api.workspace, surface]);
  let writer = writers.get(identity);
  if (!writer) {
    writer = new BundleWrite(api);
    writers.set(identity, writer);
  }
  return writer;
}

export type BundleEditorBuffer = {
  id: string;
  open: boolean;
  title: string;
  items: CuesheetItem[];
  source: string;
  draft: GraphicBundleDraft | null;
  ready: boolean;
  include?: boolean;
  baselineBundle?: GraphicBundle | null;
  slotKeys?: GraphicBundle["slotKeys"];
  review?: BundleReview | null;
  conflicted?: boolean;
  selectedItem?: string | null;
  adjustments?: Record<string, { nodeId: string; open: boolean }>;
};
const editorBuffers = new WeakMap<
  StudioSession,
  Map<string, { current: BundleEditorBuffer | null }>
>();
/** The docked detail and narrow sheet can remount the same editor. Preserve its
 * original mockup buffer within the same session/actor/workspace/surface only. */
export function bundleEditorBufferFor(api: GraphicApi, surface: string) {
  let buffers = editorBuffers.get(api.session);
  if (!buffers) {
    buffers = new Map();
    editorBuffers.set(api.session, buffers);
  }
  const key = JSON.stringify([api.owner, api.workspace, surface]);
  let buffer = buffers.get(key);
  if (!buffer) {
    buffer = { current: null };
    buffers.set(key, buffer);
  }
  return buffer;
}
