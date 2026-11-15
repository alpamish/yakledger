import en from "@/i18n/messages/en.json";
import fa from "@/i18n/messages/fa.json";

export const locales = ["en", "fa"] as const;
export type Locale = (typeof locales)[number];

export const DEFAULT_LOCALE: Locale = "en";

export const LOCALE_STORAGE_KEY = "yakledger.locale";

export const localeLabels: Record<Locale, string> = {
  en: "English",
  fa: "دری",
};

/** Locales that render right-to-left. */
export const rtlLocales: ReadonlySet<Locale> = new Set(["fa"]);

export function isLocale(value: unknown): value is Locale {
  return typeof value === "string" && (locales as readonly string[]).includes(value);
}

export const messages: Record<Locale, Record<string, unknown>> = { en, fa };

export function getMessages(locale: Locale): Record<string, unknown> {
  return messages[locale] ?? messages[DEFAULT_LOCALE];
}

export function isRtl(locale: Locale): boolean {
  return rtlLocales.has(locale);
}
