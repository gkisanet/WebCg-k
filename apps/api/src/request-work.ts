import { AsyncLocalStorage } from "node:async_hooks";

export type WorkPhase =
  | "authentication"
  | "transactionPool"
  | "transactionQuery";
export type RequestWork = Record<
  WorkPhase,
  { count: number; durationMs: number }
>;
export const requestWork = new AsyncLocalStorage<RequestWork>();
export function emptyRequestWork(): RequestWork {
  return {
    authentication: { count: 0, durationMs: 0 },
    transactionPool: { count: 0, durationMs: 0 },
    transactionQuery: { count: 0, durationMs: 0 },
  };
}

/** Fixed categories only: never retains SQL, parameters, credentials or errors.
 * Durations are summed work, not disjoint wall-clock intervals. */
export async function measureRequestWork<T>(
  phase: WorkPhase,
  work: () => Promise<T>,
): Promise<T> {
  const observation = requestWork.getStore();
  if (!observation) return work();
  const start = performance.now();
  try {
    return await work();
  } finally {
    observation[phase].count++;
    observation[phase].durationMs += performance.now() - start;
  }
}
