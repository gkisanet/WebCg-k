import { ArrowLeft } from "lucide-react";
import { tr, useLocale } from "../i18n";
import "./header-return-link.css";

const listDestinations: Record<string, string> = {
  "/graphics": "그래픽 원본 목록",
  "/html-graphics": "HTML 그래픽 목록",
  "/grids": "그리드 목록",
  "/cuesheets": "큐시트 목록",
  "/playout": "송출 프로젝트 목록",
  "/fonts": "폰트 목록",
};

export function headerReturnText(href: string, fallback: string) {
  const path = href.split(/[?#]/)[0]?.replace(/\/$/, "") ?? "";
  const list = listDestinations[path];
  return {
    label: tr(list ?? fallback),
    ariaLabel: list
      ? tr("{{value0}}으로 돌아가기", { value0: tr(list) })
      : tr(fallback),
  };
}

export function HeaderReturnLinkText({ label }: { label: string }) {
  useLocale();
  return (
    <>
      <ArrowLeft size={14} aria-hidden="true" />
      <span>{tr(label)}</span>
    </>
  );
}
