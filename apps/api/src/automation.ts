import { createHash, randomUUID } from "node:crypto";
import {
  type AutomationRecipe,
  type AutomationRun,
  type AutomationStep,
  automationPageQuerySchema,
  automationRecipeQuerySchema,
  automationRecipeSchema,
  automationResumeSchema,
  automationRunSchema,
  canonicalJson,
  htmlCuesheetUsageSchema,
  htmlPublicationSchema,
  resolveHtmlCuesheetUsage,
  saveAutomationRecipeSchema,
  startAutomationRunSchema,
  storedPlayoutProjectSchema,
} from "@webcg/contracts";
import type { FastifyInstance } from "fastify";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { readAlert } from "./automation-alerts";
import { AutomationEventProjectStore } from "./automation-event-project";
import { eventItemValue } from "./automation-event-values";
import {
  type AutomationJobAttempt,
  assertAutomationJob,
} from "./automation-grant-guard";
import { CuesheetStore, readCuesheet } from "./cuesheets";
import { transaction } from "./db";
import { operationKey, resourceId } from "./drafts";
import { ApiError } from "./errors";
import {
  checkManagementRevision,
  ManagementOperations,
} from "./management-operations";
import { PlayoutProjectStore } from "./playout-projects";
import { PlayoutUrgentStore } from "./playout-urgent";
import { authorize, type WorkspaceScope } from "./workspaces";

const capabilities = ["draft.read", "cuesheet.edit", "playout.edit"] as const;
const identity = (scope: WorkspaceScope, id: string) => [
  scope.workspaceId,
  scope.actorId,
  id,
];
const hash = (value: unknown) =>
  createHash("sha256").update(canonicalJson(value)).digest("hex");
function bounded(value: unknown) {
  if (Buffer.byteLength(JSON.stringify(value)) > 256 * 1024)
    throw new ApiError(413, "payload_too_large");
}
interface RunRow {
  request_hash: string;
  document: AutomationRun;
  recipe: AutomationRecipe;
  payloads: [unknown, unknown];
  attempt: string | null;
  lease_until: Date | null;
}

