/** Explicit, local-only starter CLI. No server startup imports this module. */
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { PoolClient } from "pg";
import { LocalAssetFiles } from "./asset-files";
import { createPool, migrate } from "./db";
import {
  assetDigests,
  readStartSeed,
  remapSeed,
  type SeedRow,
  type StartSeed,
  seedDigest,
  seedTables,
} from "./start-seed-data";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const starter = "start-seed";
const seedId = "webcg-news7-unified-20261115";
const workspaceNames = ["KBS[본사]", "KBS[청주]"];
const local = resolve(
  process.env.WEBCG_START_SEED_LOCAL_DIR ?? join(root, ".local/v2"),
);
const directory = resolve(
  process.env.WEBCG_START_SEED_DIRECTORY ?? join(root, "infra", starter),
);
const mode = process.argv[2];
if (
  !["export", "check", "apply"].includes(mode ?? "") ||
  process.argv.length !== 3
)
  throw new Error("Usage: start-seed.ts export|check|apply");

function localUrl(value: string, protocol: string) {
  const url = new URL(value);
  if (
    url.protocol !== protocol ||
    url.hostname !== "127.0.0.1" ||
    !url.port ||
    url.search ||
    url.hash
  )
    throw new Error(
      "start-seed only accepts explicit loopback development services",
    );
  return url;
}
const summary = (seed: StartSeed) => ({
  id: seed.id,
  workspaces: seed.tables.workspaces.map((r) => r.name),
  accounts: seed.accounts.map((a) => a.email),
  rows: Object.fromEntries(seedTables.map((t) => [t, seed.tables[t].length])),
  files: seed.files.length,
  bytes: seed.files.reduce((sum, file) => sum + file.byteLength, 0),
});

