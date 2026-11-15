import { type GraphicApi, messageFor, RequestError } from "../../services/api";

export type GraphicResourceInfo = {
  revision: number;
  description: string;
  updatedAt: string | null;
};
type DescriptionCommand = {
  key: string;
  body: { expectedRevision: number; changes: { description: string } };
  uncertain: boolean;
};
export type GraphicResourceInfoState = {
  info: GraphicResourceInfo | null;
  description: string;
  loading: boolean;
  busy: boolean;
  pending: Readonly<DescriptionCommand> | null;
  error: string;
  conflict: boolean;
  stopped: boolean;
};

export function readGraphicResourceInfo(value: unknown): GraphicResourceInfo {
  const info = value as Partial<GraphicResourceInfo> | null;
  if (
    !info ||
    !Number.isSafeInteger(info.revision) ||
    (info.revision as number) < 0 ||
    typeof info.description !== "string" ||
    info.description.length > 1200 ||
    !(info.updatedAt === null || typeof info.updatedAt === "string")
  )
    throw new Error("invalid_resource_info");
  return {
    revision: info.revision as number,
    description: info.description,
    updatedAt: info.updatedAt,
  };
}

/** Retains the user's latest input independently of the immutable in-flight
 * command. A missing response is resolved before a newer CAS save is sent. */
