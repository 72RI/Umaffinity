import { describe, expect, it } from "vitest";
import {
  DEFAULT_RACE_SCHEDULE,
  GRADE_TAB_ORDER,
  KANA_ROWS,
  NORMALIZED_G1_RACES,
  PRESET_PROFILES,
} from "../src/data";
import {
  buildLocalePathname,
  CodedError,
  detectBrowserLocale,
  getLocaleFromPathname,
  HELP_BUNDLES,
  I18nService,
  LOCALE_BUNDLES,
  LOCALE_HTML_LANG,
  NON_JA_LOCALE_CODES,
  normalizeLocaleCode,
  SUPPORTED_LOCALE_CODES,
  TRANSLATION_NOTICES,
  type HelpDocId,
} from "../src/i18n";
import {
  decodeProfileShareCode,
  encodeProfileShareCode,
  validateProfileName,
} from "../src/store";

function extractPlaceholders(str: string): string[] {
  const matches = str.match(/\{[a-zA-Z0-9_]+\}/g) ?? [];
  return Array.from(new Set(matches)).sort();
}

describe("5-Language i18n, Help Docs, Browser Detection, and CodedError", () => {
  it("has 100% key parity, non-empty values, and matching placeholders across all 5 locales", () => {
    const baseUi = LOCALE_BUNDLES.ja.ui;
    const baseKeys = Object.keys(baseUi).sort();
    expect(baseKeys.length).toBeGreaterThan(100);

    for (const locale of SUPPORTED_LOCALE_CODES) {
      const ui = LOCALE_BUNDLES[locale].ui;
      expect(Object.keys(ui).sort(), `${locale} UI key set`).toEqual(baseKeys);
      for (const key of baseKeys) {
        const val = ui[key];
        expect(val.trim().length, `${locale}:${key} non-empty`).toBeGreaterThan(0);
        expect(
          extractPlaceholders(val),
          `${locale}:${key} placeholders match ja`,
        ).toEqual(extractPlaceholders(baseUi[key]));
      }
    }
  });

  it("covers all grades, race periods, and kana rows in all 5 locales", () => {
    const allPeriods = new Set<string>();
    for (const periods of Object.values(DEFAULT_RACE_SCHEDULE)) {
      for (const p of Object.keys(periods)) allPeriods.add(p);
    }

    for (const locale of SUPPORTED_LOCALE_CODES) {
      const data = LOCALE_BUNDLES[locale].data;
      for (const grade of GRADE_TAB_ORDER) {
        expect(data.grade?.[grade]?.trim().length, `${locale} grade ${grade}`).toBeGreaterThan(0);
      }
      for (const period of allPeriods) {
        expect(data.period?.[period]?.trim().length, `${locale} period ${period}`).toBeGreaterThan(0);
      }
      for (const [rowName] of KANA_ROWS) {
        expect(data.kana_row?.[rowName]?.trim().length, `${locale} kana ${rowName}`).toBeGreaterThan(0);
      }
    }
  });

  it("has complete, structurally identical 4-doc help bundles across all 5 locales", () => {
    const pages: HelpDocId[] = ["search", "searchExtended", "profiles", "g1"];
    for (const page of pages) {
      const jaDoc = HELP_BUNDLES.ja[page];
      for (const locale of SUPPORTED_LOCALE_CODES) {
        const doc = HELP_BUNDLES[locale][page];
        expect(doc.title.trim().length, `${locale}:${page} title`).toBeGreaterThan(0);
        expect(doc.lead.trim().length, `${locale}:${page} lead`).toBeGreaterThan(0);
        expect(doc.quickStart.length, `${locale}:${page} quickStart len`).toBe(
          jaDoc.quickStart.length,
        );
        expect(doc.sections.length, `${locale}:${page} sections len`).toBe(
          jaDoc.sections.length,
        );

        doc.sections.forEach((sec, idx) => {
          const ref = jaDoc.sections[idx];
          expect(sec.heading.trim().length, `${locale}:${page}:sec${idx} heading`).toBeGreaterThan(0);
          expect(sec.recipes?.length ?? 0, `${locale}:${page}:sec${idx} recipes`).toBe(
            ref.recipes?.length ?? 0,
          );
          expect(sec.items?.length ?? 0, `${locale}:${page}:sec${idx} items`).toBe(
            ref.items?.length ?? 0,
          );
          expect(sec.notes?.length ?? 0, `${locale}:${page}:sec${idx} notes`).toBe(
            ref.notes?.length ?? 0,
          );
        });
      }
    }
  });

  it("auto-detects browser language across 5 locales and falls back to English for unsupported languages", () => {
    expect(detectBrowserLocale(["ja-JP", "en-US"])).toBe("ja");
    expect(detectBrowserLocale(["en-GB"])).toBe("en");
    expect(detectBrowserLocale(["zh-TW"])).toBe("zh-TW");
    expect(detectBrowserLocale(["zh-HK"])).toBe("zh-TW");
    expect(detectBrowserLocale(["zh-Hant-TW"])).toBe("zh-TW");
    expect(detectBrowserLocale(["zh-CN"])).toBe("zh-CN");
    expect(detectBrowserLocale(["zh-SG"])).toBe("zh-CN");
    expect(detectBrowserLocale(["zh-Hans"])).toBe("zh-CN");
    expect(detectBrowserLocale(["ko-KR"])).toBe("ko");
    // Unsupported languages fall back to English
    expect(detectBrowserLocale(["fr-FR", "de-DE"])).toBe("en");
    expect(detectBrowserLocale([])).toBe("en");
  });

  it("migrates legacy 'zh' locale code cleanly to zh-TW or zh-CN", () => {
    expect(normalizeLocaleCode("zh", ["zh-TW"])).toBe("zh-TW");
    expect(normalizeLocaleCode("zh", ["zh-HK"])).toBe("zh-TW");
    expect(normalizeLocaleCode("zh", ["zh-CN"])).toBe("zh-CN");
    expect(normalizeLocaleCode("zh", ["ja-JP"])).toBe("zh-CN");
    expect(normalizeLocaleCode("ko")).toBe("ko");
    expect(normalizeLocaleCode("unknown")).toBeNull();
  });

  it("formats CodedError instances cleanly across all 5 languages", () => {
    const validCode = encodeProfileShareCode(["ホッコータルマエ"]);
    let futureErr: unknown;
    try {
      decodeProfileShareCode(`UMA99${validCode.slice(5)}`);
    } catch (e) {
      futureErr = e;
    }
    expect(futureErr).toBeInstanceOf(CodedError);

    let tooLongErr: unknown;
    try {
      validateProfileName("a".repeat(41));
    } catch (e) {
      tooLongErr = e;
    }
    expect(tooLongErr).toBeInstanceOf(CodedError);

    for (const locale of SUPPORTED_LOCALE_CODES) {
      const i18n = new I18nService(locale);
      const msg1 = i18n.formatError(futureErr);
      expect(msg1).toContain("v99");
      expect(msg1).not.toContain("err.");

      const msg2 = i18n.formatError(tooLongErr);
      expect(msg2).toContain("40");
      expect(msg2).not.toContain("err.");
    }
  });

  it("parses and builds canonical localized URL paths for root and subpath deployments", () => {
    expect(getLocaleFromPathname("/")).toBeNull();
    expect(getLocaleFromPathname("/ja/")).toBe("ja");
    expect(getLocaleFromPathname("/en/")).toBe("en");
    expect(getLocaleFromPathname("/zh-tw/")).toBe("zh-TW");
    expect(getLocaleFromPathname("/zh-cn/")).toBe("zh-CN");
    expect(getLocaleFromPathname("/ko/")).toBe("ko");
    expect(getLocaleFromPathname("/ZH-TW")).toBe("zh-TW");
    expect(getLocaleFromPathname("/assets/main.js")).toBeNull();

    // GitHub Pages subpath deployment (/Umaffinity/)
    expect(getLocaleFromPathname("/Umaffinity/", "/Umaffinity/")).toBeNull();
    expect(getLocaleFromPathname("/Umaffinity/ko/", "/Umaffinity/")).toBe("ko");
    expect(getLocaleFromPathname("/Umaffinity/zh-tw/", "/Umaffinity/")).toBe("zh-TW");

    expect(buildLocalePathname("ja", "/")).toBe("/ja/");
    expect(buildLocalePathname("en", "/")).toBe("/en/");
    expect(buildLocalePathname("zh-TW", "/")).toBe("/zh-tw/");
    expect(buildLocalePathname("zh-CN", "/")).toBe("/zh-cn/");
    expect(buildLocalePathname("ko", "/")).toBe("/ko/");
    expect(buildLocalePathname("zh-TW", "/Umaffinity/")).toBe("/Umaffinity/zh-tw/");
    expect(buildLocalePathname("ko", "./")).toBe("/ko/");

    expect(LOCALE_HTML_LANG).toEqual({
      ja: "ja",
      en: "en",
      "zh-TW": "zh-Hant",
      "zh-CN": "zh-Hans",
      ko: "ko",
    });
  });

  it("provides 5-point translation disclaimers strictly for non-ja locales", () => {
    const jaI18n = new I18nService("ja");
    expect(jaI18n.getTranslationNotice()).toBeNull();

    for (const loc of NON_JA_LOCALE_CODES) {
      const notice = TRANSLATION_NOTICES[loc];
      expect(notice.title.trim().length, `${loc} notice title`).toBeGreaterThan(0);
      expect(notice.items.length, `${loc} notice items`).toBe(5);
      for (const item of notice.items) {
        expect(item.trim().length, `${loc} notice item`).toBeGreaterThan(0);
      }
      const svc = new I18nService(loc);
      expect(svc.getTranslationNotice()).toEqual(notice);
    }
  });

  it("resolves official character names, falls back null entries to ja, and prioritizes user overrides", () => {
    const i18n = new I18nService("en");
    // Translated in en
    expect(i18n.trChara("スペシャルウィーク")).toBe("Special Week");
    expect(i18n.hasBundledCharaTranslation("スペシャルウィーク")).toBe(true);
    expect(i18n.isCharaTranslated("スペシャルウィーク")).toBe(true);

    // Explicit null in en -> falls back to ja
    expect(i18n.trChara("デアリングタクト")).toBe("デアリングタクト");
    expect(i18n.hasBundledCharaTranslation("デアリングタクト")).toBe(false);
    expect(i18n.isCharaTranslated("デアリングタクト")).toBe(false);

    // Future unknown character not in locale JSON -> falls back to ja
    expect(i18n.trChara("未登録テストウマ娘")).toBe("未登録テストウマ娘");
    expect(i18n.isCharaTranslated("未登録テストウマ娘")).toBe(false);

    // ko / zh-TW / zh-CN spot checks
    i18n.setLocale("ko");
    expect(i18n.trChara("デアリングタクト")).toBe("데어링 택트");
    expect(i18n.trChara("ビリーヴ")).toBe("ビリーヴ");
    expect(i18n.isCharaTranslated("ビリーヴ")).toBe(false);

    i18n.setLocale("zh-TW");
    expect(i18n.trChara("トウカイテイオー")).toBe("東海帝皇");
    expect(i18n.trChara("ビリーヴ")).toBe("信念");
    expect(i18n.trChara("フサイチパンドラ")).toBe("フサイチパンドラ");

    i18n.setLocale("zh-CN");
    expect(i18n.trChara("トウカイテイオー")).toBe("东海帝王");
    expect(i18n.trChara("デアリングタクト")).toBe("デアリングタクト");

    // User overrides apply per-locale: null entry becomes translated, existing can be overridden
    i18n.setAllCharaOverrides({
      en: {
        デアリングタクト: "Daring Tact",
        スペシャルウィーク: "Spec",
      },
    });
    i18n.setLocale("en");
    expect(i18n.trChara("デアリングタクト")).toBe("Daring Tact");
    expect(i18n.hasBundledCharaTranslation("デアリングタクト")).toBe(false);
    expect(i18n.isCharaTranslated("デアリングタクト")).toBe(true);
    expect(i18n.trChara("スペシャルウィーク")).toBe("Spec");
    expect(i18n.hasBundledCharaTranslation("スペシャルウィーク")).toBe(true);

    // Overrides do not leak into other locales or ja
    i18n.setLocale("zh-CN");
    expect(i18n.trChara("デアリングタクト")).toBe("デアリングタクト");
    expect(i18n.isCharaTranslated("デアリングタクト")).toBe(false);

    i18n.setLocale("ja");
    expect(i18n.trChara("スペシャルウィーク")).toBe("スペシャルウィーク");
    expect(i18n.isCharaTranslated("デアリングタクト")).toBe(true);
  });

  it("derives 34 unique normalized G1 races and expands custom race names across grade suffixes", () => {
    expect(NORMALIZED_G1_RACES.length).toBe(34);
    const arima = NORMALIZED_G1_RACES.find((r) => r.baseName === "有馬記念");
    expect(arima?.grades).toEqual(["クラシック級", "シニア級"]);

    const i18n = new I18nService("en");
    // Unedited race falls back to Japanese
    expect(i18n.trRace("有馬記念（クラシック級）")).toBe("有馬記念（クラシック級）");

    i18n.setAllRaceOverrides({
      en: {
        有馬記念: "Arima Kinen",
        日本ダービー: "Japanese Derby",
      },
      ko: {
        有馬記念: "아리마 기념",
      },
      "zh-TW": {
        有馬記念: "有馬紀念",
      },
      "zh-CN": {
        有馬記念: "有马纪念",
      },
    });

    expect(i18n.trRace("有馬記念")).toBe("Arima Kinen");
    expect(i18n.trRace("有馬記念（クラシック級）")).toBe("Arima Kinen (Classic)");
    expect(i18n.trRace("有馬記念（シニア級）")).toBe("Arima Kinen (Senior)");
    expect(i18n.trRace("日本ダービー")).toBe("Japanese Derby");
    expect(i18n.trRace("皐月賞")).toBe("皐月賞");

    i18n.setLocale("ko");
    expect(i18n.trRace("有馬記念（クラシック級）")).toBe("아리마 기념 (클래식급)");
    expect(i18n.trRace("日本ダービー")).toBe("日本ダービー");

    i18n.setLocale("zh-TW");
    expect(i18n.trRace("有馬記念（クラシック級）")).toBe("有馬紀念（經典級）");

    i18n.setLocale("zh-CN");
    expect(i18n.trRace("有馬記念（シニア級）")).toBe("有马纪念（资深级）");

    // ja always keeps canonical Japanese regardless of non-ja overrides
    i18n.setLocale("ja");
    expect(i18n.trRace("有馬記念（クラシック級）")).toBe("有馬記念（クラシック級）");
    expect(i18n.trRace("有馬記念")).toBe("有馬記念");
  });

  it("localizes all 10 built-in aptitude A presets across 5 locales with clean sorted entries", () => {
    expect(PRESET_PROFILES.length).toBe(10);

    for (const preset of PRESET_PROFILES) {
      expect(preset.characters.length).toBeGreaterThan(0);
      expect(new Set(preset.characters).size).toBe(preset.characters.length);
      for (const ch of preset.characters) {
        expect(ch.trim()).toBe(ch);
        expect(ch.length).toBeGreaterThan(0);
        expect(/[\u0000-\u001F\u007F]/.test(ch)).toBe(false);
      }
      const sorted = preset.characters
        .slice()
        .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      expect(preset.characters).toEqual(sorted);
      for (const locale of SUPPORTED_LOCALE_CODES) {
        const svc = new I18nService(locale);
        const label = svc.tr(preset.i18nKey);
        expect(label.trim().length, `${locale}:${preset.i18nKey}`).toBeGreaterThan(0);
        expect(label).not.toBe(preset.i18nKey);
      }
    }
  });
});
