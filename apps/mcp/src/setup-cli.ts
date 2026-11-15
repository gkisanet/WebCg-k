import { spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { LOCAL_AUTH_ORIGIN, parseAuthOrigin } from "../../auth-origin";
import { failureCode, McpFailure } from "./errors";
import {
  activateSetupEntry,
  checkSetupConnection,
  existingEntry,
  makeSetupEntry,
  readSetupFile,
  type SetupEntry,
  saveSetupFile,
  withToolset,
} from "./setup";
import { setupOptions } from "./setup-options";
import { installSkills, planSkills } from "./skill-setup";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
let options: ReturnType<typeof setupOptions>;

function authConfig(entry: SetupEntry) {
  try {
    parseAuthOrigin(
      entry.env.WEBCG_MCP_AUTH_ORIGIN ?? "",
      entry.env.WEBCG_MCP_ALLOW_LOCAL_HTTP === "1",
    );
    if (!entry.env.WEBCG_MCP_AUTH_PUBLIC_KEY) throw new Error();
  } catch {
    throw new McpFailure("setup_auth_config_required");
  }
}

async function interactiveEntry(previous?: SetupEntry) {
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  terminal.on("SIGINT", () => {
    terminal.close();
    process.exit(130);
  });
  const ask = async (label: string, fallback = "") =>
    (
      await terminal.question(`${label}${fallback ? ` [${fallback}]` : ""}: `)
    ).trim() || fallback;
  try {
    console.error("WebCG Antigravity CLI 설정 (API/Auth는 미리 실행하세요.)");
    const apiOrigin = await ask(
      "WebCG API 주소 (기본값이며 자동 탐색하지 않음)",
      previous?.env.WEBCG_MCP_API_ORIGIN ??
        process.env.WEBCG_MCP_API_ORIGIN ??
        "http://127.0.0.1:4280",
    );
    const authOrigin = await ask(
      "WebCG Auth 주소",
      previous?.env.WEBCG_MCP_AUTH_ORIGIN ??
        process.env.WEBCG_MCP_AUTH_ORIGIN ??
        LOCAL_AUTH_ORIGIN,
    );
    const workspaceIds = await ask(
      "작업공간 ID (여러 개는 쉼표로 구분)",
      previous?.env.WEBCG_MCP_WORKSPACE_IDS ??
        process.env.WEBCG_MCP_WORKSPACE_IDS ??
        "webcg-v2-local",
    );
    const apiUrl = new URL(apiOrigin);
    const authUrl = new URL(authOrigin);
    const allowLocal =
      apiUrl.protocol === "http:" || authUrl.protocol === "http:";
    parseAuthOrigin(authOrigin, allowLocal);
    let publicKey =
      authUrl.origin === previous?.env.WEBCG_MCP_AUTH_ORIGIN
        ? (previous.env.WEBCG_MCP_AUTH_PUBLIC_KEY ?? "")
        : "";
    if (authUrl.origin === process.env.WEBCG_MCP_AUTH_ORIGIN)
      publicKey = process.env.WEBCG_MCP_AUTH_PUBLIC_KEY ?? publicKey;
    if (options.mode === "--local-dev") {
      if (
        authUrl.origin !== LOCAL_AUTH_ORIGIN ||
        !["127.0.0.1", "[::1]"].includes(apiUrl.hostname)
      )
        throw new McpFailure("local_dev_origins_required");
      try {
        const secrets = JSON.parse(
          await readFile(join(root, ".local/v2/secrets.json"), "utf8"),
        );
        if (typeof secrets.jwt !== "string" || !secrets.jwt) throw new Error();
        const encode = (value: unknown) =>
          Buffer.from(JSON.stringify(value)).toString("base64url");
        const payload = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role: "anon", exp: 2208988800 })}`;
        publicKey = `${payload}.${createHmac("sha256", secrets.jwt).update(payload).digest("base64url")}`;
        console.error("로컬 개발 Auth public key를 준비했습니다.");
      } catch {
        throw new McpFailure("local_auth_key_unavailable");
      }
    }
    if (!publicKey)
      publicKey = await ask("Auth Public Key (anon/publishable key)");
    const entry = makeSetupEntry(
      root,
      {
        WEBCG_MCP_API_ORIGIN: apiOrigin,
        WEBCG_MCP_AUTH_ORIGIN: authUrl.origin,
        WEBCG_MCP_AUTH_PUBLIC_KEY: publicKey,
        WEBCG_MCP_WORKSPACE_IDS: workspaceIds,
        WEBCG_MCP_CREDENTIAL_FILE:
          previous?.env.WEBCG_MCP_CREDENTIAL_FILE ?? options.credentialFile,
        WEBCG_MCP_ALLOW_LOCAL_HTTP: allowLocal ? "1" : "0",
      },
      previous,
    );
    authConfig(entry);
    return entry;
  } finally {
    terminal.close();
  }
}

async function loginEntry(entry: SetupEntry) {
  authConfig(entry);
  const directory = join(root, ".local/mcp");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  // The child owns the terminal password prompt. No password in argv, env or setup logs.
  await new Promise<void>((resolvePromise, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "src/login-cli.ts"],
      {
        cwd: join(root, "apps/mcp"),
        env: { ...process.env, ...entry.env },
        stdio: "inherit",
      },
    );
    child.once("error", () => reject(new McpFailure("login_process_failed")));
    child.once("exit", (code) =>
      code === 0 ? resolvePromise() : reject(new McpFailure("login_failed")),
    );
  });
}

try {
  options = setupOptions(root, process.argv.slice(2));
  const { mode, configFile, profile } = options;
  if (mode !== "--check") await planSkills(root, options.workspaceRoot);
  const snapshot = await readSetupFile(configFile);
  const previous = Object.hasOwn(snapshot.config.mcpServers ?? {}, "webcg")
    ? existingEntry(snapshot.config)
    : undefined;
  let entry: SetupEntry;
  if (mode === "--check" || mode === "--login" || mode === "--activate") {
    if (!previous) throw new McpFailure("webcg_setup_missing_or_invalid");
    entry = previous;
  } else {
    if (!process.stdin.isTTY)
      throw new McpFailure("interactive_terminal_required");
    entry = await interactiveEntry(previous);
  }
  if (options.toolset) entry = withToolset(entry, options.toolset);
  if (mode !== "--check" && mode !== "--activate") {
    if (!process.stdin.isTTY)
      throw new McpFailure("interactive_terminal_required");
    await loginEntry(entry);
  }
  console.error("MCP 실행·도구 목록·작업공간 읽기 권한 확인 중 (최대 30초)…");
  const checked = await checkSetupConnection(entry);
  console.error(
    `확인 완료: 도구 ${checked.toolCount}개, 작업공간 ${checked.workspaceCount}개 접근 성공.`,
  );
  if (
    mode === "setup" ||
    mode === "--local-dev" ||
    (mode === "--login" && options.toolset)
  ) {
    const backup = await saveSetupFile(configFile, snapshot, entry);
    console.error(`프로젝트 설정 저장 완료: ${configFile}`);
    if (backup) console.error(`이전 설정 백업: ${backup}`);
  }
  if (mode === "--activate") {
    const projectFile = join(options.workspaceRoot, ".agents/mcp_config.json");
    const projectSnapshot = await readSetupFile(projectFile);
    const projectEntry = Object.hasOwn(
      projectSnapshot.config.mcpServers ?? {},
      "webcg",
    )
      ? existingEntry(projectSnapshot.config)
      : undefined;
    entry = activateSetupEntry(entry, projectEntry);
    await saveSetupFile(projectFile, projectSnapshot, entry);
    console.error(
      `활성 프로필: ${profile}. 기존 실행 중인 MCP는 /mcp에서 다시 불러오세요.`,
    );
  }
  if (mode !== "--check") {
    const skills = await installSkills(root, options.workspaceRoot);
    console.error(
      `WebCG 스킬 ${skills.count}개 준비 완료: ${skills.directory}`,
    );
  }
  if (profile && mode !== "--activate")
    console.error(
      `이 프로필로 전환: bash scripts/setup-mcp.sh --profile ${profile} --activate`,
    );
  if (entry.disabled === true)
    console.error(
      "안내: 기존 disabled 설정을 보존했습니다. Antigravity에서 webcg를 활성화하세요.",
    );
  console.error(
    `작업 폴더(${options.workspaceRoot})에서 agy 실행 → /mcp에서 webcg 상태·로그 확인 및 다시 불러오기.`,
  );
  console.error(
    "토큰 만료: bash scripts/setup-mcp.sh --login / 연결 검사: bash scripts/setup-mcp.sh --check",
  );
  console.error(
    "이번 검사는 stdio 연결 검사입니다. Antigravity 안에서의 최종 연결 상태는 /mcp로 확인하세요.",
  );
  console.error(
    `도구 구성: ${entry.env.WEBCG_MCP_TOOLSET ?? "full"}. 공통 WebCG 스킬은 .agents/skills/에서 자동 발견됩니다.`,
  );
} catch (error) {
  console.error(`설정/검사 실패: ${failureCode(error)}`);
  console.error(
    "기존 설정을 확인하고 API/Auth 실행 상태·주소·작업공간 권한을 점검하세요. 토큰 만료는 --login으로 복구합니다.",
  );
  console.error(
    "새 설정 저장 전 실패했다면 기존 MCP 설정은 유지됩니다. 이미 성공한 로그인은 자격 파일에 반영될 수 있습니다.",
  );
  process.exitCode = 1;
}
