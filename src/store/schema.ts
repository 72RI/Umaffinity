/** Versioned persistence schema for Umaffinity PWA user data. */

import { isPresetProfileId } from "../data";
import { MAX_UI_TREE_DEPTH, MIN_TREE_DEPTH } from "../engine/puzzle";
import type { TreeSlotNodeId } from "../engine/types";
import {
  CodedError,
  detectBrowserLocale,
  isNonJaLocale,
  normalizeLocaleCode,
  normalizeRaceBaseName,
  type LocaleCode,
  type NonJaLocaleCode,
} from "../i18n";

export const CURRENT_SCHEMA_VERSION = 1;
export const DEFAULT_PROFILE_NAME = "未所持・除外デフォルト";
export const MAX_PROFILE_NAME_LENGTH = 40;
export const MAX_CUSTOM_CHARA_NAME_LENGTH = 60;
export const MAX_CUSTOM_RACE_NAME_LENGTH = 60;

const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const utf8EncoderForValidation = new TextEncoder();

/** Guard against prototype-mutating keys (__proto__, constructor, prototype) in parsed JSON records. */
export function isSafeObjectKey(key: string): boolean {
  return key.length > 0 && !FORBIDDEN_OBJECT_KEYS.has(key);
}

/** Count Unicode code points (treats surrogate-pair emoji as 1 char). */
export function countProfileNameChars(name: string): number {
  return Array.from(name).length;
}

/**
 * Validate and trim a user-supplied profile name.
 * Rejects empty strings, control characters, and names exceeding 40 characters.
 */
export function validateProfileName(raw: string): string {
  const clean = raw.trim();
  if (!clean) {
    throw new CodedError("err.profile.empty_name", undefined, "プロファイル名が空です。");
  }
  if (CONTROL_CHAR_PATTERN.test(clean)) {
    throw new CodedError(
      "err.profile.control_chars",
      undefined,
      "プロファイル名に制御文字は使用できません。",
    );
  }
  if (countProfileNameChars(clean) > MAX_PROFILE_NAME_LENGTH) {
    throw new CodedError(
      "err.profile.too_long",
      { max: MAX_PROFILE_NAME_LENGTH },
      `プロファイル名は ${MAX_PROFILE_NAME_LENGTH} 文字以内で入力してください。`,
    );
  }
  if (utf8EncoderForValidation.encode(clean).length > 255) {
    throw new CodedError(
      "err.profile.too_many_bytes",
      undefined,
      "プロファイル名のバイト長が上限を超えています。",
    );
  }
  return clean;
}

/**
 * Safely sanitize and truncate an imported/auto-generated profile name to <= 40 chars.
 */
export function sanitizeProfileName(raw: string, fallback = "Shared"): string {
  const stripped = raw.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  const base = stripped || fallback;
  const chars = Array.from(base);
  const sliced =
    chars.length > MAX_PROFILE_NAME_LENGTH
      ? chars.slice(0, MAX_PROFILE_NAME_LENGTH).join("").trim()
      : base;
  return sliced || fallback;
}

/**
 * Validate and trim a user-supplied custom character display name.
 * Empty strings return "" (meaning clear/remove override).
 * Rejects control characters and names exceeding 60 characters or 255 UTF-8 bytes.
 */
export function validateCustomCharaName(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  if (CONTROL_CHAR_PATTERN.test(clean)) {
    throw new CodedError(
      "err.chara_name.control_chars",
      undefined,
      "キャラクター名に制御文字は使用できません。",
    );
  }
  if (countProfileNameChars(clean) > MAX_CUSTOM_CHARA_NAME_LENGTH) {
    throw new CodedError(
      "err.chara_name.too_long",
      { max: MAX_CUSTOM_CHARA_NAME_LENGTH },
      `キャラクター名は ${MAX_CUSTOM_CHARA_NAME_LENGTH} 文字以内で入力してください。`,
    );
  }
  if (utf8EncoderForValidation.encode(clean).length > 255) {
    throw new CodedError(
      "err.chara_name.too_many_bytes",
      undefined,
      "キャラクター名のバイト長が上限を超えています。",
    );
  }
  return clean;
}

/**
 * Validate and trim a user-supplied custom race display name.
 * Empty strings return "" (meaning clear/remove override).
 * Rejects control characters and names exceeding 60 characters or 255 UTF-8 bytes.
 */
