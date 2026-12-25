/**
 * 5-language Internationalization & Help service (ja / en / zh-TW / zh-CN / ko).
 * Supports automatic browser language detection (fallback: "en"), legacy "zh" migration,
 * CodedError localization, external JSON overrides, and structured 3-page help documents.
 */

import { isCodedError } from "./codedError";
import helpEn from "./help/en.json";
import helpJa from "./help/ja.json";
import helpKo from "./help/ko.json";
import helpZhCn from "./help/zh-CN.json";
import helpZhTw from "./help/zh-TW.json";
import localeEn from "./locales/en.json";
import localeJa from "./locales/ja.json";
import localeKo from "./locales/ko.json";
import localeZhCn from "./locales/zh-CN.json";
import localeZhTw from "./locales/zh-TW.json";
import { TRANSLATION_NOTICES } from "./translationNotice";
import type {
  DataCategory,
  HelpDocId,
  HelpLocaleBundle,
  HelpPageDoc,
  LocaleCode,
  LocaleDataBundle,
  LocaleOverridePayload,
  NonJaLocaleCode,
  TranslationNoticeDoc,
} from "./types";

export * from "./codedError";
export * from "./translationNotice";
export * from "./types";

export const DEFAULT_LOCALE: LocaleCode = "ja";
export const FALLBACK_BROWSER_LOCALE: LocaleCode = "en";

export const SUPPORTED_LOCALES: Readonly<Record<LocaleCode, string>> = {
  ja: "日本語",
  en: "English",
  "zh-TW": "繁體中文",
  "zh-CN": "简体中文",
  ko: "한국어",
};

export const SUPPORTED_LOCALE_CODES: readonly LocaleCode[] = [
  "ja",
  "en",
  "zh-TW",
  "zh-CN",
  "ko",
];

export const NON_JA_LOCALE_CODES: readonly NonJaLocaleCode[] = [
  "en",
  "zh-TW",
  "zh-CN",
  "ko",
];

export function isNonJaLocale(code: unknown): code is NonJaLocaleCode {
  return code === "en" || code === "zh-TW" || code === "zh-CN" || code === "ko";
}

const RACE_GRADE_SUFFIX_RE = /（(クラシック級|シニア級)）$/;

/** Strip trailing Classic/Senior grade suffix from a race name to obtain its canonical base name. */
export function normalizeRaceBaseName(name: string): string {
  return name.trim().replace(RACE_GRADE_SUFFIX_RE, "");
}

/** Canonical lowercase URL path segment for each locale (/ja/, /en/, /zh-tw/, /zh-cn/, /ko/). */
export const LOCALE_URL_SLUGS: Readonly<Record<LocaleCode, string>> = {
  ja: "ja",
  en: "en",
  "zh-TW": "zh-tw",
  "zh-CN": "zh-cn",
  ko: "ko",
};

/** BCP-47 language tag for <html lang="..."> matching the static multilingual HTML pages. */
export const LOCALE_HTML_LANG: Readonly<Record<LocaleCode, string>> = {
  ja: "ja",
  en: "en",
  "zh-TW": "zh-Hant",
  "zh-CN": "zh-Hans",
  ko: "ko",
};

const SLUG_TO_LOCALE: Readonly<Record<string, LocaleCode>> = {
  ja: "ja",
  en: "en",
  "zh-tw": "zh-TW",
  "zh-cn": "zh-CN",
  ko: "ko",
};

function normalizeBasePath(basePath: string): string {
  if (!basePath || basePath === "." || basePath === "./") return "/";
  const withLead = basePath.startsWith("/") ? basePath : `/${basePath}`;
  return withLead.endsWith("/") ? withLead : `${withLead}/`;
}

/**
 * Extract an explicit locale from a URL pathname (e.g. "/ko/" or "/Umaffinity/zh-tw/").
 * Returns null for the root path ("/") or any non-locale segment.
 */
