import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, rename, unlink } from "node:fs/promises";
import { join } from "node:path";
import { McpFailure } from "./errors";

const names = ["webcg-query", "webcg-author", "webcg-rehearse"] as const;

async function regularText(path: string): Promise<string | undefined> {
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > 64 * 1024)
        throw new McpFailure("unsafe_skill_file");
      return await file.readFile("utf8");
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

async function safeDirectory(path: string, required = false) {
  try {
    const stat = await lstat(path);
    if (!stat.isDirectory() || stat.isSymbolicLink())
      throw new McpFailure("unsafe_skill_directory");
  } catch (error) {
    if (!required && (error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export async function planSkills(sourceRoot: string, workspaceRoot: string) {
  await safeDirectory(workspaceRoot, true);
  for (const root of new Set([sourceRoot, workspaceRoot])) {
    await safeDirectory(join(root, ".agents"));
    await safeDirectory(join(root, ".agents/skills"));
  }
  return Promise.all(
    names.map(async (name) => {
      const sourceDirectory = join(sourceRoot, ".agents/skills", name);
      const directory = join(workspaceRoot, ".agents/skills", name);
      await safeDirectory(sourceDirectory, true);
      await safeDirectory(directory);
      const source = await regularText(join(sourceDirectory, "SKILL.md"));
      if (!source?.startsWith(`---\nname: ${name}\n`))
        throw new McpFailure("skill_bundle_missing_or_invalid");
      const path = join(directory, "SKILL.md");
      return {
        name,
        directory,
        path,
        source,
        original: await regularText(path),
      };
    }),
  );
}

/** Install bundled skills beside the client's config, with backups for local edits. */
export async function installSkills(sourceRoot: string, workspaceRoot: string) {
  const plans = await planSkills(sourceRoot, workspaceRoot);
  let changed = 0;
  for (const plan of plans) {
    if (plan.source === plan.original) continue;
    await mkdir(plan.directory, { recursive: true });
    const lockPath = join(plan.directory, "SKILL.md.webcg.lock");
    const lock = await open(lockPath, "wx", 0o600);
    const temporary = join(
      plan.directory,
      `SKILL.md.webcg.${randomUUID()}.tmp`,
    );
    try {
      if ((await regularText(plan.path)) !== plan.original)
        throw new McpFailure("skill_file_changed");
      if (plan.original !== undefined) {
        const backup = await open(
          join(plan.directory, `SKILL.md.webcg.${randomUUID()}.bak`),
          "wx",
          0o600,
        );
        try {
          await backup.writeFile(plan.original);
          await backup.sync();
        } finally {
          await backup.close();
        }
      }
      const file = await open(temporary, "wx", 0o644);
      try {
        await file.writeFile(plan.source);
        await file.sync();
      } finally {
        await file.close();
      }
      if ((await regularText(plan.path)) !== plan.original)
        throw new McpFailure("skill_file_changed");
      await rename(temporary, plan.path);
      changed++;
    } finally {
      await unlink(temporary).catch(() => undefined);
      await lock.close();
      await unlink(lockPath);
    }
  }
  return {
    count: plans.length,
    changed,
    directory: join(workspaceRoot, ".agents/skills"),
  };
}
