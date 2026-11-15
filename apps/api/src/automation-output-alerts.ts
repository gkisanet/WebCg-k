import {
  automationRecipeSchema,
  automationRunSchema,
  canonicalJson,
  type PlayoutExecutionCommand,
  type PlayoutOutputCandidate,
  type PlayoutOutputSnapshot,
  readPlayoutSourceOrigin,
} from "@webcg/contracts";
import type { PoolClient } from "pg";
import { assertActiveAlert } from "./automation-alerts";
import { eventItemValue } from "./automation-event-values";
import { ApiError } from "./errors";

type Layer = PlayoutOutputCandidate["layers"][number];

/** Resolve ownership from the source item, never from the caller's MCP run. */
async function currentPin(
  client: PoolClient,
  workspaceId: string,
  layer: Layer,
) {
  const origin = readPlayoutSourceOrigin(layer.block);
  if (origin.kind !== "cue") return undefined;
  const rows = await client.query<{ document: unknown; recipe: unknown }>(
    `SELECT r.document,r.recipe FROM v2_authoring.automation_runs r
     JOIN v2_authoring.automation_alert_runs a
       ON a.workspace_id=r.workspace_id AND a.actor_id=r.actor_id AND a.run_id=r.id
     WHERE r.workspace_id=$1 AND r.document ? 'alert' AND r.document->>'cuesheetId'=$2
       AND r.document->>'itemId'=$3
     ORDER BY a.version DESC,a.purpose DESC LIMIT 1`,
    [workspaceId, origin.cuesheetId, layer.block.sourceItemId],
  );
  if (!rows.rows[0]) return undefined;
  const run = automationRunSchema.parse(rows.rows[0].document);
  const recipe = automationRecipeSchema.parse(rows.rows[0].recipe);
  if (!run.alert) throw new Error("automation_alert_integrity");
  const alert = await assertActiveAlert(
    client,
    { workspaceId, actorId: run.actorId },
    run.alert,
  );
  const expected = canonicalJson({
    title: run.title,
    ref: recipe.value.publication,
    htmlStep: recipe.value.htmlStep,
    htmlInputs: Object.fromEntries(
      recipe.value.bindings.map((b) => [b.fieldId, run.inputs[b.input]]),
    ),
  });
  if (
    run.alertAction === "withdraw" ||
    run.status !== "prepared" ||
    eventItemValue(layer.block.usage) !== expected
  )
    throw new ApiError(409, "automation_alert_update_required");
  return {
    actorId: run.actorId,
    runId: run.id,
    version: run.alert.version,
    expiresAt: alert.message.expiresAt,
  };
}

export async function pinOutputAlerts(
  client: PoolClient,
  workspaceId: string,
  layers: Layer[],
) {
  for (const layer of layers) {
    const pin = await currentPin(client, workspaceId, layer);
    if (pin) layer.alert = pin;
  }
}

export async function checkOutputAlerts(
  client: PoolClient,
  workspaceId: string,
  layers: Layer[],
) {
  let expiresAtMs = Number.POSITIVE_INFINITY;
  for (const layer of layers) {
    const pin = await currentPin(client, workspaceId, layer);
    if (canonicalJson(pin) !== canonicalJson(layer.alert))
      throw new ApiError(409, "automation_alert_update_required");
    if (pin) expiresAtMs = Math.min(expiresAtMs, Date.parse(pin.expiresAt));
  }
  return expiresAtMs;
}

/** Unrelated retained layers must not prevent another event or explicit cleanup. */
export function commandAlertLayers(
  action: PlayoutExecutionCommand["action"],
  snapshot: PlayoutOutputSnapshot,
  observed: PlayoutOutputSnapshot,
) {
  if (
    action.kind === "cut" ||
    action.kind === "out" ||
    action.kind === "whiteboard"
  )
    return [];
  if (action.kind === "position") return snapshot.layers;
  if (action.kind === "next" || action.kind === "html-control")
    return observed.layers.filter((l) => l.blockId === action.blockId);
  return snapshot.layers.filter(
    (layer) =>
      layer.blockId === action.targetBlockId ||
      (action.kind === "take" &&
        !observed.layers.some(
          (old) =>
            old.blockId === layer.blockId &&
            old.preparationId === layer.preparationId,
        )),
  );
}