export function validateCustomRaceName(raw: string): string {
  const clean = raw.trim();
  if (!clean) return "";
  if (CONTROL_CHAR_PATTERN.test(clean)) {
    throw new CodedError(
      "err.race_name.control_chars",
      undefined,
      "レース名に制御文字は使用できません。",
    );
  }
  if (countProfileNameChars(clean) > MAX_CUSTOM_RACE_NAME_LENGTH) {
    throw new CodedError(
      "err.race_name.too_long",
      { max: MAX_CUSTOM_RACE_NAME_LENGTH },
      `レース名は ${MAX_CUSTOM_RACE_NAME_LENGTH} 文字以内で入力してください。`,
    );
  }
  if (utf8EncoderForValidation.encode(clean).length > 255) {
    throw new CodedError(
      "err.race_name.too_many_bytes",
      undefined,
      "レース名のバイト長が上限を超えています。",
    );
  }
  return clean;
}

function sanitizeCustomCharaName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const stripped = raw.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!stripped) return null;
  const chars = Array.from(stripped);
  let sliced =
    chars.length > MAX_CUSTOM_CHARA_NAME_LENGTH
      ? chars.slice(0, MAX_CUSTOM_CHARA_NAME_LENGTH).join("").trim()
      : stripped;
  while (sliced && utf8EncoderForValidation.encode(sliced).length > 255) {
    const arr = Array.from(sliced);
    arr.pop();
    sliced = arr.join("").trim();
  }
  return sliced || null;
}

export type ThemeMode = "system" | "light" | "dark";

export interface UserProfile {
  id: string;
  name: string;
  characters: string[];
  note?: string;
  updatedAt: string;
}

export type SlotDomainSpec =
  | {
      type: "profile";
      profileId: string;
      inverted: boolean;
    }
  | {
      type: "custom";
      characters: string[];
    };

export interface SavedSearchQuery {
  id: string;
  name: string;
  /** Optional tree depth >= 2 (defaults to 2 for backward compatibility). */
  depth?: number;
  rootCharacter: string;
  fixedNodes: Partial<Record<TreeSlotNodeId, string>>;
  slotDomains: Partial<Record<TreeSlotNodeId, SlotDomainSpec>>;
  allowDuplicates: boolean;
  maxPerParent: number;
  maxResults: number;
  useRaceBonus: boolean;
  updatedAt: string;
}

export interface AppSettings {
  locale: LocaleCode;
  theme: ThemeMode;
  useRaceBonus: boolean;
  instantSearch: boolean;
  showExcludeUntranslatedOption: boolean;
  excludeUntranslated: boolean;
  showCharaNameEditorTab: boolean;
  showRaceNameEditorTab: boolean;
  lastKnownSourceSha: string | null;
  lastKnownCharacters: string[];
}

export interface UserStoreV1 {
  schemaVersion: 1;
  updatedAt: string;
  settings: AppSettings;
  profiles: Record<string, UserProfile>;
  activeExcludeProfileId: string | null;
  /** Patch-only G1 race overrides (character -> sorted race names). */
  g1RaceOverrides: Record<string, string[]>;
  /** Per-locale user-defined character display name overrides (ja canonical name -> custom name). */
  charaNameOverrides: Partial<Record<NonJaLocaleCode, Record<string, string>>>;
  /** Per-locale user-defined normalized G1 race display name overrides (ja base race name -> custom name). */
  raceNameOverrides: Partial<Record<NonJaLocaleCode, Record<string, string>>>;
  savedQueries: SavedSearchQuery[];
}

export interface CachedSourceRecord {
  content: string;
  sha: string;
  updatedAt: string;
  origin: "bundled" | "pages" | "raw-github" | "manual-file";
}

export function createId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createDefaultUserStore(
  nowIso = new Date().toISOString(),
  initialLocale: LocaleCode = detectBrowserLocale(),
): UserStoreV1 {
  const defaultId = "default-exclude";
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    updatedAt: nowIso,
    settings: {
      locale: initialLocale,
      theme: "system",
      useRaceBonus: false,
      instantSearch: false,
      showExcludeUntranslatedOption: false,
      excludeUntranslated: false,
      showCharaNameEditorTab: false,
      showRaceNameEditorTab: false,
      lastKnownSourceSha: null,
      lastKnownCharacters: [],
    },
    profiles: {
      [defaultId]: {
        id: defaultId,
        name: DEFAULT_PROFILE_NAME,
        characters: [],
        updatedAt: nowIso,
      },
    },
    activeExcludeProfileId: null,
    g1RaceOverrides: {},
    charaNameOverrides: {},
    raceNameOverrides: {},
    savedQueries: [],
  };
}

