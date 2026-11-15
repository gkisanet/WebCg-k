import { createInstance } from "i18next";
import { useSyncExternalStore } from "react";

export type Locale = "ko" | "en";
export const localeStorageKey = "webcg:locale:v1";
const instance = createInstance();
void instance.init({
  lng: "ko",
  fallbackLng: false,
  supportedLngs: ["ko", "en"],
  resources: { ko: { translation: {} } },
  keySeparator: false,
  nsSeparator: false,
  initAsync: false,
  interpolation: { escapeValue: false, skipOnVariables: true },
  returnEmptyString: false,
});

let english: Promise<void> | undefined;
let request = 0;
let initialized = false;
let englishMessages: Record<string, string> = {};
let messageTemplates: Array<{
  pattern: RegExp;
  source: string;
  names: string[];
}> = [];
const dynamicMessages = new Map<string, string>();

function prepareMessageTemplates(messages: Record<string, string>) {
  englishMessages = messages;
  messageTemplates = Object.keys(messages)
    .flatMap((source) => {
      const parts = source.split(/\{\{(value\d+)\}\}/);
      const names = parts.filter((_, index) => index % 2 === 1);
      const literals = parts.filter((_, index) => index % 2 === 0).join("");
      if (
        !names.length ||
        names.length > 4 ||
        literals.trim().length < 4 ||
        !/[가-힣]/.test(literals) ||
        /\}\}\s*\{\{/.test(source)
      )
        return [];
      const expression = parts
        .map((part, index) =>
          index % 2 === 1
            ? "([\\s\\S]*?)"
            : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
        )
        .join("");
      return [{ pattern: new RegExp(`^${expression}$`), source, names }];
    })
    .sort((a, b) => b.source.length - a.source.length);
}

function translate(
  locale: Locale,
  source: string,
  values?: Record<string, unknown>,
): string {
  if (!source) return source;
  // Notices may contain a revision/count already interpolated by an API adapter.
  // Match only explicit UI messages; document text never enters this function.
  if (
    locale === "en" &&
    !values &&
    !Object.hasOwn(englishMessages, source) &&
    /[가-힣]/.test(source) &&
    source.length <= 1024
  ) {
    const cached = dynamicMessages.get(source);
    if (cached) return cached;
    for (const template of messageTemplates) {
      const match = template.pattern.exec(source);
      if (!match) continue;
      const result = instance.t(template.source, {
        lng: locale,
        defaultValue: template.source,
        ...Object.fromEntries(
          template.names.map((name, index) => [name, match[index + 1]]),
        ),
      });
      if (dynamicMessages.size >= 128) dynamicMessages.clear();
      dynamicMessages.set(source, result);
      return result;
    }
  }
  return instance.t(source, { ...values, lng: locale, defaultValue: source });
}

export function getLocale(): Locale {
  return instance.language === "en" ? "en" : "ko";
}

/** Source strings stay stable in storage, contracts, graphics and comparisons.
 * Only explicit UI presentation sites call this function. */
export function tr(source: string, values?: Record<string, unknown>): string {
  return translate(getLocale(), source, values);
}

function subscribe(listener: () => void) {
  instance.on("languageChanged", listener);
  return () => instance.off("languageChanged", listener);
}

/** Subscribe a component without replacing its tree, editor or output session. */
export function useLocale(): Locale {
  return useSyncExternalStore(subscribe, getLocale, () => "ko");
}

const translators = {
  ko: (source: string, values?: Record<string, unknown>): string =>
    translate("ko", source, values),
  en: (source: string, values?: Record<string, unknown>): string =>
    translate("en", source, values),
};

/** A stable translator per locale for memoized UI labels. */
export function useTranslator(): typeof tr {
  return translators[useLocale()];
}

export function formatLocale(): "ko-KR" | "en-US" {
  return getLocale() === "en" ? "en-US" : "ko-KR";
}

export async function setLocale(
  locale: Locale,
  persist = true,
): Promise<{ saved: boolean }> {
  const current = ++request;
  if (locale === "en") {
    english ??= fetch(new URL("./en.json", import.meta.url))
      .then(async (response) => {
        if (!response.ok) throw new Error("translation_load_failed");
        const value: unknown = await response.json();
        if (
          !value ||
          typeof value !== "object" ||
          Array.isArray(value) ||
          !Object.values(value).every((message) => typeof message === "string")
        )
          throw new Error("translation_catalog_invalid");
        const messages = value as Record<string, string>;
        instance.addResourceBundle("en", "translation", messages);
        prepareMessageTemplates(messages);
      })
      .catch((error: unknown) => {
        english = undefined;
        throw error;
      });
    await english;
  }
  if (current !== request) return { saved: false };
  if (typeof document !== "undefined") document.documentElement.lang = locale;
  await instance.changeLanguage(locale);
  let saved = true;
  if (persist && typeof window !== "undefined") {
    try {
      window.localStorage.setItem(localeStorageKey, locale);
    } catch {
      saved = false;
    }
  }
  return { saved };
}

export async function initializeLocale(): Promise<void> {
  if (initialized) return;
  initialized = true;
  let stored: string | null = null;
  try {
    stored = window.localStorage.getItem(localeStorageKey);
  } catch {
    // Restricted storage must never block entry or the language selector.
  }
  try {
    await setLocale(stored === "en" ? "en" : "ko", false);
  } catch {
    await setLocale("ko", false);
  }
  window.addEventListener("storage", (event) => {
    if (
      event.key === localeStorageKey &&
      (event.newValue === "ko" || event.newValue === "en")
    )
      void setLocale(event.newValue, false).catch(() => {});
  });
}