export function getLocaleFromPathname(
  pathname: string,
  basePath = "/",
): LocaleCode | null {
  const normBase = normalizeBasePath(basePath);
  let rest = pathname;
  if (normBase !== "/" && rest.startsWith(normBase)) {
    rest = rest.slice(normBase.length);
  } else if (rest.startsWith("/")) {
    rest = rest.slice(1);
  }
  const firstSegment = rest.split("/")[0]?.toLowerCase() ?? "";
  return SLUG_TO_LOCALE[firstSegment] ?? null;
}

/**
 * Build the canonical path for a given locale under basePath (e.g. "/ja/", "/zh-tw/").
 */
export function buildLocalePathname(
  locale: LocaleCode,
  basePath = "/",
): string {
  const normBase = normalizeBasePath(basePath);
  return `${normBase}${LOCALE_URL_SLUGS[locale]}/`;
}

export const LOCALE_BUNDLES: Readonly<Record<LocaleCode, LocaleDataBundle>> = {
  ja: localeJa as LocaleDataBundle,
  en: localeEn as LocaleDataBundle,
  "zh-TW": localeZhTw as LocaleDataBundle,
  "zh-CN": localeZhCn as LocaleDataBundle,
  ko: localeKo as LocaleDataBundle,
};

export const HELP_BUNDLES: Readonly<Record<LocaleCode, HelpLocaleBundle>> = {
  ja: helpJa as HelpLocaleBundle,
  en: helpEn as HelpLocaleBundle,
  "zh-TW": helpZhTw as HelpLocaleBundle,
  "zh-CN": helpZhCn as HelpLocaleBundle,
  ko: helpKo as HelpLocaleBundle,
};

export function isSupportedLocale(code: unknown): code is LocaleCode {
  return (
    typeof code === "string" &&
    Object.prototype.hasOwnProperty.call(SUPPORTED_LOCALES, code)
  );
}

function matchSingleLanguageTag(tag: string): LocaleCode | null {
  const norm = tag.trim().toLowerCase().replace(/_/g, "-");
  if (!norm) return null;
  if (norm === "ja" || norm.startsWith("ja-")) return "ja";
  if (norm === "ko" || norm.startsWith("ko-")) return "ko";
  if (norm === "en" || norm.startsWith("en-")) return "en";
  if (norm === "zh" || norm.startsWith("zh-")) {
    if (
      norm.includes("-tw") ||
      norm.includes("-hk") ||
      norm.includes("-mo") ||
      norm.includes("-hant")
    ) {
      return "zh-TW";
    }
    return "zh-CN";
  }
  return null;
}

function readNavigatorLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
    return navigator.languages;
  }
  if (typeof navigator.language === "string" && navigator.language) {
    return [navigator.language];
  }
  return [];
}

/**
 * Detect initial locale from browser language preferences.
 * Unsupported languages fall back to "en" (English).
 */
export function detectBrowserLocale(
  languages?: readonly string[],
): LocaleCode {
  const candidates = languages ?? readNavigatorLanguages();
  for (const tag of candidates) {
    const matched = matchSingleLanguageTag(tag);
    if (matched) return matched;
  }
  return FALLBACK_BROWSER_LOCALE;
}

/**
 * Normalize a persisted or imported locale code (migrating legacy "zh" -> "zh-TW" or "zh-CN").
 */
export function normalizeLocaleCode(
  raw: unknown,
  browserLanguages?: readonly string[],
): LocaleCode | null {
  if (isSupportedLocale(raw)) return raw;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().toLowerCase().replace(/_/g, "-");
  if (trimmed === "zh") {
    const detected = detectBrowserLocale(browserLanguages);
    return detected === "zh-TW" ? "zh-TW" : "zh-CN";
  }
  return matchSingleLanguageTag(trimmed);
}

/**
 * 2-tier i18n manager: external JSON override -> selected locale bundle -> en/ja fallback -> key.
 */
export class I18nService {
  private locale: LocaleCode;
  private uiOverrides = new Map<LocaleCode, Record<string, string>>();
  private dataOverrides = new Map<
    LocaleCode,
    Partial<Record<DataCategory, Record<string, string>>>
  >();

