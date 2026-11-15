import { randomUUID } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The private login guide is regenerated from receipts, never from new passwords. */
export async function writeLocalLogin(
  local: string,
  secrets: { editor: string; viewer: string },
) {
  const lines = [
    "WebCg-k 로컬 시연·개발 계정 — 외부 계정 아님",
    "로그인: http://127.0.0.1:5278/login/",
    "",
    "편집 계정: editor@webcg.local",
    `비밀번호: ${secrets.editor}`,
    "",
    "읽기 전용 계정: viewer@webcg.local",
    `비밀번호: ${secrets.viewer}`,
    "",
  ];
  let receipt:
    | { accounts: { id?: string; email: string; password: string }[] }
    | undefined;
  try {
    receipt = JSON.parse(
      await readFile(join(local, "start-seed-accounts.json"), "utf8"),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const descriptions: Record<string, string> = {
    "seoul-designer@example.test":
      "본사 디자이너 · KBS[본사] · 로켓·화재·폭우 시연",
    "cj-designer@example.test": "청주 디자이너 · KBS[청주] · 뉴스7",
    "reporter@example.test": "기자 · 본사/청주 협업",
  };
  if (receipt) {
    lines.push("통합 start-seed 시연 계정", "");
    for (const account of receipt.accounts) {
      if (!account.id) continue;
      if (
        typeof account.email !== "string" ||
        !account.email ||
        typeof account.password !== "string" ||
        !account.password
      )
        throw new Error("Incomplete local seed login receipt");
      lines.push(
        descriptions[account.email] ?? "시연 계정",
        `이메일: ${account.email}`,
        `비밀번호: ${account.password}`,
        "",
      );
    }
    lines.push(
      "시작: 본사 디자이너 → KBS[본사] → 방송 그래픽 예제 · 로켓·화재·폭우",
      "큐시트: 시작하기 · 로켓·화재·폭우",
      "",
    );
  }
  lines.push(
    "이 파일/비밀번호를 커밋하거나 외부 서비스에서 사용하지 마세요.",
    "",
  );
  const temporary = join(local, `.login-${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, lines.join("\n"), { flag: "wx", mode: 0o600 });
    await rename(temporary, join(local, "login.txt"));
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}
