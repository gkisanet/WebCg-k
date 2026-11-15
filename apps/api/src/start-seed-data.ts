import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

// Library and rundown data only. Auth credentials, AI keys, output connections,
// leases, jobs, notifications and old operation receipts never enter the seed.
export const seedTables = [
  "workspaces",
  "memberships",
  "programs",
  "assets",
  "catalog_resources",
  "drafts",
  "graphic_resource_metadata",
  "publications",
  "publication_assets",
  "html_catalog_publications",
  "html_publication_assets",
  "catalog_snapshot_assets",
  "program_designs",
  "program_design_releases",
  "graphic_bundles",
  "graphic_bundle_drafts",
  "cuesheets",
  "cuesheet_item_identities",
  "cuesheet_items",
  "cuesheet_workflows",
  "image_asset_metadata",
  "image_asset_workspace_grants",
  "asset_external_permissions",
  "graphic_shares",
  "graphic_share_assets",
  "graphic_origins",
  "asset_origins",
  "global_resource_shares",
  "global_resource_files",
  "global_resource_origins",
  "resource_provenance",
  "resource_lifecycle",
] as const;
export type SeedRow = Record<string, unknown>;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const startSeedSchema = z.strictObject({
  format: z.literal("webcg-start-seed-v1"),
  id: z.literal("webcg-news7-unified-20261115"),
  exportedAt: z.iso.datetime(),
  migrationVersion: z.number().int().positive(),
  accounts: z
    .array(
      z.strictObject({
        actorId: z.uuid(),
        email: z.email(),
        label: z.string(),
      }),
    )
    .min(1),
  tables: z.record(
    z.enum(seedTables),
    z.array(z.record(z.string(), z.unknown())),
  ),
  files: z.array(
    z.strictObject({ sha256: digest, byteLength: z.number().int().positive() }),
  ),
});
export type StartSeed = z.infer<typeof startSeedSchema>;
export const seedDigest = (value: Uint8Array | string) =>
  createHash("sha256").update(value).digest("hex");

export function remapSeed<T>(value: T, identities: Map<string, string>): T {
  if (typeof value === "string") {
    let result: string = value;
    for (const [source, target] of identities)
      result = result.replaceAll(source, target);
    return result as T;
  }
  if (value instanceof Date) return value.toISOString() as T;
  if (Array.isArray(value))
    return value.map((item) => remapSeed(item, identities)) as T;
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        remapSeed(item, identities),
      ]),
    ) as T;
  return value;
}

export function assetDigests(value: unknown, result = new Set<string>()) {
  if (!value || typeof value !== "object") return result;
  for (const [key, item] of Object.entries(value)) {
    if (
      key === "sha256" &&
      typeof item === "string" &&
      /^[a-f0-9]{64}$/.test(item)
    )
      result.add(item);
    else if (typeof item === "object") assetDigests(item, result);
  }
  return result;
}

export async function readStartSeed(directory: string) {
  const bytes = await readFile(join(directory, "seed.json"));
  const seed = startSeedSchema.parse(JSON.parse(bytes.toString("utf8")));
  const spaces = new Set(seed.tables.workspaces.map((row) => row.id));
  const expectedSpaces = 2;
  if (
    spaces.size !== expectedSpaces ||
    spaces.size !== seed.tables.workspaces.length
  )
    throw new Error(
      `The starter must contain exactly ${expectedSpaces} distinct workspaces`,
    );
  const actors = new Set(seed.accounts.map((account) => account.actorId));
  if (
    actors.size !== seed.accounts.length ||
    new Set(seed.accounts.map((a) => a.email)).size !== actors.size
  )
    throw new Error("Duplicate seed accounts");
  for (const table of seedTables) {
    for (const row of seed.tables[table]) {
      if (
        table !== "workspaces" &&
        table !== "global_resource_files" &&
        table !== "global_resource_shares" &&
        !spaces.has(row.workspace_id)
      )
        throw new Error(`Seed workspace outside selected scope: ${table}`);
      if (Object.keys(row).some((key) => !/^[a-z_][a-z_0-9]*$/.test(key)))
        throw new Error("Invalid seed column");
    }
  }
  for (const row of seed.tables.memberships)
    if (!actors.has(String(row.actor_id)))
      throw new Error("Seed membership has no local account");
  const files = new Map<string, Buffer>();
  for (const file of seed.files) {
    const content = await readFile(join(directory, "assets", file.sha256));
    if (
      content.length !== file.byteLength ||
      seedDigest(content) !== file.sha256
    )
      throw new Error(`Seed asset integrity failed: ${file.sha256}`);
    if (files.has(file.sha256)) throw new Error("Duplicate seed asset");
    files.set(file.sha256, content);
  }
  for (const row of seed.tables.assets)
    for (const hash of assetDigests(row.document))
      if (!files.has(hash)) throw new Error(`Missing seed asset: ${hash}`);
  return { seed, files, hash: seedDigest(bytes) };
}