  constructor(initialLocale: LocaleCode = DEFAULT_LOCALE) {
    this.locale = isSupportedLocale(initialLocale) ? initialLocale : DEFAULT_LOCALE;
  }

  getLocale(): LocaleCode {
    return this.locale;
  }

  setLocale(code: string): LocaleCode {
    const resolved = normalizeLocaleCode(code);
    this.locale = resolved ?? FALLBACK_BROWSER_LOCALE;
    return this.locale;
  }

  setLocaleOverride(locale: LocaleCode, payload: LocaleOverridePayload): void {
    if (payload.ui) {
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(payload.ui)) {
        if (typeof v === "string" && v.length > 0) cleaned[k] = v;
      }
      this.uiOverrides.set(locale, cleaned);
    }

    const cats: DataCategory[] = ["chara", "race", "grade", "period", "kana_row"];
    const dataMap: Partial<Record<DataCategory, Record<string, string>>> = {};
    let hasAny = false;
    for (const cat of cats) {
      const src = payload[cat];
      if (!src) continue;
      const cleaned: Record<string, string> = {};
      for (const [k, v] of Object.entries(src)) {
        if (typeof v === "string" && v.length > 0) cleaned[k] = v;
      }
      dataMap[cat] = cleaned;
      hasAny = true;
    }
    if (hasAny) {
      this.dataOverrides.set(locale, dataMap);
    }
  }

  tr(key: string, params?: Record<string, string | number>): string {
    const loc = this.locale;
    let text =
      this.uiOverrides.get(loc)?.[key] ||
      LOCALE_BUNDLES[loc]?.ui[key] ||
      LOCALE_BUNDLES.en.ui[key] ||
      LOCALE_BUNDLES.ja.ui[key] ||
      key;

    if (!params) return text;
    return text.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name: string) => {
      if (Object.prototype.hasOwnProperty.call(params, name)) {
        return String(params[name]);
      }
      return match;
    });
  }

  /**
   * Replace all user-defined character name overrides across all non-ja locales
   * while preserving any overrides for other data categories.
   */
  setAllCharaOverrides(
    overrides: Partial<Record<NonJaLocaleCode, Record<string, string>>>,
  ): void {
    for (const locale of NON_JA_LOCALE_CODES) {
      const existing = this.dataOverrides.get(locale);
      const rawMap = overrides[locale];
      const cleaned: Record<string, string> = {};
      if (rawMap) {
        for (const [k, v] of Object.entries(rawMap)) {
          if (typeof v === "string") {
            const trimmed = v.trim();
            if (trimmed.length > 0) {
              cleaned[k] = trimmed;
            }
          }
        }
      }
      const hasChara = Object.keys(cleaned).length > 0;
      if (existing) {
        if (hasChara) {
          existing.chara = cleaned;
        } else {
          delete existing.chara;
        }
        if (Object.keys(existing).length === 0) {
          this.dataOverrides.delete(locale);
        }
      } else if (hasChara) {
        this.dataOverrides.set(locale, { chara: cleaned });
      }
    }
  }

  getBundledCharaName(name: string, locale: LocaleCode = this.locale): string | null {
    if (!name) return null;
    if (locale === "ja") return name;
    const raw = LOCALE_BUNDLES[locale]?.data.chara?.[name];
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.length > 0) return trimmed;
    }
    return null;
  }

  getUserCharaOverride(name: string, locale: LocaleCode = this.locale): string | null {
    if (!name || locale === "ja") return null;
    const raw = this.dataOverrides.get(locale)?.chara?.[name];
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.length > 0) return trimmed;
    }
    return null;
  }

  hasBundledCharaTranslation(name: string, locale: LocaleCode = this.locale): boolean {
    return this.getBundledCharaName(name, locale) !== null;
  }

  /**
   * Returns true if the character has a localized display name in the target locale
   * (either bundled in the locale file or provided via user data override).
   * Always true for "ja".
   */
  isCharaTranslated(name: string, locale: LocaleCode = this.locale): boolean {
    if (locale === "ja") return true;
    return (
      this.getUserCharaOverride(name, locale) !== null ||
      this.getBundledCharaName(name, locale) !== null
    );
  }

  /**
   * Replace all user-defined race name overrides across all non-ja locales
   * while preserving any overrides for other data categories.
   */
  setAllRaceOverrides(
    overrides: Partial<Record<NonJaLocaleCode, Record<string, string>>>,
  ): void {
    for (const locale of NON_JA_LOCALE_CODES) {
      const existing = this.dataOverrides.get(locale);
      const rawMap = overrides[locale];
      const cleaned: Record<string, string> = {};
      if (rawMap) {
        for (const [k, v] of Object.entries(rawMap)) {
          const baseKey = normalizeRaceBaseName(k);
          if (baseKey && typeof v === "string") {
            const trimmed = v.trim();
            if (trimmed.length > 0) {
              cleaned[baseKey] = trimmed;
            }
          }
        }
      }
      const hasRace = Object.keys(cleaned).length > 0;
      if (existing) {
        if (hasRace) {
          existing.race = cleaned;
        } else {
          delete existing.race;
        }
        if (Object.keys(existing).length === 0) {
          this.dataOverrides.delete(locale);
        }
      } else if (hasRace) {
        this.dataOverrides.set(locale, { race: cleaned });
      }
    }
  }

  getBundledRaceName(name: string, locale: LocaleCode = this.locale): string | null {
    if (!name) return null;
    if (locale === "ja") return name;
    const raw = LOCALE_BUNDLES[locale]?.data.race?.[name];
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.length > 0) return trimmed;
    }
    return null;
  }

  getUserRaceOverride(name: string, locale: LocaleCode = this.locale): string | null {
    if (!name || locale === "ja") return null;
    const raw = this.dataOverrides.get(locale)?.race?.[name];
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.length > 0) return trimmed;
    }
    return null;
  }

  trData(category: DataCategory, name: string): string {
    if (!name) return name;
    const loc = this.locale;

    const overridden = this.dataOverrides.get(loc)?.[category]?.[name];
    if (typeof overridden === "string" && overridden.length > 0) return overridden;

    const localized = LOCALE_BUNDLES[loc]?.data[category]?.[name];
    if (typeof localized === "string" && localized.length > 0) return localized;

    return name;
  }

  trChara(name: string): string {
    if (!name || this.locale === "ja") return name;
    return this.getUserCharaOverride(name) ?? this.getBundledCharaName(name) ?? name;
  }

  trRace(name: string): string {
    if (!name || this.locale === "ja") return name;
    const exactOverride = this.getUserRaceOverride(name);
    if (exactOverride) return exactOverride;
    const exactBundled = this.getBundledRaceName(name);
    if (exactBundled) return exactBundled;

    const match = RACE_GRADE_SUFFIX_RE.exec(name);
    if (match) {
      const grade = match[1];
      const base = name.slice(0, match.index);
      const baseTranslated =
        this.getUserRaceOverride(base) ?? this.getBundledRaceName(base);
      if (baseTranslated) {
        const localizedGrade = this.trGrade(grade);
        const isCjk = this.locale === "zh-TW" || this.locale === "zh-CN";
        return isCjk
          ? `${baseTranslated}（${localizedGrade}）`
          : `${baseTranslated} (${localizedGrade})`;
      }
    }
    return name;
  }

  trGrade(name: string): string {
    return this.trData("grade", name);
  }

  trPeriod(name: string): string {
    return this.trData("period", name);
  }

  trKanaRow(name: string): string {
    return this.trData("kana_row", name);
  }

  formatError(err: unknown): string {
    if (isCodedError(err)) {
      return this.tr(err.code, err.params);
    }
    if (err instanceof Error) {
      return err.message;
    }
    return String(err);
  }

  getHelpPage(pageId: HelpDocId): HelpPageDoc {
    return HELP_BUNDLES[this.locale]?.[pageId] ?? HELP_BUNDLES.en[pageId];
  }

  getTranslationNotice(locale: LocaleCode = this.locale): TranslationNoticeDoc | null {
    if (locale === "ja") return null;
    return TRANSLATION_NOTICES[locale] ?? null;
  }
}
