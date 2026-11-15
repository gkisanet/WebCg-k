import { spawn } from "node:child_process";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { additionalEditorFontFamilies } from "@webcg/contracts";
import { LOCAL_AUTH_ORIGIN } from "../../auth-origin";
import { bootstrapWorkspace } from "./bootstrap-workspace";
import { createPool, migrate } from "./db";
import { writeLocalLogin } from "./local-login";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const local = `${root}.local/v2/`;
const mode = process.argv[2];
if (!["prepare", "provision", "api"].includes(mode ?? ""))
  throw new Error("Usage: local prepare|provision|api");
await mkdir(local, { recursive: true, mode: 0o700 });
type Secrets = {
  marker: "webcg-v2-local-v1";
  postgres: string;
  authDb: string;
  apiDb: string;
  jwt: string;
  editor: string;
  viewer: string;
};
let secrets: Secrets;
try {
  secrets = JSON.parse(await readFile(`${local}secrets.json`, "utf8"));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT" || mode !== "prepare")
    throw new Error(
      "Run local prepare first; never replace existing secrets automatically",
    );
  secrets = {
    marker: "webcg-v2-local-v1",
    postgres: randomBytes(24).toString("hex"),
    authDb: randomBytes(24).toString("hex"),
    apiDb: randomBytes(24).toString("hex"),
    jwt: randomBytes(48).toString("hex"),
    editor: randomBytes(18).toString("base64url"),
    viewer: randomBytes(18).toString("base64url"),
  };
  await writeFile(`${local}secrets.json`, JSON.stringify(secrets, null, 2), {
    mode: 0o600,
    flag: "wx",
  });
}
if (
  secrets.marker !== "webcg-v2-local-v1" ||
  Object.values(secrets).some(
    (value) => typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value),
  )
)
  throw new Error("Invalid local secrets; refusing to continue");