if (mode === "check") {
  const { seed } = await readStartSeed(directory);
  if (seed.id !== seedId)
    throw new Error("Starter profile does not match seed");
  console.info(JSON.stringify(summary(seed), null, 2));
} else {
  const secrets = JSON.parse(
    await readFile(join(local, "secrets.json"), "utf8"),
  );
  if (secrets.marker !== "webcg-v2-local-v1")
    throw new Error("Run local prepare first");
  const database =
    process.env.WEBCG_START_SEED_DATABASE_URL ??
    `postgresql://${mode === "export" ? "postgres" : "v2_api"}:${mode === "export" ? secrets.postgres : secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`;
  const databaseUrl = localUrl(database, "postgresql:");
  if (
    !["56442", "56452"].includes(databaseUrl.port) ||
    databaseUrl.pathname !== "/webcg_v2_dev" ||
    databaseUrl.username !== (mode === "export" ? "postgres" : "v2_api")
  )
    throw new Error(
      "Only the public development or isolated seed verification database is accepted",
    );
  const pool = createPool(database);
  try {
    if (mode === "export") {
      const spaces = (
        await pool.query(
          'SELECT * FROM v2_authoring.workspaces WHERE name = ANY($1::text[]) ORDER BY name COLLATE "C"',
          [workspaceNames],
        )
      ).rows;
      if (spaces.length !== workspaceNames.length)
        throw new Error(`Expected exactly: ${workspaceNames.join(", ")}`);
      const ids = spaces.map((r) => r.id);
      const tables = {} as StartSeed["tables"];
      // One consistent database view, including immutable release lineage and archive state.
      const client = await pool.connect();
      let accounts: StartSeed["accounts"];
      let migrationVersion: number;
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        for (const table of seedTables) {
          const where =
            table === "workspaces"
              ? "id = ANY($1::text[])"
              : table === "global_resource_shares"
                ? "source_workspace_id = ANY($1::text[])"
                : table === "global_resource_files"
                  ? "share_id IN (SELECT id FROM v2_authoring.global_resource_shares WHERE source_workspace_id = ANY($1::text[]))"
                  : "workspace_id = ANY($1::text[])";
          tables[table] = (
            await client.query(
              `SELECT * FROM v2_authoring.${table} WHERE ${where} ORDER BY to_jsonb(${table})::text COLLATE "C"`,
              [ids],
            )
          ).rows;
        }
        accounts = (
          await client.query(
            `SELECT DISTINCT u.id::text AS "actorId", u.email, COALESCE(m.actor_label,u.email) AS label
           FROM v2_authoring.memberships m JOIN auth.users u ON u.id::text=m.actor_id
           WHERE m.workspace_id = ANY($1::text[]) AND m.revoked_at IS NULL ORDER BY u.email`,
            [ids],
          )
        ).rows;
        migrationVersion = Number(
          (
            await client.query(
              "SELECT max(version) version FROM v2_authoring.migrations",
            )
          ).rows[0].version,
        );
        await client.query("COMMIT");
      } finally {
        client.release();
      }
      // Auth subjects are portable placeholders, replaced with fresh GoTrue identities on import.
      const identities = new Map(
        accounts.map((a, i) => [
          a.actorId,
          `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        ]),
      );
      const seed: StartSeed = remapSeed(
        {
          format: "webcg-start-seed-v1",
          id: seedId,
          exportedAt: new Date().toISOString(),
          migrationVersion,
          accounts,
          tables,
          files: [],
        },
        identities,
      );
      const hashes = new Set<string>();
      for (const row of tables.assets) assetDigests(row.document, hashes);
      await mkdir(join(directory, "assets"), { recursive: true });
      for (const hash of [...hashes].sort()) {
        const content = await readFile(join(local, "assets", hash));
        if (seedDigest(content) !== hash)
          throw new Error(`Source asset damaged: ${hash}`);
        await writeFile(join(directory, "assets", hash), content);
        seed.files.push({ sha256: hash, byteLength: content.length });
      }
      await writeFile(
        join(directory, "seed.json"),
        `${JSON.stringify(seed, null, 2)}\n`,
      );
      await readStartSeed(directory);
      console.info(JSON.stringify(summary(seed), null, 2));
    } else {
      const { seed, files, hash } = await readStartSeed(directory);
      if (seed.id !== seedId)
        throw new Error("Starter profile does not match seed");
      await migrate(pool);
      const currentVersion = Number(
        (
          await pool.query(
            "SELECT max(version) version FROM v2_authoring.migrations",
          )
        ).rows[0].version,
      );
      if (currentVersion < seed.migrationVersion)
        throw new Error("Seed requires newer migrations");
      const origin = localUrl(
        process.env.WEBCG_START_SEED_AUTH_ORIGIN ?? "http://127.0.0.1:56441",
        "http:",
      ).origin;
      const expectedAuth =
        databaseUrl.port === "56452"
          ? "http://127.0.0.1:56451"
          : "http://127.0.0.1:56441";
      if (origin !== expectedAuth)
        throw new Error(
          "Seed DB/Auth ports must belong to the same local stack",
        );
      const receiptFile = join(local, `${starter}-accounts.json`);
      type Receipt = {
        hash: string;
        target: string;
        accounts: {
          actorId: string;
          email: string;
          password: string;
          id?: string;
        }[];
      };
      const target = seedDigest(`${database}\n${origin}`);
      let receipt: Receipt;
      try {
        receipt = JSON.parse(await readFile(receiptFile, "utf8"));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        receipt = {
          hash,
          target,
          accounts: seed.accounts.map((a) => ({
            ...a,
            password: randomBytes(24).toString("base64url"),
          })),
        };
      }
      if (receipt.hash !== hash || receipt.target !== target)
        throw new Error(
          "A different seed/target already owns the private account file",
        );
      const ids = seed.tables.workspaces.map((r) => r.id);
      async function existingSeed(client: Pick<PoolClient, "query">) {
        const existing = await client.query(
          "SELECT id FROM v2_authoring.workspaces WHERE id = ANY($1::text[])",
          [ids],
        );
        if (!existing.rowCount) return false;
        const markers = await client.query(
          "SELECT workspace_id FROM v2_authoring.operations WHERE workspace_id = ANY($1::text[]) AND actor_id='system:start-seed' AND action='workspace.seed' AND key=$2 AND request_hash=$3",
          [ids, seed.id, hash],
        );
        if (
          existing.rowCount !== ids.length ||
          markers.rowCount !== ids.length ||
          receipt.accounts.some((a) => !a.id)
        )
          throw new Error(
            "Seed workspace IDs already exist; existing data and passwords were preserved. Use a fresh development environment.",
          );
        return true;
      }
      if (await existingSeed(pool)) {
        console.info(
          "start-seed already applied; edits and passwords preserved.",
        );
      } else {
        await mkdir(local, { recursive: true, mode: 0o700 });
        async function saveReceipt() {
          const temp = `${receiptFile}.${randomUUID()}.tmp`;
          await writeFile(temp, `${JSON.stringify(receipt, null, 2)}\n`, {
            flag: "wx",
            mode: 0o600,
          });
          await rename(temp, receiptFile);
        }
        await saveReceipt();
        function jwt(role: string) {
          const encode = (v: unknown) =>
            Buffer.from(JSON.stringify(v)).toString("base64url");
          const body = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: Math.floor(Date.now() / 1000) + 600 })}`;
          return `${body}.${createHmac("sha256", secrets.jwt).update(body).digest("base64url")}`;
        }
        const headers = {
          apikey: jwt("anon"),
          authorization: `Bearer ${jwt("service_role")}`,
          "content-type": "application/json",
        };
        async function authRequest(path: string, body?: unknown) {
          const response = await fetch(`${origin}/auth/v1${path}`, {
            method: body ? "POST" : "GET",
            headers,
            ...(body ? { body: JSON.stringify(body) } : {}),
            redirect: "error",
            signal: AbortSignal.timeout(10000),
          });
          if (!response.ok)
            throw new Error(
              `Local seed Auth request failed (${response.status}); no passwords were reset`,
            );
          return response.json();
        }
        const users: {
          id: string;
          email: string;
          user_metadata?: { webcg_start_seed?: string };
        }[] = [];
        for (let page = 1; ; page++) {
          const batch = (
            await authRequest(`/admin/users?page=${page}&per_page=100`)
          ).users;
          users.push(...batch);
          if (batch.length < 100) break;
        }
        // Refuse conflicting identities before creating any account.
        for (const account of receipt.accounts) {
          const user = users.find((u) => u.email === account.email);
          if (user && user.user_metadata?.webcg_start_seed !== hash)
            throw new Error(
              `Existing account ${account.email} is not owned by this seed`,
            );
        }
        for (const account of receipt.accounts) {
          const user =
            users.find((u) => u.email === account.email) ??
            (await authRequest("/admin/users", {
              email: account.email,
              password: account.password,
              email_confirm: true,
              user_metadata: { webcg_start_seed: hash },
            }));
          const login = await authRequest("/token?grant_type=password", {
            email: account.email,
            password: account.password,
          });
          if (login.user.id !== user.id)
            throw new Error("Seed identity mismatch");
          account.id = user.id;
          await saveReceipt();
        }
        const identities = new Map(
          receipt.accounts.map((a) => [a.actorId, a.id as string]),
        );
        const tables = remapSeed(seed.tables, identities);
        const assets = new LocalAssetFiles(
          resolve(
            process.env.WEBCG_START_SEED_ASSET_ROOT ?? join(local, "assets"),
          ),
        );
        for (const content of files.values()) await assets.put(content);
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock(20261029, 7001)");
          if (!(await existingSeed(client))) {
            for (const table of seedTables) {
              let rows: SeedRow[] = tables[table];
              // Break the program -> release -> design cycle without disabling constraints.
              if (table === "programs")
                rows = rows.map((r) => ({
                  ...r,
                  default_design_id: null,
                  default_design_revision: null,
                }));
              if (table === "program_designs")
                rows = rows.map((r) => ({ ...r, published_revision: null }));
              if (!rows.length) continue;
              const columns = Object.keys(rows[0] as SeedRow)
                .map((name) => `"${name}"`)
                .join(",");
              await client.query(
                `INSERT INTO v2_authoring.${table} (${columns}) SELECT ${columns} FROM jsonb_populate_recordset(NULL::v2_authoring.${table},$1::jsonb)`,
                [JSON.stringify(rows)],
              );
            }
            for (const r of tables.program_designs)
              await client.query(
                "UPDATE v2_authoring.program_designs SET published_revision=$4 WHERE workspace_id=$1 AND program_id=$2 AND id=$3",
                [r.workspace_id, r.program_id, r.id, r.published_revision],
              );
            for (const r of tables.programs)
              await client.query(
                "UPDATE v2_authoring.programs SET default_design_id=$3, default_design_revision=$4 WHERE workspace_id=$1 AND id=$2",
                [
                  r.workspace_id,
                  r.id,
                  r.default_design_id,
                  r.default_design_revision,
                ],
              );
            for (const id of ids)
              await client.query(
                "INSERT INTO v2_authoring.operations(workspace_id,actor_id,action,key,request_hash,result) VALUES($1,'system:start-seed','workspace.seed',$2,$3,$4::jsonb)",
                [id, seed.id, hash, JSON.stringify({ seedId: seed.id })],
              );
          }
          await client.query("COMMIT");
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
        console.info(
          `${starter} applied. Local login details: ${receiptFile} (0600)`,
        );
        console.info(JSON.stringify(summary(seed), null, 2));
      }
    }
  } finally {
    await pool.end();
  }
}
