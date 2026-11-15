import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  catalogResourceSchema,
  htmlPublicationSchema,
  parseCuesheetItem,
  resolveHtmlCuesheetUsage,
} from "@webcg/contracts";
import { afterAll, expect, it } from "vitest";
import {
  readStartSeed,
  remapSeed,
  type StartSeed,
  seedDigest,
  seedTables,
} from "../../apps/api/src/start-seed-data";

const temporary: string[] = [];
afterAll(async () => {
  for (const path of temporary)
    await rm(path, { recursive: true, force: true });
});

it("restores the latest KBS-only snapshot, logo and latest three authored examples with complete assets", async () => {
  const { seed, files } = await readStartSeed("infra/start-seed");
  expect(seed.tables.workspaces.map((w) => w.name).sort()).toEqual([
    "KBS[본사]",
    "KBS[청주]",
  ]);
  expect(seed.accounts.map((a) => a.email).sort()).toEqual([
    "cj-designer@example.test",
    "reporter@example.test",
    "seoul-designer@example.test",
  ]);
  expect(seed.tables.cuesheets).toHaveLength(7);
  const expectedKeys = JSON.parse(
    await readFile("infra/start-seed/fonts.json", "utf8"),
  )
    ["KBS[본사]"].map((f: { key: string }) => f.key)
    .sort();
  expect(expectedKeys).toHaveLength(42);
  for (const workspace of seed.tables.workspaces) {
    const fonts = seed.tables.assets.filter(
      (a) => a.workspace_id === workspace.id && a.kind === "font",
    );
    expect(fonts).toHaveLength(42);
    expect(
      fonts
        .map((a) => (a.document as { registeredKey: string }).registeredKey)
        .sort(),
    ).toEqual(expectedKeys);
    expect(fonts.every((a) => a.access_scope === "workspace")).toBe(true);
  }
  expect(seed.tables.drafts).toHaveLength(25);
  expect(
    seed.tables.catalog_resources.some((r) =>
      String(r.id).startsWith("seed2-"),
    ),
  ).toBe(false);
  expect(files.size).toBe(87);
  expect(
    seed.tables.catalog_resources.some(
      (r) => r.id === "news7-html-true3d-20261029",
    ),
  ).toBe(true);
  for (const row of seed.tables.catalog_resources)
    catalogResourceSchema.parse(row.document);
  for (const row of seed.tables.html_catalog_publications)
    htmlPublicationSchema.parse(row.document);
  for (const row of seed.tables.cuesheet_items) {
    const item = parseCuesheetItem(row.document);
    if ("kind" in item && item.kind === "html") {
      const publication = seed.tables.html_catalog_publications.find(
        (p) =>
          p.workspace_id === item.workspaceId &&
          p.id === item.ref.id &&
          Number(p.revision) === item.ref.revision,
      );
      expect(publication).toBeDefined();
      resolveHtmlCuesheetUsage(publication?.document, item);
    }
  }
  const manifest = JSON.parse(
    await readFile("infra/start-seed/manifest.json", "utf8"),
  );
  for (const entry of manifest.examples) {
    const source = await readFile(entry.source);
    expect(seedDigest(source)).toBe(entry.sha256);
    const publication = seed.tables.html_catalog_publications.find(
      (p) =>
        p.id === entry.id && Number(p.revision) === entry.publicationRevision,
    );
    const published = htmlPublicationSchema.parse(
      publication?.document,
    ).document;
    const document = JSON.parse(source.toString());
    for (const key of [
      "html",
      "css",
      "js",
      "fields",
      "values",
      "steps",
    ] as const)
      expect(published[key]).toEqual(document[key]);
    expect(published.revision).toBe(entry.version);
  }
  expect(JSON.stringify(seed.accounts)).not.toMatch(
    /password|access_token|refresh_token/,
  );
  for (const forbidden of ["ai_settings", "playout_sessions", "output_clients"])
    expect(seedTables).not.toContain(forbidden);
});

it("remaps owner references and nested asset paths while retaining timestamp values", () => {
  const source = "00000000-0000-4000-8000-000000000001";
  const target = "11111111-1111-4111-8111-111111111111";
  expect(
    remapSeed(
      {
        owner: source,
        url: `/actors/${source}/image`,
        at: new Date("2026-11-15T00:00:00Z"),
      },
      new Map([[source, target]]),
    ),
  ).toEqual({
    owner: target,
    url: `/actors/${target}/image`,
    at: "2026-11-15T00:00:00.000Z",
  });
});

it("refuses damaged assets, foreign workspace rows and unsafe SQL column names before restoration", async () => {
  const directory = await mkdtemp(join(tmpdir(), "webcg-seed-test-"));
  temporary.push(directory);
  const seed = JSON.parse(
    await readFile("infra/start-seed/seed.json", "utf8"),
  ) as StartSeed;
  const bytes = Buffer.from("sample asset");
  const sha256 = seedDigest(bytes);
  seed.files = [{ sha256, byteLength: bytes.length }];
  seed.tables.assets = [
    { workspace_id: seed.tables.workspaces[0]?.id, document: { sha256 } },
  ];
  await mkdir(join(directory, "assets"));
  const save = () =>
    writeFile(join(directory, "seed.json"), JSON.stringify(seed));
  await save();
  await expect(readStartSeed(directory)).rejects.toThrow();
  await writeFile(join(directory, "assets", sha256), "damaged");
  await expect(readStartSeed(directory)).rejects.toThrow("integrity failed");
  await writeFile(join(directory, "assets", sha256), bytes);
  await expect(readStartSeed(directory)).resolves.toHaveProperty("hash");
  seed.tables.drafts.push({ workspace_id: "foreign" });
  await save();
  await expect(readStartSeed(directory)).rejects.toThrow(
    "outside selected scope",
  );
  seed.tables.drafts.pop();
  const row = seed.tables.assets[0];
  if (!row) throw new Error("Missing fixture row");
  row['bad"column'] = "no";
  await save();
  await expect(readStartSeed(directory)).rejects.toThrow("Invalid seed column");
});
