import {
  canonicalJson,
  type HtmlValue,
  isHtmlImageValue,
} from "@webcg/contracts";
import { resolveHtmlImage } from "@webcg/scene/html-runtime";
import { useEffect, useState } from "react";
import { tr, useLocale } from "../../i18n";
import { useHtmlAssets } from "./HtmlAssetSource";

/** Display bytes only: the stored value always remains an immutable descriptor. */
export function HtmlAssetImage({
  value,
  alt,
}: {
  value: HtmlValue;
  alt: string;
}) {
  useLocale();
  const fetchAsset = useHtmlAssets();
  const key = canonicalJson(value);
  const [shown, setShown] = useState({
    key: "",
    source: "",
    error: "",
    fetchAsset,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: key identifies the complete immutable value.
  useEffect(() => {
    const stop = new AbortController();
    if (!isHtmlImageValue(value)) return;
    void resolveHtmlImage(value, fetchAsset, stop.signal)
      .then((source) => {
        if (!stop.signal.aborted)
          setShown({ key, source, error: "", fetchAsset });
      })
      .catch((cause) => {
        if (!stop.signal.aborted)
          setShown({
            key,
            fetchAsset,
            source: "",
            error:
              cause instanceof Error
                ? cause.message
                : "사진을 불러오지 못했습니다.",
          });
      });
    return () => stop.abort();
  }, [key, fetchAsset]);
  const managed = isHtmlImageValue(value);
  const source = managed
    ? shown.key === key && shown.fetchAsset === fetchAsset
      ? shown.source
      : ""
    : typeof value === "string"
      ? value
      : "";
  const error =
    managed && shown.key === key && shown.fetchAsset === fetchAsset
      ? shown.error
      : "";
  return (
    <>
      {source ? (
        <img src={source} alt={alt} />
      ) : (
        <span role={managed && !error ? "status" : undefined}>
          {error
            ? tr("사진을 표시할 수 없습니다.")
            : managed
              ? tr("사진 준비 중…")
              : tr("사진 없음")}
        </span>
      )}
      {error && <p role="alert">{tr(error)}</p>}
    </>
  );
}