function isThemeMode(v: unknown): v is ThemeMode {
  return v === "system" || v === "light" || v === "dark";
}

function cleanStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of v) {
    if (typeof item === "string") {
      const s = item.trim();
      if (s && !seen.has(s)) {
        seen.add(s);
        out.push(s);
      }
    }
  }
  out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return out;
}

/**
 * Validate and normalize an arbitrary JSON object into a safe UserStoreV1.
 */
export function normalizeUserStore(raw: unknown): UserStoreV1 {
  const nowIso = new Date().toISOString();
  const base = createDefaultUserStore(nowIso);
  if (!raw || typeof raw !== "object") {
    return base;
  }

  const obj = raw as Record<string, unknown>;
  const rawSettings =
    obj.settings && typeof obj.settings === "object"
      ? (obj.settings as Record<string, unknown>)
      : {};

  const showExcludeUntranslatedOption =
    typeof rawSettings.showExcludeUntranslatedOption === "boolean"
      ? rawSettings.showExcludeUntranslatedOption
      : base.settings.showExcludeUntranslatedOption;

  const settings: AppSettings = {
    locale: normalizeLocaleCode(rawSettings.locale) ?? base.settings.locale,
    theme: isThemeMode(rawSettings.theme) ? rawSettings.theme : base.settings.theme,
    useRaceBonus:
      typeof rawSettings.useRaceBonus === "boolean"
        ? rawSettings.useRaceBonus
        : base.settings.useRaceBonus,
    instantSearch:
      typeof rawSettings.instantSearch === "boolean"
        ? rawSettings.instantSearch
        : base.settings.instantSearch,
    showExcludeUntranslatedOption,
    excludeUntranslated:
      showExcludeUntranslatedOption &&
      typeof rawSettings.excludeUntranslated === "boolean"
        ? rawSettings.excludeUntranslated
        : false,
    showCharaNameEditorTab:
      typeof rawSettings.showCharaNameEditorTab === "boolean"
        ? rawSettings.showCharaNameEditorTab
        : base.settings.showCharaNameEditorTab,
    showRaceNameEditorTab:
      typeof rawSettings.showRaceNameEditorTab === "boolean"
        ? rawSettings.showRaceNameEditorTab
        : base.settings.showRaceNameEditorTab,
    lastKnownSourceSha:
      typeof rawSettings.lastKnownSourceSha === "string"
        ? rawSettings.lastKnownSourceSha
        : null,
    lastKnownCharacters: cleanStringArray(rawSettings.lastKnownCharacters),
  };

  const profiles: Record<string, UserProfile> = {};
  if (obj.profiles && typeof obj.profiles === "object") {
    for (const [key, val] of Object.entries(obj.profiles as Record<string, unknown>)) {
      if (!isSafeObjectKey(key) || isPresetProfileId(key) || !val || typeof val !== "object") {
        continue;
      }
      const p = val as Record<string, unknown>;
      const rawId = typeof p.id === "string" ? p.id.trim() : "";
      const id = isSafeObjectKey(rawId) && !isPresetProfileId(rawId) ? rawId : key;
      const name =
        typeof p.name === "string" && p.name.trim()
          ? sanitizeProfileName(p.name, id)
          : sanitizeProfileName(id);
      profiles[id] = {
        id,
        name,
        characters: cleanStringArray(p.characters),
        note: typeof p.note === "string" ? p.note : undefined,
        updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : nowIso,
      };
    }
  }

  if (Object.keys(profiles).length === 0) {
    Object.assign(profiles, base.profiles);
  }

  const rawActiveId =
    typeof obj.activeExcludeProfileId === "string" ? obj.activeExcludeProfileId : null;
  const activeExcludeProfileId =
    rawActiveId && Object.prototype.hasOwnProperty.call(profiles, rawActiveId)
      ? rawActiveId
      : null;

  const g1RaceOverrides: Record<string, string[]> = {};
  if (obj.g1RaceOverrides && typeof obj.g1RaceOverrides === "object") {
    for (const [chara, races] of Object.entries(
      obj.g1RaceOverrides as Record<string, unknown>,
    )) {
      if (typeof chara === "string" && Array.isArray(races)) {
        const cleanChara = chara.trim();
        if (isSafeObjectKey(cleanChara)) {
          g1RaceOverrides[cleanChara] = cleanStringArray(races);
        }
      }
    }
  }

  const charaNameOverrides: Partial<Record<NonJaLocaleCode, Record<string, string>>> = {};
  if (
    obj.charaNameOverrides &&
    typeof obj.charaNameOverrides === "object" &&
    !Array.isArray(obj.charaNameOverrides)
  ) {
    for (const [rawLoc, rawMap] of Object.entries(
      obj.charaNameOverrides as Record<string, unknown>,
    )) {
      if (!isNonJaLocale(rawLoc) || !rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) {
        continue;
      }
      const cleanedMap: Record<string, string> = {};
      for (const [jpName, rawCustom] of Object.entries(rawMap as Record<string, unknown>)) {
        const cleanJp = jpName.trim();
        const cleanCustom = sanitizeCustomCharaName(rawCustom);
        if (isSafeObjectKey(cleanJp) && cleanCustom) {
          cleanedMap[cleanJp] = cleanCustom;
        }
      }
      if (Object.keys(cleanedMap).length > 0) {
        charaNameOverrides[rawLoc] = cleanedMap;
      }
    }
  }

  const raceNameOverrides: Partial<Record<NonJaLocaleCode, Record<string, string>>> = {};
  if (
    obj.raceNameOverrides &&
    typeof obj.raceNameOverrides === "object" &&
    !Array.isArray(obj.raceNameOverrides)
  ) {
    for (const [rawLoc, rawMap] of Object.entries(
      obj.raceNameOverrides as Record<string, unknown>,
    )) {
      if (!isNonJaLocale(rawLoc) || !rawMap || typeof rawMap !== "object" || Array.isArray(rawMap)) {
        continue;
      }
      const cleanedMap: Record<string, string> = {};
      for (const [rawRace, rawCustom] of Object.entries(rawMap as Record<string, unknown>)) {
        const cleanRace = normalizeRaceBaseName(rawRace);
        const cleanCustom = sanitizeCustomCharaName(rawCustom);
        if (isSafeObjectKey(cleanRace) && cleanCustom) {
          cleanedMap[cleanRace] = cleanCustom;
        }
      }
      if (Object.keys(cleanedMap).length > 0) {
        raceNameOverrides[rawLoc] = cleanedMap;
      }
    }
  }

  const savedQueries: SavedSearchQuery[] = [];
  if (Array.isArray(obj.savedQueries)) {
    for (const q of obj.savedQueries) {
      if (!q || typeof q !== "object") continue;
      const qr = q as Record<string, unknown>;
      if (typeof qr.rootCharacter !== "string" || !qr.rootCharacter) continue;
      const savedDepth =
        typeof qr.depth === "number" &&
        Number.isFinite(qr.depth) &&
        Math.floor(qr.depth) >= MIN_TREE_DEPTH
          ? Math.min(MAX_UI_TREE_DEPTH, Math.floor(qr.depth))
          : undefined;
      savedQueries.push({
        id: typeof qr.id === "string" && qr.id ? qr.id : createId(),
        name: typeof qr.name === "string" && qr.name ? qr.name : qr.rootCharacter,
        ...(savedDepth !== undefined && savedDepth > MIN_TREE_DEPTH ? { depth: savedDepth } : {}),
        rootCharacter: qr.rootCharacter,
        fixedNodes:
          qr.fixedNodes && typeof qr.fixedNodes === "object"
            ? (qr.fixedNodes as Partial<Record<TreeSlotNodeId, string>>)
            : {},
        slotDomains:
          qr.slotDomains && typeof qr.slotDomains === "object"
            ? (qr.slotDomains as Partial<Record<TreeSlotNodeId, SlotDomainSpec>>)
            : {},
        allowDuplicates: Boolean(qr.allowDuplicates),
        maxPerParent:
          typeof qr.maxPerParent === "number" && qr.maxPerParent >= 1
            ? Math.floor(qr.maxPerParent)
            : 1,
        maxResults:
          typeof qr.maxResults === "number" && qr.maxResults >= 1
            ? Math.floor(qr.maxResults)
            : 10,
        useRaceBonus: Boolean(qr.useRaceBonus),
        updatedAt: typeof qr.updatedAt === "string" ? qr.updatedAt : nowIso,
      });
    }
  }

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : nowIso,
    settings,
    profiles,
    activeExcludeProfileId,
    g1RaceOverrides,
    charaNameOverrides,
    raceNameOverrides,
    savedQueries,
  };
}
