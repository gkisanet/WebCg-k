import { createInterface } from "node:readline/promises";
import { configFromEnvironment } from "./config";
import { failureCode, McpFailure } from "./errors";
import { login } from "./login";

async function passwordPrompt() {
  if (!process.stdin.isTTY)
    throw new McpFailure("interactive_terminal_required");
  process.stderr.write("WebCG 비밀번호: ");
  process.stdin.setRawMode(true);
  process.stdin.resume();
  return new Promise<string>((resolve, reject) => {
    let value = "";
    const finish = () => {
      process.stdin.off("data", onData);
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stderr.write("\n");
    };
    const onData = (chunk: Buffer) => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\u0003" || char === "\u0004") {
          finish();
          reject(new McpFailure("cancelled"));
          return;
        }
        if (char === "\r" || char === "\n") {
          finish();
          resolve(value);
          return;
        }
        if (char === "\u007f" || char === "\b")
          value = Array.from(value).slice(0, -1).join("");
        else if (char >= " " && value.length < 4096) value += char;
      }
    };
    process.stdin.on("data", onData);
  });
}

try {
  const config = configFromEnvironment();
  if (!process.stdin.isTTY)
    throw new McpFailure("interactive_terminal_required");
  const terminal = createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  const email = await terminal.question("WebCG 이메일: ");
  terminal.close();
  const password = await passwordPrompt();
  await login(config, {
    authOrigin: process.env.WEBCG_MCP_AUTH_ORIGIN ?? "",
    publicKey: process.env.WEBCG_MCP_AUTH_PUBLIC_KEY ?? "",
    email,
    password,
  });
  process.stderr.write(
    "로그인 완료. 다른 계정으로 바꿨다면 MCP 서버를 재시작하세요.\n",
  );
} catch (error) {
  process.stderr.write(`webcg: ${failureCode(error)}\n`);
  process.exitCode = 1;
}
