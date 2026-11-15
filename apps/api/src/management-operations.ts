import { createHash } from "node:crypto";
import { type Capability, canonicalJson } from "@webcg/contracts";
import type { Pool, PoolClient } from "pg";
import {
  type AutomationPlayoutContext,
  assertAutomationPlayout,
  recordAutomationPlayout,
} from "./automation-playout";
import { transaction } from "./db";
import { ApiError } from "./errors";
import { authorize, type WorkspaceScope } from "./workspaces";

export function checkManagementRevision(current: number, expected: number) {
  if (current !== expected || current === Number.MAX_SAFE_INTEGER)
    throw new ApiError(409, "revision_conflict", current);
}
export type ManagementResultContext = {
  scope: WorkspaceScope;
  action: string;
  targetId: string;
  revision: number;
};
export type ManagementResultCheck = (
  value: unknown,
  context: ManagementResultContext,
) => void;
export class ManagementOperations {
  constructor(
    private readonly pool: Pool,
    private readonly capabilities: Capability[],
    private readonly beforeWrite?: (client: PoolClient) => Promise<void>,
    private readonly checkResult?: ManagementResultCheck,
  ) {}
  private validate(value: unknown, context: ManagementResultContext) {
    if (!this.checkResult) return;
    if (
      typeof context.targetId !== "string" ||
      !context.targetId ||
      !Number.isSafeInteger(context.revision) ||
      context.revision < 1
    )
      throw Error("management_receipt_audit");
    this.checkResult(value, context);
  }
  operation(scope: WorkspaceScope, action: string, key: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, this.capabilities);
      const previous = await client.query<{
        result: unknown;
        target_id: string;
        after_revision: number;
      }>(
        "SELECT o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key) WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4",
        [scope.workspaceId, scope.actorId, action, key],
      );
      if (previous.rows[0])
        this.validate(previous.rows[0].result, {
          scope,
          action,
          targetId: previous.rows[0].target_id,
          revision: previous.rows[0].after_revision,
        });
      return previous.rows[0]
        ? {
            status: "committed" as const,
            action,
            key,
            result: previous.rows[0].result,
          }
        : { status: "unknown" as const };
    });
  }
  write<T>(
    command: {
      scope: WorkspaceScope;
      action: string;
      key: string;
      targetId: string;
      automation?: AutomationPlayoutContext;
    },
    payload: unknown,
    change: (client: PoolClient) => Promise<{
      result: T;
      beforeRevision: number | null;
      afterRevision: number;
      changedSections: string[];
    }>,
  ) {
    const { scope, action, key, targetId } = command;
    const identity = [scope.workspaceId, scope.actorId, action, key];
    const hash = createHash("sha256")
      .update(canonicalJson({ targetId, payload }))
      .digest("hex");
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, this.capabilities);
      await this.beforeWrite?.(client);
      if (command.automation)
        await assertAutomationPlayout(client, scope, command.automation);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1, 0))",
        [canonicalJson(identity)],
      );
      const prior = await client.query<{
        request_hash: string;
        result: T;
        target_id: string;
        after_revision: number;
      }>(
        "SELECT o.request_hash,o.result,a.target_id,a.after_revision::float8 AS after_revision FROM v2_authoring.operations o LEFT JOIN v2_authoring.audit a USING(workspace_id,actor_id,action,key) WHERE o.workspace_id=$1 AND o.actor_id=$2 AND o.action=$3 AND o.key=$4",
        identity,
      );
      if (prior.rows[0]) {
        if (prior.rows[0].request_hash !== hash)
          throw new ApiError(409, "idempotency_conflict");
        if (this.checkResult && prior.rows[0].target_id !== targetId)
          throw Error("management_receipt_target");
        this.validate(prior.rows[0].result, {
          scope,
          action,
          targetId: prior.rows[0].target_id,
          revision: prior.rows[0].after_revision,
        });
        return prior.rows[0].result;
      }
      const changed = await change(client);
      this.validate(changed.result, {
        scope,
        action,
        targetId,
        revision: changed.afterRevision,
      });
      await client.query(
        "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,$2,$3,$4,$5,$6::jsonb)",
        [...identity, hash, JSON.stringify(changed.result)],
      );
      if (command.automation)
        await recordAutomationPlayout(
          client,
          scope,
          command.automation,
          action,
          key,
          hash,
          changed.result,
        );
      await client.query(
        "INSERT INTO v2_authoring.audit(workspace_id,actor_id,action,key,target_id,before_revision,after_revision,changed_sections) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
        [
          ...identity,
          targetId,
          changed.beforeRevision,
          changed.afterRevision,
          changed.changedSections,
        ],
      );
      return changed.result;
    });
  }
}