function jwt(role: string) {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const value = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${value}.${createHmac("sha256", secrets.jwt).update(value).digest("base64url")}`;
}
const anon = jwt("anon");
const database = `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`;
const serverEnv = {
  WEBCG_V2_DATABASE_URL: database,
  WEBCG_V2_AUTH_URL: LOCAL_AUTH_ORIGIN,
  WEBCG_V2_AUTH_PUBLIC_KEY: anon,
  WEBCG_V2_ALLOW_LOCAL_AUTH: "1",
  WEBCG_V2_API_PORT: "4280",
  WEBCG_V2_ASSET_ROOT: `${local}assets`,
};
async function managedFile(path: string, content: string) {
  try {
    const previous = await readFile(path, "utf8");
    if (previous !== content)
      throw new Error("Existing configuration differs; refusing to overwrite");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writeFile(path, content, { flag: "wx", mode: 0o600 });
  }
}
/** The approved-font allowlist grows over time: bundled entries are appended by key and
 *  any operator-added or operator-edited entry is preserved exactly as it is. */
async function managedCatalog(path: string, entries: { key: string }[]) {
  let existing: unknown;
  try {
    existing = JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    await writeFile(path, `${JSON.stringify(entries, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    return;
  }
  if (!Array.isArray(existing))
    throw new Error("Existing font catalog is not a list; refusing to replace");
  const known = new Set(
    existing.map((entry: { key?: unknown }) => entry?.key).filter(Boolean),
  );
  const added = entries.filter((entry) => !known.has(entry.key));
  if (!added.length) return;
  await writeFile(
    path,
    `${JSON.stringify([...existing, ...added], null, 2)}\n`,
    { mode: 0o600 },
  );
  console.info(
    `Appended ${added.length} bundled font(s) to the local approved-font catalog; existing entries preserved.`,
  );
}
// Bundled OFL 1.1 fonts only; workspace registration still requires font.register.
// The noonnu.cc entries are the fonts whose license allows commercial use,
// modification and redistribution. Never add a font with narrower terms here.
const bundledFonts = [
  ...additionalEditorFontFamilies.map((family) => ({
    directory: `${root}infra/v2-dev/fonts/`,
    license: `infra/v2-dev/fonts/${family.file}-LICENSE.txt`,
    source: family.source,
    faces: family.faces.map(
      (face) =>
        [
          `${family.id}-${face.weight}`,
          `${family.name} ${face.weight}`,
          face.weight,
          `${face.file}.woff2`,
        ] as const,
    ),
  })),
  {
    directory: `${root}tests/v2/fixtures/assets/`,
    license: "tests/v2/fixtures/assets/SUIT-LICENSE.txt",
    source: "https://github.com/sun-typeface/SUIT",
    faces: [
      ["suit-regular", "SUIT Regular", 400, "SUIT-Regular.woff2"],
      ["suit-bold", "SUIT Bold", 700, "SUIT-Bold.woff2"],
    ],
  },
  {
    directory: `${root}infra/v2-dev/fonts/`,
    license: "infra/v2-dev/fonts/Pretendard-LICENSE.txt",
    source: "https://github.com/orioncactus/pretendard",
    faces: [
      [
        "pretendard-regular",
        "Pretendard Regular",
        400,
        "Pretendard-Regular.woff2",
      ],
      [
        "pretendard-medium",
        "Pretendard Medium",
        500,
        "Pretendard-Medium.woff2",
      ],
      ["pretendard-bold", "Pretendard Bold", 700, "Pretendard-Bold.woff2"],
    ],
  },
  {
    directory: `${root}infra/v2-dev/fonts/`,
    license: "infra/v2-dev/fonts/BlackHanSans-LICENSE.txt",
    source: "https://fonts.google.com/specimen/Black+Han+Sans",
    faces: [
      [
        "black-han-sans-regular",
        "검은고딕 Regular",
        400,
        "BlackHanSans-Regular.woff2",
      ],
    ],
  },
  {
    directory: `${root}infra/v2-dev/fonts/`,
    license: "infra/v2-dev/fonts/GowunBatang-LICENSE.txt",
    source: "https://fonts.google.com/specimen/Gowun+Batang",
    faces: [
      [
        "gowun-batang-regular",
        "고운바탕 Regular",
        400,
        "GowunBatang-Regular.woff2",
      ],
      ["gowun-batang-bold", "고운바탕 Bold", 700, "GowunBatang-Bold.woff2"],
    ],
  },
  {
    directory: `${root}infra/v2-dev/fonts/`,
    license: "infra/v2-dev/fonts/DoHyeon-LICENSE.txt",
    source: "https://fonts.google.com/specimen/Do+Hyeon",
    faces: [["do-hyeon-regular", "도현 Regular", 400, "DoHyeon-Regular.woff2"]],
  },
] as const;
const catalogPath = `${local}registered-fonts.json`;
if (mode === "prepare" || mode === "api") {
  const entries = await Promise.all(
    bundledFonts
      .flatMap((family) =>
        family.faces.map(([key, name, weight, file]) => ({
          key,
          name,
          weight,
          style: "normal" as const,
          license: `SIL Open Font License 1.1 (${family.license})`,
          source: family.source,
          file: `${family.directory}${file}`,
        })),
      )
      .map(async (entry) => ({
        ...entry,
        sha256: createHash("sha256")
          .update(await readFile(entry.file))
          .digest("hex"),
      })),
  );
  await managedCatalog(catalogPath, entries);
}
if (mode === "prepare") {
  await managedFile(
    `${local}compose.env`,
    `V2_POSTGRES_PASSWORD=${secrets.postgres}\nV2_AUTH_DB_PASSWORD=${secrets.authDb}\nV2_API_DB_PASSWORD=${secrets.apiDb}\nV2_JWT_SECRET=${secrets.jwt}\n`,
  );
  await managedFile(
    `${local}server.env`,
    `${Object.entries(serverEnv)
      .map(([key, value]) => `${key}=${value}`)
      .join("\n")}\n`,
  );
  await managedFile(
    `${root}apps/studio/.env.local`,
    `# Managed isolated WebCG-K v2 local development. Public browser values only.\nVITE_WEBCG_V2_AUTH_URL=${LOCAL_AUTH_ORIGIN}\nVITE_WEBCG_V2_AUTH_PUBLIC_KEY=${anon}\nVITE_WEBCG_V2_ALLOW_LOCAL_AUTH=1\nWEBCG_V2_API_PROXY=http://127.0.0.1:4280\n`,
  );
  await writeLocalLogin(local, secrets);
  await mkdir(serverEnv.WEBCG_V2_ASSET_ROOT, { recursive: true, mode: 0o700 });
  console.info(
    "Isolated local configuration prepared; credentials only in .local/v2/login.txt (0600). Login guide refreshed; existing service configurations and passwords preserved.",
  );
}
if (mode === "api") {
  const child = spawn(
    process.execPath,
    ["--import", "tsx", fileURLToPath(new URL("./server.ts", import.meta.url))],
    {
      env: {
        ...process.env,
        ...serverEnv,
        WEBCG_V2_API_PORT:
          process.env.WEBCG_V2_API_PORT ?? serverEnv.WEBCG_V2_API_PORT,
        WEBCG_V2_FONT_CATALOG: catalogPath,
        WEBCG_V2_PUBLIC_RENDERER_URL:
          process.env.WEBCG_V2_PUBLIC_RENDERER_URL ??
          (process.env.WEBCG_V2_SERVE_STUDIO === "1"
            ? `http://127.0.0.1:${process.env.WEBCG_V2_API_PORT ?? serverEnv.WEBCG_V2_API_PORT}/`
            : "http://127.0.0.1:5277/"),
      },
      stdio: "inherit",
    },
  );
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, () => child.kill(signal));
  child.on("exit", (code) => {
    process.exitCode = code ?? 1;
  });
}
if (mode === "provision") {
  const headers = {
    Authorization: `Bearer ${jwt("service_role")}`,
    apikey: anon,
    "content-type": "application/json",
  };
  const users: { id: string; email: string }[] = [];
  for (let page = 1; ; page++) {
    const listing = await fetch(
      `${LOCAL_AUTH_ORIGIN}/auth/v1/admin/users?page=${page}&per_page=100`,
      { headers, redirect: "error", signal: AbortSignal.timeout(10000) },
    );
    if (!listing.ok)
      throw new Error("Local Auth admin unavailable; no external fallback");
    const batch = (
      (await listing.json()) as { users: { id: string; email: string }[] }
    ).users;
    users.push(...batch);
    if (
      batch.length < 100 ||
      ["editor@webcg.local", "viewer@webcg.local"].every((email) =>
        users.some((user) => user.email === email),
      )
    )
      break;
  }
  const ids: string[] = [];
  for (const [email, password] of [
    ["editor@webcg.local", secrets.editor],
    ["viewer@webcg.local", secrets.viewer],
  ]) {
    let id = users.find((user) => user.email === email)?.id;
    if (!id) {
      const response = await fetch(`${LOCAL_AUTH_ORIGIN}/auth/v1/admin/users`, {
        method: "POST",
        headers,
        body: JSON.stringify({ email, password, email_confirm: true }),
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok)
        throw new Error(
          "Local development account creation failed; no password reset attempted",
        );
      id = ((await response.json()) as { id: string }).id;
    }
    if (!id) throw new Error("Missing local actor identity");
    ids.push(id);
  }
  const pool = createPool(database);
  try {
    await migrate(pool);
    const workspaceId = "webcg-v2-local";
    const existing = await pool.query(
      "SELECT 1 FROM v2_authoring.workspaces WHERE id=$1",
      [workspaceId],
    );
    if (!existing.rowCount) {
      await bootstrapWorkspace(
        pool,
        {
          workspaceId,
          actorId: ids[0],
          capabilities: [
            "draft.read",
            "draft.edit",
            "graphic.publish",
            "cuesheet.edit",
            "asset.use",
            "asset.upload",
            "font.register",
          ],
        },
        [
          {
            workspaceId,
            actorId: ids[1],
            capabilities: ["draft.read", "asset.use"],
          },
        ],
      );
      console.info("Local development editor/viewer and workspace created.");
    } else {
      // Additive only: a capability introduced after this workspace was created would
      // otherwise be unreachable without resetting existing memberships. Appending one
      // at a time keeps the existing grants and their order untouched.
      let granted = 0;
      for (const capability of ["graphic.publish", "cuesheet.edit"]) {
        const result = await pool.query(
          `UPDATE v2_authoring.memberships
           SET capabilities = array_append(capabilities, $3)
           WHERE workspace_id = $1 AND actor_id = $2
           AND capabilities @> ARRAY['draft.edit']
           AND NOT capabilities @> ARRAY[$3]`,
          [workspaceId, ids[0], capability],
        );
        granted += result.rowCount ?? 0;
      }
      console.info(
        granted
          ? `Existing local workspace preserved; added ${granted} missing capability grant(s) to the editing account.`
          : "Existing local workspace preserved; no grants or passwords overwritten.",
      );
    }
  } finally {
    await pool.end();
  }
}
