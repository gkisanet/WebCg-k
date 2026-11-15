import type { HtmlCodeLanguage } from "./html-code-tools";
import { formatHtmlSource } from "./html-format-core";

self.onmessage = async (
  event: MessageEvent<{
    id: number;
    language: HtmlCodeLanguage;
    source: string;
    cursor: number;
  }>,
) => {
  const { id, language, source, cursor } = event.data;
  try {
    const result = await formatHtmlSource(language, source, cursor);
    self.postMessage({ id, result });
  } catch {
    self.postMessage({
      id,
      error: "문법을 확인한 뒤 다시 정렬하세요. 입력 코드는 보존했습니다.",
    });
  }
};
