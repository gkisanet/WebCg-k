import { execFileSync } from "node:child_process";
import { readFile, lstat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const gitRoot = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd: root, encoding: "utf8" }).trim();
if (resolve(root) !== resolve(gitRoot)) throw Error("Run inside the independent WebCg-k repository");
const paths = [...new Set(execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean))];
const failures = [];
const secretPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bAKIA[A-Z0-9]{16}\b/,
  /\bsk-(?:proj-|or-v1-)?[A-Za-z0-9_-]{32,}\b/,
  /\beyJ[A-Za-z0-9_-]{25,}\.[A-Za-z0-9_-]{25,}\.[A-Za-z0-9_-]{15,}/,
];
for (const path of paths) {
  const file = join(root, path);
  if (/^(?:FinalDoc|archive|\.local|\.codex|\.claude|node_modules)\//.test(path) ||
      /^infra\/start-seed/.test(path) && !/^infra\/start-seed\/(?:seed\.json|manifest\.json|fonts\.json|README\.md|assets\/[a-f0-9]{64})$/.test(path) ||
      /(?:^|\/)(?:node_modules|dist|coverage|test-results|playwright-report)\//.test(path) ||
      /(?:^|\/)\.env(?:$|\.)/.test(path) && !path.endsWith(".env.example") ||
      /(?:^|\/)(?:secrets\.json|login\.txt|mcp_config\.json)$/.test(path) ||
      /\.(?:key|pem|p12|pfx|db(?:-.*)?|sqlite(?:-.*)?|dump|backup)$/.test(path)) {
    failures.push(`${path}: private/generated file is publishable`);
  }
  const info = await lstat(file);
  if (info.isSymbolicLink()) { failures.push(`${path}: source symlink`); continue; }
  const data = await readFile(file);
  if (data.includes(0)) continue;
  const text = data.toString("utf8");
  if (secretPatterns.some(pattern => pattern.test(text))) failures.push(`${path}: possible credential (value omitted)`);
  if (path !== "scripts/check-public.mjs" && /(?:\/home\/genk\/|2026\.WebCg-K|WebCG-K Internal Use License)/.test(text)) failures.push(`${path}: private checkout or superseded license reference`);
  if (path.endsWith(".md")) {
    for (const match of text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)\)/g)) {
      const link = match[1].split("#")[0];
      if (!link || /^[a-z]+:|^\/|^#/.test(link)) continue;
      try { await lstat(resolve(dirname(file), decodeURIComponent(link))); }
      catch { failures.push(`${path}: missing local link ${link}`); }
    }
  }
}
for (const path of ["package.json", "apps/api/package.json", "apps/studio/package.json", "apps/renderer/package.json", "apps/output-client/package.json", "apps/mcp/package.json", "packages/scene/package.json", "packages/contracts/package.json"]) {
  if (JSON.parse(await readFile(join(root, path), "utf8")).license !== "Apache-2.0") failures.push(`${path}: missing Apache-2.0 license`);
}
for (const path of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"]) {
  try { await lstat(join(root, path)); } catch { failures.push(`${path}: missing`); }
}
if (failures.length) { console.error(failures.join("\n")); process.exitCode = 1; }
else console.info(`Public source checks passed: ${paths.length} files (Git publishable files; ignored local runtime data excluded).`);
