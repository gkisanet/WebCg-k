import type { HtmlCodeLanguage } from "./html-code-tools";

/** Parse and print only. These locally bundled plugins never evaluate the source. */
export async function formatHtmlSource(
  language: HtmlCodeLanguage,
  source: string,
  cursorOffset = 0,
) {
  if (source.length > 500_000)
    throw new Error("코드가 너무 커서 자동 정렬을 완료하지 못했습니다.");
  const [prettier, html, css, babel, estree] = await Promise.all([
    import("prettier/standalone"),
    import("prettier/plugins/html"),
    import("prettier/plugins/postcss"),
    import("prettier/plugins/babel"),
    import("prettier/plugins/estree"),
  ]);
  return prettier.formatWithCursor(source, {
    parser:
      language === "html"
        ? "html"
        : language === "css"
          ? "css"
          : language === "js"
            ? "babel"
            : "json",
    plugins: [html, css, babel, estree],
    printWidth: 88,
    tabWidth: 2,
    htmlWhitespaceSensitivity: "strict",
    cursorOffset: Math.max(0, Math.min(source.length, cursorOffset)),
  });
}
