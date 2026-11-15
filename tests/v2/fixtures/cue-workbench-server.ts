/** Test entry only: real Auth, storage and routes with a controlled AI provider.
 * Production server.ts cannot select or import this gateway. */
import { createApi } from "../../../apps/api/src/app";
import { LocalAssetFiles } from "../../../apps/api/src/asset-files";
import { supabaseAuthentication } from "../../../apps/api/src/auth";
import type { CueAiGateway } from "../../../apps/api/src/cuesheet-ai";
import { createPool } from "../../../apps/api/src/db";
import { chromiumHtmlValidator } from "../../../apps/api/src/html-validation-renderer";
import { RegisteredFonts } from "../../../apps/api/src/registered-fonts";
import { ThumbnailCache } from "../../../apps/api/src/thumbnail-cache";
import { chromiumThumbnailRenderer } from "../../../apps/api/src/thumbnail-renderer";
import { fixtureDatabaseUrl } from "../api/fixture-db";

function required(name: string) {
  const value = process.env[name];
  if (!value) throw Error(`Fixture needs ${name}`);
  return value;
}
const database = required("WEBCG_V2_DATABASE_URL");
if (
  process.env.WEBCG_CUE_WORKBENCH_FIXTURE !== "1" ||
  (process.env.WEBCG_V2_TEST_DATABASE_URL
    ? database !== fixtureDatabaseUrl()
    : new URL(database).host !== "127.0.0.1:56442")
)
  throw Error("Refusing non-local fixture server");
const cueAi: CueAiGateway = {
  config: () => [
    { id: "glm-openrouter", label: "로컬 검증용 AI", configured: true },
  ],
  async generate(input, signal, _max, reportUsage) {
    signal.throwIfAborted();
    const request = JSON.parse(input.messages[1]?.content ?? "{}");
    const proposal =
      input.schemaName === "broadcast_proofread"
        ? {
            requestId: request.requestId,
            changes: request.texts
              .filter((text: { text: string }) => text.text.includes("뵈요"))
              .map((text: { id: string; text: string }) => ({
                id: text.id,
                before: text.text,
                after: text.text.replaceAll("뵈요", "봬요"),
                reason: "맞춤법 검증 예시",
              })),
          }
        : {
            requestId: request.requestId,
            title: "AI 원고 검토 큐시트",
            sections: [
              {
                id: "fixture-news",
                title: "원고 기사",
                notes: "생성 근거 확인",
                items: request.templates.map(
                  (
                    template: {
                      id: string;
                      fields: { id: string; maxLength: number }[];
                    },
                    index: number,
                  ) => ({
                    id: `fixture-item-${index + 1}`,
                    parentId: null,
                    templateId: template.id,
                    inputs: [
                      {
                        fieldId: template.fields[0]?.id,
                        text: request.source.slice(
                          0,
                          template.fields[0]?.maxLength ?? 10000,
                        ),
                      },
                    ],
                    sourceQuote: request.source.slice(0, 1000),
                  }),
                ),
              },
            ],
          };
    const usage = { inputTokens: 100, outputTokens: 50, costUsd: 0 };
    reportUsage?.(usage);
    return { proposal, usage };
  },
};
const pool = createPool(required("WEBCG_V2_DATABASE_URL"));
const app = createApi({
  htmlValidator: chromiumHtmlValidator(
    "http://127.0.0.1:5278/html-validation.html",
  ),
  thumbnailCache: new ThumbnailCache(required("WEBCG_V2_THUMBNAIL_ROOT")),
  thumbnailRenderer: chromiumThumbnailRenderer(
    "http://127.0.0.1:5278/thumbnail-capture.html",
  ),
  pool,
  cueAi,
  authenticate: supabaseAuthentication(
    required("WEBCG_V2_AUTH_URL"),
    required("WEBCG_V2_AUTH_PUBLIC_KEY"),
    undefined,
    true,
  ),
  assetFiles: new LocalAssetFiles(required("WEBCG_V2_ASSET_ROOT")),
  registeredFonts: await RegisteredFonts.fromFile(
    required("WEBCG_V2_FONT_CATALOG"),
  ),
});
await app.listen({
  host: "127.0.0.1",
  port: Number(required("WEBCG_V2_API_PORT")),
});
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.once(signal, () => {
    void app.close().then(() => pool.end());
  });
