/** Core TypeScript definitions for 5-language i18n and structured 3-page help documents. */

export type LocaleCode = "ja" | "en" | "zh-TW" | "zh-CN" | "ko";

export type NonJaLocaleCode = Exclude<LocaleCode, "ja">;

export type DataCategory = "chara" | "race" | "grade" | "period" | "kana_row";

export interface LocaleDataBundle {
  ui: Record<string, string>;
  data: {
    chara?: Record<string, string | null>;
    race?: Record<string, string | null>;
    grade?: Record<string, string>;
    period?: Record<string, string>;
    kana_row?: Record<string, string>;
  };
}

export interface LocaleOverridePayload {
  ui?: Record<string, string>;
  chara?: Record<string, string>;
  race?: Record<string, string>;
  grade?: Record<string, string>;
  period?: Record<string, string>;
  kana_row?: Record<string, string>;
}

export type HelpPageId = "search" | "profiles" | "g1";

export type HelpDocId = HelpPageId | "searchExtended";

export type HelpModalTabId = HelpPageId | "translation";

export interface TranslationNoticeDoc {
  title: string;
  items: readonly string[];
}

export interface HelpGuideItem {
  label: string;
  detail: string;
}

export interface HelpRecipe {
  goal: string;
  steps: string[];
  note?: string;
}

export interface HelpSection {
  heading: string;
  recipes?: HelpRecipe[];
  items?: HelpGuideItem[];
  notes?: string[];
}

export interface HelpPageDoc {
  title: string;
  lead: string;
  quickStartHeading: string;
  quickStart: string[];
  sections: HelpSection[];
}

export type HelpLocaleBundle = Record<HelpDocId, HelpPageDoc>;
