import { randomUUID } from "node:crypto";
import { rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** The private login guide is regenerated from local secrets, never committed to Git. */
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
    "이 파일/비밀번호를 커밋하거나 외부 서비스에서 사용하지 마세요.",
    "",
  ];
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