/** Durable two-step preparation. No scheduler, output command or model execution. */
export class AutomationStore {
  private writes: ManagementOperations;
  private projects: PlayoutProjectStore;
  private urgent: PlayoutUrgentStore;
  constructor(private pool: Pool) {
    this.writes = new ManagementOperations(pool, [...capabilities]);
    this.projects = new PlayoutProjectStore(pool);
    this.urgent = new PlayoutUrgentStore(pool);
  }
  private async publication(
    client: PoolClient,
    scope: WorkspaceScope,
    ref: { id: string; revision: number },
  ) {
    const row = await client.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.html_catalog_publications WHERE workspace_id=$1 AND id=$2 AND revision=$3",
      [scope.workspaceId, ref.id, ref.revision],
    );
    if (!row.rows[0]) throw new ApiError(422, "publication_missing");
    const pub = htmlPublicationSchema.parse(row.rows[0].document);
    if (
      pub.workspaceId !== scope.workspaceId ||
      pub.id !== ref.id ||
      pub.revision !== ref.revision
    )
      throw new ApiError(503, "automation_integrity");
    return pub;
  }
  private async recipe(
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
    revision: number,
  ) {
    const rows = await client.query<{ document: unknown }>(
      "SELECT document FROM v2_authoring.automation_recipes WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND revision=$4",
      [...identity(scope, id), revision],
    );
    if (!rows.rows[0]) throw new ApiError(404, "not_found");
    return automationRecipeSchema.parse(rows.rows[0].document);
  }
  recipeOperation(scope: WorkspaceScope, key: string) {
    return this.writes.operation(scope, "automation.recipe.save", key);
  }
  saveRecipe(scope: WorkspaceScope, key: string, value: unknown) {
    const request = saveAutomationRecipeSchema.parse(value);
    bounded(request);
    return this.writes.write(
      { scope, key, action: "automation.recipe.save", targetId: request.id },
      request,
      async (client) => {
        await client.query(
          "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
          [
            canonicalJson([
              "automation.recipe",
              ...identity(scope, request.id),
            ]),
          ],
        );
        const current = await client.query<{ revision: string }>(
          "SELECT revision FROM v2_authoring.automation_recipes WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 ORDER BY revision DESC LIMIT 1",
          identity(scope, request.id),
        );
        checkManagementRevision(
          Number(current.rows[0]?.revision ?? 0),
          request.expectedRevision,
        );
        const pub = await this.publication(
          client,
          scope,
          request.value.publication,
        );
        if (
          !pub.document.steps.some((s) => s.id === request.value.htmlStep) ||
          request.value.bindings.some(
            (b) => !pub.document.fields.some((f) => f.id === b.fieldId),
          )
        )
          throw new ApiError(422, "usage_invalid");
        const recipe = automationRecipeSchema.parse({
          id: request.id,
          workspaceId: scope.workspaceId,
          actorId: scope.actorId,
          revision: request.expectedRevision + 1,
          value: request.value,
          sourceRevision: pub.sourceVersion,
          validationId: pub.validationId ?? null,
          gridSnapshot: pub.document.layout,
          createdAt: new Date().toISOString(),
        });
        await client.query(
          "INSERT INTO v2_authoring.automation_recipes(workspace_id,actor_id,id,revision,document) VALUES($1,$2,$3,$4,$5::jsonb)",
          [
            ...identity(scope, request.id),
            recipe.revision,
            JSON.stringify(recipe),
          ],
        );
        return {
          result: recipe,
          beforeRevision: request.expectedRevision || null,
          afterRevision: recipe.revision,
          changedSections: ["recipe"],
        };
      },
    );
  }
  getRecipe(scope: WorkspaceScope, id: string, revision: number) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      return this.recipe(client, scope, id, revision);
    });
  }
  list(
    scope: WorkspaceScope,
    kind: "recipes" | "runs",
    after: string,
    limit: number,
  ) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      // Only fixed table names; no caller-controlled SQL fragments.
      const sql =
        kind === "recipes"
          ? "SELECT document FROM (SELECT DISTINCT ON (id) id,document FROM v2_authoring.automation_recipes WHERE workspace_id=$1 AND actor_id=$2 AND id>$3 ORDER BY id,revision DESC) AS heads ORDER BY id LIMIT $4"
          : "SELECT document FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id>$3 ORDER BY id LIMIT $4";
      const rows = await client.query<{ document: unknown }>(sql, [
        scope.workspaceId,
        scope.actorId,
        after,
        limit + 1,
      ]);
      const items = rows.rows
        .slice(0, limit)
        .map((r) =>
          kind === "recipes"
            ? automationRecipeSchema.parse(r.document)
            : automationRunSchema.parse(r.document),
        );
      return {
        items,
        nextCursor:
          rows.rows.length > limit ? (items.at(-1)?.id ?? null) : null,
      };
    });
  }
  private usage(
    scope: WorkspaceScope,
    run: Pick<AutomationRun, "itemId" | "cuesheetId" | "title" | "inputs">,
    recipe: AutomationRecipe,
  ) {
    if (
      Object.keys(run.inputs).length !== recipe.value.bindings.length ||
      recipe.value.bindings.some((b) => !Object.hasOwn(run.inputs, b.input))
    )
      throw new ApiError(422, "usage_invalid");
    return htmlCuesheetUsageSchema.parse({
      schemaVersion: 1,
      kind: "html",
      workspaceId: scope.workspaceId,
      cuesheetId: run.cuesheetId,
      id: run.itemId,
      revision: 1,
      title: run.title,
      parentId: null,
      ref: recipe.value.publication,
      htmlStep: recipe.value.htmlStep,
      htmlInputs: Object.fromEntries(
        recipe.value.bindings.map((b) => [b.fieldId, run.inputs[b.input]]),
      ),
    });
  }
  private async alertCurrent(
    client: PoolClient,
    scope: WorkspaceScope,
    run: Pick<AutomationRun, "alert" | "alertAction">,
  ) {
    if (!run.alert) return true;
    const state = await readAlert(client, scope, run.alert);
    return (
      state.latestVersion === run.alert.version &&
      (run.alertAction === "withdraw"
        ? ["cancelled", "expired"].includes(state.state)
        : state.state === "active")
    );
  }
  private async eventRuns(
    client: PoolClient,
    scope: WorkspaceScope,
    roundId: string,
    alert: NonNullable<AutomationRun["alert"]>,
  ) {
    const rows = await client.query<{ document: unknown }>(
      "SELECT r.document FROM v2_authoring.automation_alert_runs a JOIN v2_authoring.automation_runs r ON r.workspace_id=a.workspace_id AND r.actor_id=a.actor_id AND r.id=a.run_id WHERE a.workspace_id=$1 AND a.actor_id=$2 AND a.round_id=$3 AND a.source=$4 AND a.event_id=$5 AND a.version<=$6 ORDER BY a.version DESC,a.purpose DESC",
      [...identity(scope, roundId), alert.source, alert.eventId, alert.version],
    );
    return rows.rows.map((r) => automationRunSchema.parse(r.document));
  }
  private async lastEventEffect(
    client: PoolClient,
    scope: WorkspaceScope,
    runs: AutomationRun[],
    index: number,
  ) {
    for (const run of runs) {
      const step = run.steps[index];
      if (!step) throw new ApiError(503, "automation_integrity");
      const receipt = await client.query(
        "SELECT 1 FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
        [scope.workspaceId, scope.actorId, step.action, step.operationKey],
      );
      if (receipt.rowCount) return run;
      if (step.status === "committed")
        throw new ApiError(503, "automation_integrity");
    }
    return undefined;
  }
  start(scope: WorkspaceScope, value: unknown, job?: AutomationJobAttempt) {
    const request = startAutomationRunSchema.parse(value);
    bounded(request);
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, [...capabilities]);
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [canonicalJson(["automation.run", ...identity(scope, request.id)])],
      );
      await assertAutomationJob(client, scope, request.id, job, request);
      const previous = await client.query<RunRow>(
        "SELECT * FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
        identity(scope, request.id),
      );
      if (previous.rows[0]) {
        if (previous.rows[0].request_hash !== hash(request))
          throw new ApiError(409, "idempotency_conflict");
        return automationRunSchema.parse(previous.rows[0].document);
      }
      if (
        request.alertAction &&
        (!request.alert || request.target.kind !== "existing-round")
      )
        throw new ApiError(400, "invalid_request");
      if (!(await this.alertCurrent(client, scope, request)))
        throw new ApiError(409, "automation_alert_inactive");
      if (request.alert) {
        const { snapshot } = await readAlert(client, scope, request.alert);
        if (
          snapshot.message.title !== request.title ||
          snapshot.inputHash !== hash(request.inputs)
        )
          throw new ApiError(409, "identity_conflict");
      }
      const recipe = await this.recipe(
        client,
        scope,
        request.recipe.id,
        request.recipe.revision,
      );
      const pub = await this.publication(
        client,
        scope,
        recipe.value.publication,
      );
      await client.query(
        "SELECT pg_advisory_xact_lock(hashtextextended($1,0))",
        [
          canonicalJson([
            "automation.round",
            ...identity(scope, request.target.roundId),
          ]),
        ],
      );
      let cuesheetId: string, projectId: string;
      const previousRuns = request.alert
        ? await this.eventRuns(
            client,
            scope,
            request.target.roundId,
            request.alert,
          )
        : [];
      if (
        previousRuns.some(
          (r) =>
            r.alert?.version === request.alert?.version &&
            r.alertAction === request.alertAction,
        )
      )
        throw new ApiError(409, "already_exists");
      const predecessor = previousRuns[0];
      const withdraw = request.alertAction === "withdraw";
      if (request.target.kind === "new-round") {
        ({ cuesheetId, projectId } = request.target);
        // Reserve new IDs only. Never adopt a pre-existing manually managed project implicitly.
        const exists = await client.query(
          "SELECT 1 FROM v2_authoring.cuesheets WHERE workspace_id=$1 AND id=$2 UNION ALL SELECT 1 FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$3",
          [scope.workspaceId, cuesheetId, projectId],
        );
        if (exists.rowCount) throw new ApiError(409, "already_exists");
        await client.query(
          "INSERT INTO v2_authoring.automation_rounds(workspace_id,actor_id,id,recipe_id,recipe_revision,cuesheet_id,project_id,active_run_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
          [
            ...identity(scope, request.target.roundId),
            recipe.id,
            recipe.revision,
            cuesheetId,
            projectId,
            request.id,
          ],
        );
      } else {
        const row = await client.query<{
          recipe_id: string;
          recipe_revision: string;
          cuesheet_id: string;
          project_id: string;
          active_run_id: string | null;
        }>(
          "SELECT * FROM v2_authoring.automation_rounds WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 FOR UPDATE",
          identity(scope, request.target.roundId),
        );
        const round = row.rows[0];
        if (!round) throw new ApiError(404, "not_found");
        if (round.active_run_id) throw new ApiError(409, "automation_busy");
        if (
          round.recipe_id !== recipe.id ||
          Number(round.recipe_revision) !== recipe.revision
        )
          throw new ApiError(409, "revision_conflict");
        cuesheetId = round.cuesheet_id;
        projectId = round.project_id;
        await client.query(
          "UPDATE v2_authoring.automation_rounds SET active_run_id=$4 WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
          [...identity(scope, request.target.roundId), request.id],
        );
      }
      const cueExists = await client.query(
        "SELECT 1 FROM v2_authoring.cuesheets WHERE workspace_id=$1 AND id=$2",
        [scope.workspaceId, cuesheetId],
      );
      const cue = cueExists.rowCount
        ? await readCuesheet(client, scope.workspaceId, cuesheetId)
        : null;
      const projects = await client.query<{ document: unknown }>(
        "SELECT document FROM v2_authoring.playout_preparations WHERE workspace_id=$1 AND id=$2",
        [scope.workspaceId, projectId],
      );
      const project = projects.rows[0]
        ? storedPlayoutProjectSchema.parse(projects.rows[0].document)
        : null;
      if (project && project.source.cuesheetId !== cuesheetId)
        throw new ApiError(409, "identity_conflict");
      const itemId = predecessor?.itemId ?? randomUUID();
      if (previousRuns.some((r) => r.itemId !== itemId))
        throw new ApiError(503, "automation_integrity");
      const oldItem = cue?.items.find((i) => i.id === itemId);
      const cueEffect = await this.lastEventEffect(
        client,
        scope,
        previousRuns,
        0,
      );
      const projectEffect = await this.lastEventEffect(
        client,
        scope,
        previousRuns,
        1,
      );
      const baseline =
        cueEffect && cueEffect.alertAction !== "withdraw"
          ? eventItemValue(this.usage(scope, cueEffect, recipe))
          : null;
      if (oldItem && eventItemValue(oldItem) !== baseline)
        throw new ApiError(409, "revision_conflict");
      const blocks =
        project?.sequences
          .flatMap((s) => [...s.blocks, ...(s.waiting ?? [])])
          .filter((b) => b.sourceItemId === itemId) ?? [];
      // Only a recorded withdrawal authorizes restoring a removed item later.
      // Comparing all historical values would accidentally overwrite a manual rollback.
      if (
        !withdraw &&
        ((!oldItem && cueEffect && cueEffect.alertAction !== "withdraw") ||
          (!blocks.length &&
            projectEffect &&
            projectEffect.alertAction !== "withdraw"))
      )
        throw new ApiError(409, "revision_conflict");
      const actions: AutomationStep["action"][] = [
        withdraw
          ? oldItem
            ? "cuesheet.event.apply"
            : "automation.noop"
          : !cue
            ? "cuesheet.create"
            : oldItem
              ? "cuesheet.event.apply"
              : "cuesheet.append",
        withdraw
          ? project
            ? "playout.event.apply"
            : "automation.noop"
          : !project
            ? "playout.create"
            : blocks.length
              ? "playout.event.apply"
              : "playout.urgent.add",
      ];
      const now = new Date().toISOString();
      const steps: AutomationStep[] = actions.map((action) => ({
        action,
        operationKey: randomUUID(),
        requestHash: null,
        previousKeys: [],
        status: "pending",
        result: null,
      }));
      const run = automationRunSchema.parse({
        id: request.id,
        ...(request.alert ? { alert: request.alert } : {}),
        ...(withdraw ? { alertAction: "withdraw" } : {}),
        ...(predecessor ? { previousRunId: predecessor.id } : {}),
        workspaceId: scope.workspaceId,
        actorId: scope.actorId,
        recipe: request.recipe,
        roundId: request.target.roundId,
        cuesheetId,
        projectId,
        itemId,
        title: request.title,
        inputs: request.inputs,
        inputHash: hash(request.inputs),
        publication: recipe.value.publication,
        validationId: recipe.validationId,
        status: "pending",
        steps,
        error: null,
        leaseUntil: null,
        createdAt: now,
        updatedAt: now,
      });
      const item = withdraw ? null : this.usage(scope, run, recipe);
      if (item) {
        try {
          resolveHtmlCuesheetUsage(pub, item);
        } catch {
          throw new ApiError(422, "usage_invalid");
        }
      }
      let creation: unknown =
        request.target.kind === "new-round" ? request.target : null;
      if (!cue && !withdraw && !creation) {
        const seed = await client.query<{ seed: unknown }>(
          "SELECT payloads->0 AS seed FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND document->>'roundId'=$3 AND document#>>'{steps,0,action}'='cuesheet.create' ORDER BY document->>'createdAt' LIMIT 1",
          identity(scope, request.target.roundId),
        );
        creation = seed.rows[0]?.seed;
      }
      const head =
        !cue && !withdraw
          ? z
              .object({
                title: z.string(),
                airDate: z.string().nullable(),
                programId: z.string().nullable(),
              })
              .parse(creation)
          : null;
      const payload =
        withdraw && !oldItem
          ? { id: cuesheetId, revision: cue?.cuesheet.revision ?? 0 }
          : oldItem
            ? {
                itemId,
                expectedValue: eventItemValue(oldItem),
                replacement: item,
              }
            : head
              ? { id: cuesheetId, ...head, items: [item] }
              : { item };
      if (run.steps[0]) run.steps[0].requestHash = hash(payload);
      await client.query(
        "INSERT INTO v2_authoring.automation_runs(workspace_id,actor_id,id,request_hash,document,recipe,payloads) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb)",
        [
          ...identity(scope, run.id),
          hash(request),
          JSON.stringify(run),
          JSON.stringify(recipe),
          JSON.stringify([payload, null]),
        ],
      );
      if (request.alert)
        await client.query(
          "INSERT INTO v2_authoring.automation_alert_runs(workspace_id,actor_id,round_id,source,event_id,version,run_id,purpose) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
          [
            ...identity(scope, run.roundId),
            request.alert.source,
            request.alert.eventId,
            request.alert.version,
            run.id,
            request.alertAction ?? "prepare",
          ],
        );
      return run;
    });
  }
  private async read(
    client: PoolClient,
    scope: WorkspaceScope,
    id: string,
    lock = false,
  ) {
    const rows = await client.query<RunRow>(
      `SELECT * FROM v2_authoring.automation_runs WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 ${lock ? "FOR UPDATE" : ""}`,
      identity(scope, id),
    );
    const row = rows.rows[0];
    if (!row) throw new ApiError(404, "not_found");
    row.document = automationRunSchema.parse(row.document);
    row.recipe = automationRecipeSchema.parse(row.recipe);
    return row;
  }
  get(scope: WorkspaceScope, id: string) {
    return transaction(this.pool, async (client) => {
      await authorize(client, scope, ["draft.read"]);
      return (await this.read(client, scope, id)).document;
    });
  }
  /** One step per request. The same frozen payload/key can safely outlive any claimant. */
  async resume(
    scope: WorkspaceScope,
    id: string,
    replan = false,
    job?: AutomationJobAttempt,
  ) {
    const attempt = randomUUID();
    const row = await transaction(this.pool, async (client) => {
      await authorize(client, scope, [...capabilities]);
      const row = await this.read(client, scope, id, true);
      await assertAutomationJob(
        client,
        scope,
        id,
        job,
        undefined,
        row.document,
      );
      if (["superseded", "withdrawn"].includes(row.document.status)) return row;
      if (row.document.alert) {
        if (!(await this.alertCurrent(client, scope, row.document))) {
          row.document.status = "superseded";
          row.document.error = "automation_alert_inactive";
          row.document.leaseUntil = null;
          row.document.updatedAt = new Date().toISOString();
          await client.query(
            "UPDATE v2_authoring.automation_runs SET document=$4::jsonb,attempt=NULL,lease_until=NULL WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
            [...identity(scope, id), JSON.stringify(row.document)],
          );
          await client.query(
            "UPDATE v2_authoring.automation_rounds SET active_run_id=NULL WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND active_run_id=$4",
            [...identity(scope, row.document.roundId), id],
          );
          return row;
        }
      }
      if (row.document.status === "prepared") return row;
      if (row.lease_until && row.lease_until.getTime() > Date.now())
        throw new ApiError(409, "automation_busy");
      if (replan) {
        const index = row.document.steps.findIndex(
          (s) => s.status === "pending",
        );
        const step = row.document.steps[index];
        if (
          row.document.status !== "needs_attention" ||
          !step ||
          index !== 1 ||
          step.previousKeys.length >= 20
        )
          throw new ApiError(409, "invalid_request");
        // The run row lock also guards every business write. A superseded claimant
        // cannot commit after this check; already committed work must be replayed.
        const prior = await client.query(
          "SELECT 1 FROM v2_authoring.operations WHERE workspace_id=$1 AND actor_id=$2 AND action=$3 AND key=$4",
          [scope.workspaceId, scope.actorId, step.action, step.operationKey],
        );
        if (!prior.rowCount) {
          step.previousKeys.push(step.operationKey);
          step.operationKey = randomUUID();
          step.requestHash = null;
          row.payloads[index] = null;
          await client.query(
            "UPDATE v2_authoring.automation_runs SET payloads=$4::jsonb WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
            [...identity(scope, id), JSON.stringify(row.payloads)],
          );
        }
      }
      row.document.status = "working";
      row.document.error = null;
      row.document.leaseUntil = new Date(Date.now() + 90_000).toISOString();
      row.document.updatedAt = new Date().toISOString();
      await client.query(
        "UPDATE v2_authoring.automation_runs SET attempt=$4,lease_until=$5,document=$6::jsonb WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
        [
          ...identity(scope, id),
          attempt,
          row.document.leaseUntil,
          JSON.stringify(row.document),
        ],
      );
      return row;
    });
    if (["prepared", "superseded", "withdrawn"].includes(row.document.status))
      return row.document;
    const run = row.document;
    const index = run.steps.findIndex((s) => s.status !== "committed");
    const step = run.steps[index];
    if (!step) throw new ApiError(503, "automation_integrity");
    try {
      let payload = row.payloads[index];
      if (payload === null) {
        payload = await this.plan(scope, run, row.recipe, step.action);
        await transaction(this.pool, async (client) => {
          await authorize(client, scope, [...capabilities]);
          const current = await this.read(client, scope, id, true);
          if (current.attempt !== attempt)
            throw new ApiError(409, "automation_fenced");
          row.payloads[index] = payload;
          step.requestHash = hash(payload);
          current.document.steps[index] = { ...step };
          await client.query(
            "UPDATE v2_authoring.automation_runs SET payloads=$4::jsonb,document=$5::jsonb WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
            [
              ...identity(scope, id),
              JSON.stringify(row.payloads),
              JSON.stringify(current.document),
            ],
          );
        });
      }
      const result = await this.execute(
        scope,
        run,
        step,
        payload,
        attempt,
        job,
      );
      return await transaction(this.pool, async (client) => {
        await authorize(client, scope, [...capabilities]);
        const current = await this.read(client, scope, id, true);
        if (current.attempt !== attempt)
          throw new ApiError(409, "automation_fenced");
        run.steps[index] = { ...step, status: "committed", result };
        run.status = run.steps.every((s) => s.status === "committed")
          ? run.alertAction === "withdraw"
            ? "withdrawn"
            : "prepared"
          : "pending";
        if (!(await this.alertCurrent(client, scope, run))) {
          run.status = "superseded";
          run.error = "automation_alert_inactive";
        }
        run.leaseUntil = null;
        run.updatedAt = new Date().toISOString();
        await client.query(
          "UPDATE v2_authoring.automation_runs SET document=$4::jsonb,attempt=NULL,lease_until=NULL WHERE workspace_id=$1 AND actor_id=$2 AND id=$3",
          [...identity(scope, id), JSON.stringify(run)],
        );
        if (["prepared", "superseded", "withdrawn"].includes(run.status))
          await client.query(
            "UPDATE v2_authoring.automation_rounds SET active_run_id=NULL WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND active_run_id=$4",
            [...identity(scope, run.roundId), id],
          );
        return run;
      });
    } catch (error) {
      // A transport/database failure can be after commit. Preserve the exact payload and key.
      run.status = "needs_attention";
      run.error = error instanceof ApiError ? error.code : "outcome_unknown";
      run.leaseUntil = null;
      run.updatedAt = new Date().toISOString();
      await this.pool.query(
        "UPDATE v2_authoring.automation_runs SET document=$4::jsonb,attempt=NULL,lease_until=NULL WHERE workspace_id=$1 AND actor_id=$2 AND id=$3 AND attempt=$5",
        [...identity(scope, id), JSON.stringify(run), attempt],
      );
      if (
        error instanceof ApiError &&
        ["forbidden", "automation_fenced"].includes(error.code)
      )
        throw error;
      return this.get(scope, id);
    }
  }
  private async plan(
    scope: WorkspaceScope,
    run: AutomationRun,
    recipe: AutomationRecipe,
    action: AutomationStep["action"],
  ) {
    if (action === "automation.noop") return { id: run.projectId, revision: 0 };
    if (action === "playout.event.apply") {
      const values = await transaction(this.pool, async (client) => {
        await authorize(client, scope, [...capabilities]);
        const previous = run.alert
          ? await this.eventRuns(client, scope, run.roundId, run.alert)
          : [];
        const applied = await this.lastEventEffect(client, scope, previous, 1);
        const values =
          applied && applied.alertAction !== "withdraw"
            ? [eventItemValue(this.usage(scope, applied, recipe))]
            : [];
        if (run.alertAction !== "withdraw")
          values.push(eventItemValue(this.usage(scope, run, recipe)));
        return values.filter((v): v is string => v !== null);
      });
      return new AutomationEventProjectStore(this.pool).plan(
        scope,
        run.projectId,
        run.itemId,
        values,
        run.alertAction === "withdraw",
        run.alertAction === "withdraw"
          ? null
          : eventItemValue(this.usage(scope, run, recipe)),
      );
    }
    const cue = await transaction(this.pool, async (client) => {
      await authorize(client, scope, [...capabilities]);
      return readCuesheet(client, scope.workspaceId, run.cuesheetId);
    });
    const item = cue.items.find((i) => i.id === run.itemId);
    if (
      !item ||
      eventItemValue(item) !== eventItemValue(this.usage(scope, run, recipe))
    )
      throw new ApiError(409, "revision_conflict");
    if (action === "playout.create")
      return {
        id: run.projectId,
        title: cue.cuesheet.title,
        outlet: recipe.value.outlet,
        cuesheet: {
          id: run.cuesheetId,
          expectedRevision: cue.cuesheet.revision,
        },
        layout: recipe.value.layout,
      };
    const { project, conversionRequired } = await this.projects.get(
      scope,
      run.projectId,
    );
    if (conversionRequired || project.source.cuesheetId !== run.cuesheetId)
      throw new ApiError(409, "identity_conflict");
    const sequence = project.sequences[0];
    if (!sequence) throw new ApiError(503, "automation_integrity");
    const request = {
      expectedRevision: project.revision,
      sequenceId: sequence.id,
      placement: {
        afterBlockId: sequence.blocks.at(-1)?.id ?? null,
        parentBlockId: null,
        trackId: null,
      },
      source: {
        kind: "cue" as const,
        sourceItemId: run.itemId,
        expectedCuesheetRevision: cue.cuesheet.revision,
        expectedItemRevision: item.revision,
      },
    };
    const preview = await this.urgent.preview(scope, run.projectId, request);
    return { ...request, reviewToken: preview.reviewToken };
  }
  private async execute(
    scope: WorkspaceScope,
    run: AutomationRun,
    step: AutomationStep,
    payload: unknown,
    attempt: string,
    job?: AutomationJobAttempt,
  ): Promise<NonNullable<AutomationStep["result"]>> {
    const guard = async (client: PoolClient) => {
      await authorize(client, scope, [...capabilities]);
      const current = await this.read(client, scope, run.id, true);
      await assertAutomationJob(
        client,
        scope,
        run.id,
        job,
        undefined,
        current.document,
      );
      if (!(await this.alertCurrent(client, scope, current.document)))
        throw new ApiError(409, "automation_alert_inactive");
      const index = current.document.steps.findIndex(
        (s) => s.status === "pending",
      );
      if (
        current.attempt !== attempt ||
        !current.lease_until ||
        current.lease_until.getTime() <= Date.now() ||
        current.document.steps[index]?.operationKey !== step.operationKey ||
        current.document.steps[index]?.requestHash !== hash(payload) ||
        hash(current.payloads[index]) !== hash(payload)
      )
        throw new ApiError(409, "automation_fenced");
    };
    const cuesheets = new CuesheetStore(this.pool, guard);
    const projects = new PlayoutProjectStore(this.pool, guard);
    const urgent = new PlayoutUrgentStore(this.pool, guard);
    switch (step.action) {
      case "automation.noop": {
        const result = z
          .object({ id: resourceId, revision: z.number().int().nonnegative() })
          .parse(payload);
        return new ManagementOperations(
          this.pool,
          [...capabilities],
          guard,
        ).write(
          {
            scope,
            action: step.action,
            key: step.operationKey,
            targetId: run.id,
          },
          payload,
          async () => ({
            result,
            beforeRevision: null,
            afterRevision: result.revision,
            changedSections: [],
          }),
        );
      }
      case "cuesheet.event.apply": {
        const r = await cuesheets.applyEvent(
          scope,
          run.cuesheetId,
          step.operationKey,
          payload,
        );
        return { id: r.cuesheet.id, revision: r.cuesheet.revision };
      }
      case "playout.event.apply":
        return new AutomationEventProjectStore(this.pool, guard).apply(
          scope,
          run.projectId,
          step.operationKey,
          payload,
        );

      case "cuesheet.create": {
        const r = await cuesheets.create(scope, step.operationKey, payload);
        return { id: r.cuesheet.id, revision: r.cuesheet.revision };
      }
      case "cuesheet.append": {
        const r = await cuesheets.append(
          scope,
          run.cuesheetId,
          step.operationKey,
          payload,
        );
        return { id: r.cuesheet.id, revision: r.cuesheet.revision };
      }
      case "playout.create": {
        const r = await projects.create(scope, step.operationKey, payload);
        return { id: r.project.id, revision: r.project.revision };
      }
      case "playout.urgent.add": {
        const r = await urgent.add(
          scope,
          run.projectId,
          step.operationKey,
          payload,
        );
        return {
          id: r.project.id,
          revision: r.project.revision,
          entryId: r.entryId,
          placement: r.proposal.kind,
        };
      }
    }
  }
}

