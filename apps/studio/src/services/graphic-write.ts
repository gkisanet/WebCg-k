import {
  type GraphicApi,
  messageFor,
  publishMessageFor,
  RequestError,
} from "./api";

export type GraphicWriteAction =
  | "global.share.update"
  | "global.share.import"
  | "global.share.approve"
  | "draft.create"
  | "draft.save"
  | "draft.archive"
  | "publication.create"
  | "publication.copy"
  | "program.design.save"
  | "program.create"
  | "program.save"
  | "program.design.create"
  | "program.design.publish"
  | "program.design.default"
  | "catalog.share"
  | "catalog.create"
  | "catalog.save"
  | "catalog.html.publish"
  | "communication.write"
  | "communication.notice.write"
  | "design.task.write"
  | "bundle.publish"
  | "bundle.draft.open"
  | "bundle.draft.save"
  | "bundle.release.publish";
export type GraphicWriteCommand = {
  action: GraphicWriteAction;
  path: string;
  method: "POST" | "PUT";
  body: unknown;
  key: string;
  uncertain: boolean;
};
export type GraphicWriteState = {
  pending: Readonly<GraphicWriteCommand> | null;
  busy: boolean;
  error: string;
  conflict: boolean;
  recovery?: "check" | "retry";
};

/** One actor/workspace-owned command at a time. A lost response retains the
 * submitted snapshot, its reviewed disclosure, and its key until a receipt or
 * identical replay establishes the result. Subsequent edits cannot replace it. */
export class GraphicWrite<Result> {
  private state: GraphicWriteState = {
    pending: null,
    busy: false,
    error: "",
    conflict: false,
  };
  private listeners = new Set<() => void>();
  constructor(
    private readonly api: Pick<GraphicApi, "allowed" | "json" | "request">,
    private readonly validate: (
      result: Result,
      command: Readonly<GraphicWriteCommand>,
    ) => Result,
    restored?: Readonly<GraphicWriteCommand>,
  ) {
    if (restored)
      this.state = {
        pending: { ...structuredClone(restored), uncertain: true },
        busy: false,
        conflict: false,
        recovery: "check",
        error:
          "이전 요청의 결과를 확인해야 합니다. 같은 요청의 결과를 먼저 확인하세요.",
      };
  }
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(state: GraphicWriteState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  private allowed(action: GraphicWriteAction) {
    if (action.startsWith("global.share."))
      return (
        this.api.allowed("draft.read") &&
        this.api.allowed(
          action === "global.share.import" ? "graphic.fork" : "graphic.share",
        )
      );
    if (
      action === "communication.write" ||
      action === "communication.notice.write" ||
      action === "design.task.write"
    )
      return this.api.allowed("draft.read");
    return (
      this.api.allowed("draft.read") &&
      this.api.allowed(
        action === "publication.create" ||
          action === "catalog.html.publish" ||
          action === "program.design.publish" ||
          action === "bundle.publish" ||
          action === "bundle.release.publish"
          ? "graphic.publish"
          : "draft.edit",
      )
    );
  }
  execute(
    action: GraphicWriteAction,
    path: string,
    method: GraphicWriteCommand["method"],
    body: unknown,
  ): Promise<Result | null> {
    if (this.state.pending || this.state.busy || !this.allowed(action))
      return Promise.resolve(null);
    this.set({
      pending: {
        action,
        path,
        method,
        body: structuredClone(body),
        key: crypto.randomUUID(),
        uncertain: false,
      },
      busy: false,
      error: "",
      conflict: false,
    });
    return this.run(false);
  }
  retry = () => this.run(false);
  recover = () => this.run(true);
  clearError = () => {
    if (!this.state.pending)
      this.set({ pending: null, busy: false, error: "", conflict: false });
  };
  private async run(lookup: boolean): Promise<Result | null> {
    const command = this.state.pending;
    if (!command || this.state.busy || !this.allowed(command.action))
      return null;
    this.set({ pending: command, busy: true, error: "", conflict: false });
    try {
      let result: Result;
      if (lookup) {
        const receipt = await this.api.request<
          { status: "committed"; result: Result } | { status: "unknown" }
        >(
          `${command.action.startsWith("global.share.") ? "/global-shares" : ""}/operations/${command.action}/${command.key}`,
        );
        if (receipt.status === "unknown") {
          this.set({
            pending: command,
            busy: false,
            conflict: false,
            error:
              "결과가 아직 확인되지 않았습니다. 같은 요청으로 다시 시도하세요.",
            recovery: "retry",
          });
          return null;
        }
        if (receipt.status !== "committed")
          throw new Error("invalid_operation_response");
        result = receipt.result;
      } else {
        result = await this.api.json<Result>(
          command.path,
          command.method,
          command.body,
          command.key,
        );
      }
      result = this.validate(result, command);
      if (!this.allowed(command.action))
        throw new Error("authoring_access_changed");
      this.set({ pending: null, busy: false, error: "", conflict: false });
      return result;
    } catch (reason) {
      const certain =
        !lookup &&
        reason instanceof RequestError &&
        [400, 403, 404, 409, 413, 415, 422].includes(reason.status) &&
        !(command.uncertain && [403, 404].includes(reason.status));
      const pending = certain ? null : { ...command, uncertain: true };
      this.set({
        pending,
        busy: false,
        conflict:
          certain && reason instanceof RequestError && reason.status === 409,
        error: certain
          ? (command.action === "publication.create" ||
              command.action === "catalog.html.publish"
              ? publishMessageFor
              : messageFor)(reason)
          : "처리 결과를 확인하지 못했습니다. 입력을 유지하고 결과를 확인하거나 같은 요청으로 다시 시도하세요.",
        ...(pending ? { recovery: "check" as const } : {}),
      });
      return null;
    }
  }
}
