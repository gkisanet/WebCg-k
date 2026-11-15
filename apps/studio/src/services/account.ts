import type { StudioSession } from "./session";
export class AccountError extends Error {
  constructor(
    public code: string,
    public uncertain = false,
  ) {
    super(code);
  }
}
/** Each command belongs to a verified actor, including responses received after account switching. */
export async function accountRequest<T>(
  session: StudioSession,
  owner: string,
  path: string,
  body?: unknown,
  key?: string,
): Promise<T> {
  const valid = () =>
    session.snapshot().ownerId === owner &&
    session.snapshot().phase === "ready";
  if (!valid()) throw new AccountError("session", true);
  const token = await session.accessToken();
  if (!token || !valid()) throw new AccountError("session", true);
  let response: Response;
  try {
    response = await fetch(`/api/v2${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: "omit",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new AccountError("connection", true);
  }
  if (!valid()) throw new AccountError("session", true);
  if (response.status === 401) {
    session.lock(token);
    throw new AccountError(valid() ? "connection" : "session", true);
  }
  if (!response.ok) {
    const json = await response.json().catch(() => ({}));
    throw new AccountError(
      json.error?.code ?? "connection",
      response.status >= 500,
    );
  }
  const result = await response.json();
  if (!valid()) throw new AccountError("session", true);
  return result as T;
}
export const accountMessage = (error: unknown) => {
  const code = error instanceof AccountError ? error.code : "connection";
  return (
    (
      {
        session: "같은 계정으로 다시 로그인한 뒤 기존 요청을 확인해 주세요.",
        invitation_unavailable:
          "사용했거나 만료·취소된 초대 코드입니다. 새 초대를 받아 주세요.",
        already_exists:
          "이미 참여한 공간이거나 사용 중인 초대입니다. 작업공간을 다시 확인해 주세요.",
        forbidden: "이 작업에 필요한 공간 관리 권한이 없습니다.",
        resource_in_use:
          "소유 공간을 인계하거나 진행 중인 송출·조작권을 정리한 뒤 다시 확인해 주세요.",
        revision_conflict:
          "다른 창에서 직종을 변경했습니다. 새로 확인한 직종을 기준으로 다시 선택해 주세요.",
        invalid_request: "입력한 내용과 초대 코드 형식을 확인해 주세요.",
      } as Record<string, string>
    )[code] ??
    "결과를 확인하지 못했습니다. 기존 요청 확인으로 같은 작업을 안전하게 다시 확인할 수 있습니다."
  );
};
