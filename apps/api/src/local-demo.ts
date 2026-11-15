/** Explicit operator command for the dedicated local Auth/DB only. Never resets passwords or document edits. */
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type { Capability, JobRole, WorkflowCatalog } from "@webcg/contracts";
import { bootstrapWorkspace } from "./bootstrap-workspace";
import { createPool, migrate } from "./db";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const secrets = JSON.parse(
  await readFile(`${root}.local/v2/secrets.json`, "utf8"),
);
assert.equal(secrets.marker, "webcg-v2-local-v1");
const workspace = "webcg-v2-team-demo";
const auth = "http://127.0.0.1:56441/auth/v1";
const api = `http://127.0.0.1:4280/api/v2/workspaces/${workspace}`;
const jwt = (role: string) => {
  const encode = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const value = `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ iss: "supabase", role, exp: 2208988800 })}`;
  return `${value}.${createHmac("sha256", secrets.jwt).update(value).digest("base64url")}`;
};
const headers = {
  apikey: jwt("anon"),
  authorization: `Bearer ${jwt("service_role")}`,
  "content-type": "application/json",
};
const editing: Capability[] = [
  "draft.read",
  "cuesheet.edit",
  "asset.use",
  "asset.upload",
];
const design: Capability[] = [
  ...editing,
  "draft.edit",
  "graphic.publish",
  "graphic.share",
  "graphic.fork",
  "font.register",
];
const roles: {
  key: string;
  label: string;
  jobRole: JobRole;
  capabilities: Capability[];
}[] = [
  {
    key: "reporter",
    label: "기자",
    jobRole: "reporter",
    capabilities: editing,
  },
  {
    key: "designer1",
    label: "디자이너 1",
    jobRole: "designer",
    capabilities: design,
  },
  {
    key: "designer2",
    label: "디자이너 2",
    jobRole: "designer",
    capabilities: design,
  },
  {
    key: "reviewer",
    label: "검토자",
    jobRole: "other",
    capabilities: ["draft.read", "cuesheet.edit", "asset.use"],
  },
  {
    key: "viewer",
    label: "조회 전용",
    jobRole: "other",
    capabilities: ["draft.read", "asset.use"],
  },
];
type Account = { key: string; email: string; password: string };
const file = `${root}.local/v2/demo-accounts.json`;
let accounts: Account[];
try {
  accounts = JSON.parse(await readFile(file, "utf8"));
} catch (e) {
  if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
  accounts = roles.map((r) => ({
    key: r.key,
    email: `demo-${r.key}@webcg.local`,
    password: randomBytes(18).toString("base64url"),
  }));
  await writeFile(file, JSON.stringify(accounts, null, 2), {
    mode: 0o600,
    flag: "wx",
  });
}
const users: { id: string; email: string }[] = [];
for (let page = 1; ; page++) {
  const response = await fetch(
    `${auth}/admin/users?page=${page}&per_page=100`,
    { headers, redirect: "error", signal: AbortSignal.timeout(10000) },
  );
  assert.equal(response.status, 200, "local auth unavailable");
  const batch = ((await response.json()) as { users: typeof users }).users;
  users.push(...batch);
  if (batch.length < 100) break;
}
const members = [];
const tokens = new Map<string, string>();
for (const role of roles) {
  const account = accounts.find((a) => a.key === role.key);
  assert(
    account &&
      account.email === `demo-${role.key}@webcg.local` &&
      account.password,
    "Invalid demo account configuration",
  );
  let user = users.find((u) => u.email === account.email);
  if (!user) {
    const response = await fetch(`${auth}/admin/users`, {
      method: "POST",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(10000),
      body: JSON.stringify({
        email: account.email,
        password: account.password,
        email_confirm: true,
      }),
    });
    assert.equal(response.status, 200, "demo account creation failed");
    user = (await response.json()) as { id: string; email: string };
  }
  const login = await fetch(`${auth}/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: headers.apikey, "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    body: JSON.stringify({ email: account.email, password: account.password }),
  });
  assert.equal(
    login.status,
    200,
    "Existing demo credentials differ; password was not reset",
  );
  tokens.set(
    role.key,
    ((await login.json()) as { access_token: string }).access_token,
  );
  members.push({
    workspaceId: workspace,
    actorId: user.id,
    jobRole: role.jobRole,
    capabilities: role.capabilities,
  });
}
const pool = createPool(
  `postgresql://v2_api:${secrets.apiDb}@127.0.0.1:56442/webcg_v2_dev`,
);
try {
  await migrate(pool);
  const exists = await pool.query(
    "SELECT 1 FROM v2_authoring.workspaces WHERE id=$1",
    [workspace],
  );
  if (!exists.rowCount)
    await bootstrapWorkspace(pool, members[0], members.slice(1));
  else {
    for (const member of members) {
      const result = await pool.query(
        "SELECT job_role FROM v2_authoring.memberships WHERE workspace_id=$1 AND actor_id=$2",
        [workspace, member.actorId],
      );
      assert.equal(
        result.rows[0]?.job_role,
        member.jobRole,
        "Demo membership differs; not overwritten",
      );
    }
  }
} finally {
  await pool.end();
}
async function request(
  path: string,
  method = "GET",
  body?: unknown,
  key = "demo-request-v1",
  role = "reporter",
) {
  return fetch(api + path, {
    method,
    headers: {
      authorization: `Bearer ${tokens.get(role)}`,
      "content-type": "application/json",
      "idempotency-key": key,
    },
    redirect: "error",
    signal: AbortSignal.timeout(10000),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
const cue = "/cuesheets/demo-news";
let record = await request(cue);
if (record.status === 404) {
  assert.equal(
    (
      await request(
        "/cuesheets",
        "POST",
        { id: "demo-news", title: "협업 데모 큐시트", airDate: null },
        "demo-cue-create-v1",
      )
    ).status,
    201,
  );
  record = await request(cue);
}
assert.equal(record.status, 200);
const document = (await record.json()) as {
  cuesheet: { revision: number };
  items: unknown[];
};
if (document.cuesheet.revision === 1 && document.items.length === 0) {
  assert.equal(
    (
      await request(
        cue,
        "PUT",
        {
          expectedRevision: 1,
          title: "협업 데모 큐시트",
          airDate: null,
          items: [
            {
              schemaVersion: 1,
              kind: "section",
              workspaceId: workspace,
              cuesheetId: "demo-news",
              id: "demo-section",
              revision: 1,
              title: "지역 축제 현장 리포트",
              parentId: null,
            },
          ],
        },
        "demo-cue-section-v1",
      )
    ).status,
    200,
  );
}
const catalog = await request(`${cue}/workflow`);
assert.equal(catalog.status, 200);
const section = ((await catalog.json()) as WorkflowCatalog).sections.find(
  (s) => s.sectionId === "demo-section",
);
if (section && !section.handoff) {
  assert.equal(
    (
      await request(
        `${cue}/workflow/demo-section/handoff`,
        "PUT",
        {
          action: "request",
          expectedRevision: 0,
          fingerprint: section.fingerprint,
          body: "한글 이름·직함 방송 그래픽을 준비해 주세요. 기자가 출연자 정보를 입력하고 디자이너가 자간과 색상을 마무리합니다.",
          attachments: [],
        },
        "demo-handoff-v1",
      )
    ).status,
    200,
  );
}
for (const role of roles) {
  const response = await request(
    "/handoff-notifications",
    "GET",
    undefined,
    undefined,
    role.key,
  );
  assert.equal(response.status, 200);
  const inbox = (await response.json()) as { items: unknown[] };
  if (role.jobRole !== "designer") assert.equal(inbox.items.length, 0);
}
const lines = roles.map((r) => {
  const a = accounts.find((a) => a.key === r.key);
  assert(a);
  return `${r.label}\n이메일: ${a.email}\n비밀번호: ${a.password}`;
});
await writeFile(
  `${root}.local/v2/demo-login.txt`,
  `WebCG-K 로컬 데모 계정\n로그인: http://127.0.0.1:5278/login/\n작업공간: ${workspace}\n큐시트: http://127.0.0.1:5278/cuesheets/demo-news/?workspace=${workspace}\n\n${lines.join("\n\n")}\n\n별도 브라우저 프로필로 동시 로그인하세요. 로컬 데모 전용입니다.\n`,
  { mode: 0o600 },
);
console.info(
  "Five local demo accounts ready; credentials in .local/v2/demo-login.txt (0600). Existing edits and passwords preserved.",
);
