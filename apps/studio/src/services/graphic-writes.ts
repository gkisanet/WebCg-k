import type { GraphicApi } from "./api";
import { GraphicWrite, type GraphicWriteCommand } from "./graphic-write";
import type { StudioSession } from "./session";

const sessions = new WeakMap<StudioSession, Map<string, unknown>>();

/** Commands survive route changes and same-account reauthentication. Buffers
 * are isolated by session, actor, workspace and operation surface. */
export function graphicWriteFor<Result>(
  api: GraphicApi,
  surface: string,
  validate: (value: Result, command: Readonly<GraphicWriteCommand>) => Result,
  restored?: Readonly<GraphicWriteCommand>,
): GraphicWrite<Result> {
  let writers = sessions.get(api.session);
  if (!writers) {
    writers = new Map();
    sessions.set(api.session, writers);
  }
  const identity = JSON.stringify([api.owner, api.workspace, surface]);
  let writer = writers.get(identity) as GraphicWrite<Result> | undefined;
  if (!writer) {
    writer = new GraphicWrite(api, validate, restored);
    writers.set(identity, writer);
  }
  return writer;
}
