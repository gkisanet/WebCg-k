import {
  type CuesheetRecord,
  cuesheetMessageFor,
  type GraphicApi,
  RequestError,
} from "./api";

export type CuesheetCommand = {
  path: string;
  method: "POST" | "PUT" | "PATCH";
  action:
    | "cuesheet.create"
    | "cuesheet.save"
    | "cuesheet.items.save"
    | "cuesheet.duplicate"
    | "cuesheet.handoff"
    | "cuesheet.workflow"
    | "cuesheet.design.apply"
    | "cuesheet.basic-info";
  key: string;
  body: unknown;
  uncertain?: boolean;
};
type State = {
  pending: CuesheetCommand | null;
  busy: boolean;
  error: string;
  conflict?: boolean;
  errorStatus?: number;
  recovery?: "check" | "retry";
};

/** Keep the exact body/key until the outcome and its local acknowledgment are
 * known. An acknowledgment failure recovers the receipt instead of resending. */
export class CuesheetWrite<Result = CuesheetRecord> {
  private state: State = { pending: null, busy: false, error: "" };
  private listeners = new Set<() => void>();
  constructor(
    private api: Pick<GraphicApi, "json" | "request" | "allowed">,
    private message: (error: unknown) => string = cuesheetMessageFor,
    private validate: (result: Result) => Result = (result) => result,
    private beforeSend: (
      command: CuesheetCommand,
    ) => Promise<void> = async () => {},
    private beforeAcknowledge: (
      result: Result,
      command: CuesheetCommand,
    ) => Promise<void> = async () => {},
  ) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private set(state: State) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
  execute(
    path: string,
    method: "POST" | "PUT" | "PATCH",
    body: unknown,
    action?: CuesheetCommand["action"],
  ) {
    if (
      this.state.busy ||
      this.state.pending ||
      !this.api.allowed("cuesheet.edit")
    )
      return Promise.resolve(null);
    this.set({
      pending: {
        path,
        method,
        body: structuredClone(body),
        key: crypto.randomUUID(),
        action:
          action ?? (method === "POST" ? "cuesheet.create" : "cuesheet.save"),
      },
      busy: false,
      error: "",
    });
    return this.run(false);
  }
  clearError = () => {
    if (!this.state.pending)
      this.set({ pending: null, busy: false, error: "" });
  };
  /** Restoring a local command never sends it. The user first confirms its receipt. */
  restore = (command: CuesheetCommand, cuePath: string) => {
    if (
      this.state.pending ||
      this.state.busy ||
      !this.api.allowed("cuesheet.edit")
    )
      return false;
    if (
      !command ||
      !(cuePath === "/cuesheets"
        ? command.path === cuePath &&
          command.method === "POST" &&
          command.action === "cuesheet.create"
        : command.method === "PUT" &&
          ((command.path === cuePath && command.action === "cuesheet.save") ||
            (command.path === `${cuePath}/items` &&
              command.action === "cuesheet.items.save"))) ||
      typeof command.key !== "string" ||
      !command.key ||
      command.key.length > 160 ||
      typeof command.body !== "object" ||
      !command.body ||
      Array.isArray(command.body)
    )
      return false;
    this.set({
      pending: structuredClone(command),
      busy: false,
      recovery: "check",
      error: "이전 저장 요청을 복원했습니다. 저장 결과를 먼저 확인하세요.",
    });
    return true;
  };
  retry = () => this.run(false);
  recover = () => this.run(true);
  private async run(lookup: boolean): Promise<Result | null> {
    const command = this.state.pending;
    if (!command || this.state.busy || !this.api.allowed("cuesheet.edit"))
      return null;
    this.set({ pending: command, busy: true, error: "" });
    let receivedResult = false;
    try {
      let result: Result;
      // Workflow routes recover through their existing idempotent PUT receipt.
      const replayOnly =
        command.action === "cuesheet.handoff" ||
        command.action === "cuesheet.workflow";
      if (lookup && !replayOnly) {
        const operation = await this.api.request<
          { status: "committed"; result: Result } | { status: "unknown" }
        >(`/operations/${command.action}/${command.key}`);
        if (operation.status === "unknown") {
          this.set({
            pending: command,
            busy: false,
            recovery: "retry",
            error:
              "저장 결과가 아직 확인되지 않았습니다. 같은 요청으로 다시 시도하세요.",
          });
          return null;
        }
        result = operation.result;
      } else {
        await this.beforeSend(structuredClone(command));
        result = await this.api.json<Result>(
          command.path,
          command.method,
          command.body,
          command.key,
        );
      }
      receivedResult = true;
      const verified = this.validate(result);
      await this.beforeAcknowledge(verified, structuredClone(command));
      this.set({ pending: null, busy: false, error: "" });
      return verified;
    } catch (reason) {
      // A failed lookup says nothing about whether the write committed.
      const certain =
        !lookup &&
        !receivedResult &&
        reason instanceof RequestError &&
        [400, 403, 404, 409, 413, 422].includes(reason.status) &&
        !(command.uncertain && [403, 404].includes(reason.status));
      if (!certain) command.uncertain = true;
      this.set({
        pending: certain ? null : command,
        errorStatus: reason instanceof RequestError ? reason.status : undefined,
        conflict:
          certain && reason instanceof RequestError && reason.status === 409,
        busy: false,
        recovery: certain ? undefined : "check",
        error: certain
          ? this.message(reason)
          : "저장 결과를 확인하지 못했습니다. 입력은 유지됩니다. 결과를 확인하거나 같은 요청으로 다시 시도하세요.",
      });
      return null;
    }
  }
}