export function registerAutomationRoutes(app: FastifyInstance, pool: Pool) {
  const store = new AutomationStore(pool);
  const params = z.object({ workspaceId: resourceId, id: resourceId });
  const base = "/api/v2/workspaces/:workspaceId/automation";
  const scope = (r: { params: unknown; actorId: string }) => ({
    workspaceId: z.object({ workspaceId: resourceId }).parse(r.params)
      .workspaceId,
    actorId: r.actorId,
  });
  app.post(`${base}/recipes`, (r) =>
    store.saveRecipe(
      scope(r),
      operationKey.parse(r.headers["idempotency-key"]),
      r.body,
    ),
  );
  app.get(`${base}/recipes/operations/:key`, (r) =>
    store.recipeOperation(
      scope(r),
      z.object({ key: operationKey }).parse(r.params).key,
    ),
  );
  app.get(`${base}/recipes/:id`, (r) =>
    store.getRecipe(
      scope(r),
      params.parse(r.params).id,
      automationRecipeQuerySchema.parse(r.query).revision,
    ),
  );
  app.post(`${base}/runs`, (r) => store.start(scope(r), r.body));
  app.get(`${base}/runs/:id`, (r) =>
    store.get(scope(r), params.parse(r.params).id),
  );
  app.post(`${base}/runs/:id/resume`, (r) => {
    const body = automationResumeSchema.parse(r.body);
    return store.resume(scope(r), params.parse(r.params).id, body.replan);
  });
  for (const kind of ["recipes", "runs"] as const)
    app.get(`${base}/${kind}`, (r) => {
      const q = automationPageQuerySchema.parse(r.query);
      return store.list(scope(r), kind, q.after ?? "", q.limit);
    });
  return store;
}