export class GraphicResourceInfoAutosave {
  private state: GraphicResourceInfoState = {
    info: null,
    description: "",
    loading: false,
    busy: false,
    pending: null,
    error: "",
    conflict: false,
    stopped: false,
  };
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<void> | undefined;
  private reading: Promise<void> | undefined;
  private automaticRetries = 0;
  readonly path: string;
  constructor(
    private readonly api: Pick<GraphicApi, "allowed" | "json" | "request">,
    draftId: string,
    private readonly delay = 400,
  ) {
    this.path = `/drafts/${encodeURIComponent(draftId)}/resource-info`;
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(patch: Partial<GraphicResourceInfoState>) {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private allowed() {
    return this.api.allowed("draft.read") && this.api.allowed("draft.edit");
  }
  private dirty() {
    return this.state.info?.description !== this.state.description;
  }
  load = (): Promise<void> => {
    if (this.reading) return this.reading;
    if (!this.api.allowed("draft.read")) return Promise.resolve();
    // Returning to a panel must not overwrite an unsaved buffer or its CAS base.
    if (this.state.info && (this.dirty() || this.state.pending)) {
      if (!this.state.stopped && !this.state.conflict) void this.flush();
      return Promise.resolve();
    }
    this.set({ loading: true, error: "" });
    const task = (async () => {
      try {
        const info = readGraphicResourceInfo(await this.api.request(this.path));
        if (!this.api.allowed("draft.read")) return;
        this.set({ info, description: info.description, stopped: false });
      } catch (reason) {
        this.set({
          error: messageFor(reason),
          stopped:
            reason instanceof RequestError &&
            [403, 404].includes(reason.status),
        });
      } finally {
        this.set({ loading: false });
        this.reading = undefined;
      }
    })();
    this.reading = task;
    return task;
  };
  change = (description: string) => {
    if (
      !this.allowed() ||
      !this.state.info ||
      this.state.loading ||
      description.length > 1200
    )
      return;
    this.set({ description });
    this.automaticRetries = 0;
    if (!this.state.conflict && !this.state.stopped) this.schedule(this.delay);
  };
  private schedule(delay: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.flush();
    }, delay);
  }
  /** Called on blur/focus as well as the debounce timer, without introducing a
   * second save control into the reviewed detail panel. */
  flush = (): Promise<void> => {
    clearTimeout(this.timer);
    this.timer = undefined;
    if (this.running) return this.running;
    if (
      !this.allowed() ||
      !this.state.info ||
      this.state.loading ||
      this.state.conflict ||
      this.state.stopped ||
      (!this.state.pending && !this.dirty())
    )
      return Promise.resolve();
    const task = this.run();
    this.running = task;
    void task.finally(() => {
      this.running = undefined;
    });
    return task;
  };
  private async run() {
    let recoveredOnce = false;
    this.set({ busy: true, error: "" });
    try {
      while (this.allowed() && !this.state.conflict && !this.state.stopped) {
        const info = this.state.info;
        if (!info || (!this.state.pending && !this.dirty())) break;
        const command = this.state.pending ?? {
          key: crypto.randomUUID(),
          body: {
            expectedRevision: info.revision,
            changes: { description: this.state.description },
          },
          uncertain: false,
        };
        this.set({ pending: command });
        try {
          let result: GraphicResourceInfo;
          if (command.uncertain) {
            const receipt = await this.api.request<
              | { status: "unknown" }
              | {
                  status: "committed";
                  action: string;
                  key: string;
                  result: unknown;
                }
            >(`/operations/graphic.resource.metadata/${command.key}`);
            if (receipt.status === "committed") {
              if (
                receipt.action !== "graphic.resource.metadata" ||
                receipt.key !== command.key
              )
                throw new Error("wrong_resource_receipt");
              result = readGraphicResourceInfo(receipt.result);
            } else if (receipt.status === "unknown") {
              if (!this.allowed()) break;
              result = readGraphicResourceInfo(
                await this.api.json(
                  this.path,
                  "PUT",
                  command.body,
                  command.key,
                ),
              );
            } else throw new Error("invalid_resource_receipt");
          } else
            result = readGraphicResourceInfo(
              await this.api.json(this.path, "PUT", command.body, command.key),
            );
          if (!this.allowed()) {
            this.set({ pending: { ...command, uncertain: true } });
            break;
          }
          if (
            result.description !== command.body.changes.description ||
            ![
              command.body.expectedRevision,
              command.body.expectedRevision + 1,
            ].includes(result.revision)
          )
            throw new Error("wrong_resource_save_response");
          this.set({ info: result, pending: null, error: "" });
          this.automaticRetries = 0;
          recoveredOnce = false;
          // Newer input is saved only after the previous result establishes its
          // exact revision. It never changes the body of a replay.
        } catch (reason) {
          if (
            reason instanceof RequestError &&
            [403, 404].includes(reason.status)
          ) {
            this.set({
              pending: command.uncertain ? command : null,
              stopped: true,
              error: messageFor(reason),
            });
            break;
          }
          if (
            reason instanceof RequestError &&
            [400, 409, 413, 415, 422].includes(reason.status)
          ) {
            this.set({
              pending: null,
              conflict: reason.status === 409,
              stopped: reason.status !== 409,
              error:
                reason.status === 409
                  ? "다른 곳에서 설명이 수정되었습니다. 내 입력을 보존했고 자동 저장을 멈췄습니다."
                  : messageFor(reason),
            });
            break;
          }
          this.set({
            pending: { ...command, uncertain: true },
            error: "설명 저장 결과를 확인하고 있습니다. 입력을 보존합니다.",
          });
          if (!this.allowed()) break;
          if (!recoveredOnce) {
            recoveredOnce = true;
            continue;
          }
          this.set({
            error:
              "설명 저장 결과를 확인하지 못했습니다. 입력과 요청을 보존했습니다.",
          });
          if (this.automaticRetries++ < 2)
            this.schedule(1200 * this.automaticRetries);
          break;
        }
      }
    } finally {
      this.set({ busy: false });
    }
  }
}

// An API instance belongs to one verified actor/workspace. Switching a row can
// leave its autosave active; switching identity can never reuse that buffer.
const buffers = new WeakMap<
  GraphicApi,
  Map<string, GraphicResourceInfoAutosave>
>();
export function graphicResourceInfoAutosave(api: GraphicApi, draftId: string) {
  let drafts = buffers.get(api);
  if (!drafts) {
    drafts = new Map();
    buffers.set(api, drafts);
  }
  let buffer = drafts.get(draftId);
  if (!buffer) {
    buffer = new GraphicResourceInfoAutosave(api, draftId);
    drafts.set(draftId, buffer);
  }
  return buffer;
}
