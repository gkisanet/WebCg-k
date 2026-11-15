import {
  type AiCommand,
  aiCommandSchema,
  aiSettingsEnvelopeSchema,
} from "@webcg/contracts";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";

/** Validate before transport; never surface Zod issues containing secret inputs. */
export async function saveAiSettings(
  api: Pick<GraphicApi, "json">,
  revision: number,
  command: AiCommand,
) {
  const checked = aiCommandSchema.safeParse(command);
  if (!checked.success) {
    const path = checked.error.issues[0]?.path;
    if (command.type === "save-key" && path?.includes("secret"))
      throw Error(
        "API 키는 공백 없이 8~4096자로 입력하세요. 앞뒤 공백도 확인하세요.",
      );
    if (path?.includes("name"))
      throw Error(
        `${command.type === "save-key" ? "키" : "모델"} 이름을 입력하세요. 공백만 입력할 수는 없습니다.`,
      );
    if (path?.includes("provider"))
      throw Error("제공사를 목록에서 선택하세요.");
    throw Error(
      "입력한 설정 항목을 확인하세요. 저장 요청은 전송하지 않았습니다.",
    );
  }
  let result: unknown;
  try {
    result = await api.json("/ai/settings", "POST", {
      revision,
      command: checked.data,
    });
  } catch (error) {
    if (error instanceof RequestError && error.status === 409)
      throw Error(
        "다른 화면에서 설정이 변경되었습니다. 최신 설정을 불러와 다시 검토하세요.",
      );
    if (error instanceof RequestError && error.status === 400)
      throw Error(
        "설정 항목을 확인하세요. 연결 중인 모델·키는 삭제할 수 없으며, 기본 모델은 필요한 능력을 갖춘 허용 모델이어야 합니다.",
      );
    if (error instanceof RequestError && error.status >= 500)
      throw Error(
        "AI 설정 저장 중 서버 오류가 발생했습니다. 현재 입력을 유지하고 다시 시도하세요.",
      );
    throw Error(messageFor(error));
  }
  const saved = aiSettingsEnvelopeSchema.safeParse(result);
  if (!saved.success)
    throw Error(
      "서버의 저장 응답을 확인하지 못했습니다. 새로고침으로 등록 상태를 확인한 뒤 다시 저장하세요.",
    );
  return saved.data;
}
