import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { failureCode } from "./errors";
import { installSkills, planSkills } from "./skill-setup";

try {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
  const [workspace, check, ...extra] = process.argv.slice(2);
  if (
    !workspace ||
    (check !== undefined && check !== "--check") ||
    extra.length
  )
    throw new Error("invalid_arguments");
  const workspaceRoot = resolve(workspace);
  const result =
    check === "--check"
      ? { count: (await planSkills(root, workspaceRoot)).length }
      : await installSkills(root, workspaceRoot);
  process.stdout.write(`${JSON.stringify(result)}\n`);
} catch (error) {
  process.stderr.write(`webcg skills: ${failureCode(error)}\n`);
  process.exitCode = 1;
}
