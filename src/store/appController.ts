/**
 * Framework-agnostic application controller (Facade).
 * Owns EngineClient, StorageAdapter, ProfileService, G1RaceService, I18nService, and SourceSyncService.
 * Any frontend (minimal Svelte 5 UI or future full redesign) can bind cleanly via getSnapshot() + subscribe().
 */

import {
  CHARACTER_ID_LEDGER,
  DEFAULT_G1_RACES,
  PRESET_PROFILES,
  type PresetProfile,
} from "../data";
import { EngineClient, type SearchResponse } from "../engine/workerClient";
import type {
  DeepScoreBreakdown,
  G1RaceMap,
  ScoreBreakdown,
  SearchPuzzlePathOptions,
  SourceDiff,
  TreeNodeId,
} from "../engine/types";
import {
  CodedError,
  I18nService,
  normalizeRaceBaseName,
  type LocaleCode,
  type NonJaLocaleCode,
} from "../i18n";
import { SourceSyncService, type FetchLike, type SyncOutcome } from "../sync/sourceSync";
import { StorageAdapter, type PersistenceStatus } from "./db";
import { G1RaceService, type PeriodConflict, type RegistrationProgress } from "./g1Service";
import {
  decodeProfileShareCode,
  encodeProfileShareCode,
  exportBackupJson,
  importBackupJson,
  type ImportResult,
  type SharedProfilePayload,
} from "./portability";
import { ProfileService } from "./profileService";
import {
  countProfileNameChars,
  createDefaultUserStore,
  createId,
  isSafeObjectKey,
  MAX_PROFILE_NAME_LENGTH,
  validateCustomCharaName,
  validateCustomRaceName,
  type AppSettings,
  type SavedSearchQuery,
  type SlotDomainSpec,
  type ThemeMode,
  type UserProfile,
  type UserStoreV1,
} from "./schema";

export interface SourceMetaSnapshot {
  sha: string;
  updatedAt: string;
  origin: "bundled" | "pages" | "raw-github" | "manual-file";
  elementScoreCount: number;
}

export interface AppSnapshot {
  initialized: boolean;
  characters: string[];
  /** Characters visible in UI after applying the locale untranslated filter (without profile exclusion). */
  visibleCharacters: string[];
  availableCharacters: string[];
  sourceMeta: SourceMetaSnapshot | null;
  persistence: PersistenceStatus;
  settings: AppSettings;
  /** Active race-bonus flag (may reflect a non-persisted URL hash override without clobbering saved settings). */
  effectiveUseRaceBonus: boolean;
  profiles: UserProfile[];
  presetProfiles: readonly PresetProfile[];
  activeExcludeProfileId: string | null;
  g1RaceOverrides: Record<string, string[]>;
  effectiveG1Races: G1RaceMap;
  charaNameOverrides: Partial<Record<NonJaLocaleCode, Record<string, string>>>;
  raceNameOverrides: Partial<Record<NonJaLocaleCode, Record<string, string>>>;
  savedQueries: SavedSearchQuery[];
  locale: LocaleCode;
  version: number;
}

export interface BootstrapOutcome {
  syncOutcome: SyncOutcome;
  newCharactersSinceLastVisit: string[];
}

export interface BootstrapOptions {
  /** Explicit locale requested by the URL path (e.g. /ko/ -> "ko"). Overrides saved locale for this visit. */
  urlLocale?: LocaleCode | null;
}

export interface AppControllerOptions {
  storage?: StorageAdapter;
  engine?: EngineClient;
  fetchFn?: FetchLike;
  baseDataUrl?: string;
  initialLocale?: LocaleCode;
  nowFn?: () => number;
  presetProfiles?: readonly PresetProfile[];
}

export const SOURCE_SYNC_COOLDOWN_MS = 60_000;

export class AppController {
  static readonly SOURCE_SYNC_COOLDOWN_MS = SOURCE_SYNC_COOLDOWN_MS;
  readonly storage: StorageAdapter;
  readonly engine: EngineClient;
  readonly i18n: I18nService;
  readonly syncService: SourceSyncService;
  readonly profileService: ProfileService;
  readonly g1Service: G1RaceService;

  private readonly nowFn: () => number;
  private readonly rawPresetProfiles: readonly PresetProfile[];
  private readonly rawPresetById: ReadonlyMap<string, PresetProfile>;
  private store: UserStoreV1 = createDefaultUserStore();
  private transientUseRaceBonus: boolean | null = null;
  private initialized = false;
  private characters: string[] = [];
  private availableCharacters: string[] = [];
  private sourceMeta: SourceMetaSnapshot | null = null;
  private currentSourceContent = "";
  private sourceSyncInFlight = false;
  private lastSourceSyncAt = 0;
  private persistence: PersistenceStatus = { backend: "memory", persisted: null };
  private snapshotVersion = 0;
  private listeners = new Set<(snap: AppSnapshot) => void>();

  constructor(options: AppControllerOptions = {}) {
    this.nowFn = options.nowFn ?? (() => Date.now());
    this.rawPresetProfiles = options.presetProfiles ?? PRESET_PROFILES;
    this.rawPresetById = new Map(this.rawPresetProfiles.map((p) => [p.id, p]));
    this.storage = options.storage ?? new StorageAdapter();
    this.engine = options.engine ?? new EngineClient(true);
    this.i18n = new I18nService(options.initialLocale);
    this.syncService = new SourceSyncService(
      this.storage,
      options.fetchFn,
      options.baseDataUrl,
    );
    this.profileService = new ProfileService(() => this.store, this.rawPresetById);
    this.g1Service = new G1RaceService(() => this.store, DEFAULT_G1_RACES);
  }

  private getEffectivePresetProfile(id: string): PresetProfile | undefined {
    const preset = this.rawPresetById.get(id);
    if (!preset) return undefined;
    if (this.characters.length === 0) {
      return { ...preset, characters: preset.characters.slice() };
    }
    const activeSet = new Set(this.characters);
    return {
      ...preset,
      characters: preset.characters.filter((c) => activeSet.has(c)),
    };
  }

  private getEffectivePresetProfiles(): PresetProfile[] {
    if (this.characters.length === 0) {
      return this.rawPresetProfiles.map((p) => ({
        ...p,
        characters: p.characters.slice(),
      }));
    }
    const activeSet = new Set(this.characters);
    return this.rawPresetProfiles.map((p) => ({
      ...p,
      characters: p.characters.filter((c) => activeSet.has(c)),
    }));
  }

  subscribe(listener: (snap: AppSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): AppSnapshot {
    return {
      initialized: this.initialized,
      characters: this.characters.slice(),
      visibleCharacters: this.getVisibleCharacters(),
      availableCharacters: this.availableCharacters.slice(),
      sourceMeta: this.sourceMeta ? { ...this.sourceMeta } : null,
      persistence: { ...this.persistence },
      settings: {
        ...this.store.settings,
        lastKnownCharacters: this.store.settings.lastKnownCharacters.slice(),
      },
      effectiveUseRaceBonus: this.getEffectiveUseRaceBonus(),
      profiles: this.profileService.listProfiles().map((p) => ({
        ...p,
        characters: p.characters.slice(),
      })),
      presetProfiles: this.getEffectivePresetProfiles(),
      activeExcludeProfileId: this.store.activeExcludeProfileId,
      g1RaceOverrides: Object.fromEntries(
        Object.entries(this.store.g1RaceOverrides).map(([k, v]) => [k, v.slice()]),
      ),
      effectiveG1Races: this.g1Service.getEffectiveRaceMap(),
      charaNameOverrides: Object.fromEntries(
        Object.entries(this.store.charaNameOverrides).map(([loc, map]) => [
          loc,
          map ? { ...map } : {},
        ]),
      ) as Partial<Record<NonJaLocaleCode, Record<string, string>>>,
      raceNameOverrides: Object.fromEntries(
        Object.entries(this.store.raceNameOverrides).map(([loc, map]) => [
          loc,
          map ? { ...map } : {},
        ]),
      ) as Partial<Record<NonJaLocaleCode, Record<string, string>>>,
      savedQueries: this.store.savedQueries.slice(),
      locale: this.i18n.getLocale(),
      version: this.snapshotVersion,
    };
  }

  private emit(): void {
    this.snapshotVersion++;
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  private async persistAndEmit(): Promise<void> {
    await this.storage.saveUserStore(this.store);
    this.emit();
  }

  async bootstrap(options: BootstrapOptions = {}): Promise<BootstrapOutcome> {
    this.persistence = await this.storage.init();
    this.store = await this.storage.loadUserStore();
    this.i18n.setLocale(options.urlLocale ?? this.store.settings.locale);
    this.i18n.setAllCharaOverrides(this.store.charaNameOverrides);
    this.i18n.setAllRaceOverrides(this.store.raceNameOverrides);

    const syncOutcome = await this.syncService.loadInitialSource();
    this.currentSourceContent = syncOutcome.record.content;

    const activeProfile = this.profileService.getActiveExcludeProfile();
    const initRes = await this.engine.init({
      sourceContent: syncOutcome.record.content,
      g1Races: this.g1Service.getEffectiveRaceMap(),
      useRaceBonus: this.store.settings.useRaceBonus,
      excluded: activeProfile ? activeProfile.characters : [],
      profileName: activeProfile ? activeProfile.name : null,
    });

    this.characters = initRes.characters;
    if (this.isExcludeUntranslatedActive()) {
      await this.syncExcludedToEngine();
    } else {
      this.syncAvailableCharactersLocal();
    }
    this.sourceMeta = {
      sha: syncOutcome.record.sha,
      updatedAt: syncOutcome.record.updatedAt,
      origin: syncOutcome.record.origin,
      elementScoreCount: initRes.elementScoreCount,
    };

    // Detect characters newly introduced since user's previous visit
    const prevKnown = new Set(this.store.settings.lastKnownCharacters);
    const newCharactersSinceLastVisit =
      prevKnown.size > 0
        ? this.characters.filter((c) => !prevKnown.has(c))
        : syncOutcome.diff.addedCharacters;

    if (
      this.store.settings.lastKnownSourceSha !== syncOutcome.record.sha ||
      this.store.settings.lastKnownCharacters.length !== this.characters.length
    ) {
      this.store.settings.lastKnownSourceSha = syncOutcome.record.sha;
      this.store.settings.lastKnownCharacters = this.characters.slice();
      await this.storage.saveUserStore(this.store);
    }

    this.initialized = true;
    this.emit();

    return { syncOutcome, newCharactersSinceLastVisit };
  }

  private isExcludeUntranslatedActive(): boolean {
    return (
      this.i18n.getLocale() !== "ja" &&
      this.store.settings.showExcludeUntranslatedOption &&
      this.store.settings.excludeUntranslated
    );
  }

  getVisibleCharacters(): string[] {
    if (!this.isExcludeUntranslatedActive()) {
      return this.characters.slice();
    }
    const loc = this.i18n.getLocale();
    return this.characters.filter((c) => this.i18n.isCharaTranslated(c, loc));
  }

  private computeEffectiveExcluded(): { excluded: string[]; profileName: string | null } {
    const active = this.profileService.getActiveExcludeProfile();
    const excludedSet = new Set<string>(active ? active.characters : []);
    if (this.isExcludeUntranslatedActive()) {
      const loc = this.i18n.getLocale();
      for (const c of this.characters) {
        if (!this.i18n.isCharaTranslated(c, loc)) {
          excludedSet.add(c);
        }
      }
    }
    return {
      excluded: Array.from(excludedSet),
      profileName: active ? active.name : null,
    };
  }

  private syncAvailableCharactersLocal(): void {
    const { excluded } = this.computeEffectiveExcluded();
    if (excluded.length === 0) {
      this.availableCharacters = this.characters.slice();
      return;
    }
    const excludedSet = new Set(excluded);
    this.availableCharacters = this.characters.filter((c) => !excludedSet.has(c));
  }

  private async syncExcludedToEngine(): Promise<void> {
    const { excluded, profileName } = this.computeEffectiveExcluded();
    this.availableCharacters = await this.engine.setExcluded(excluded, profileName);
  }

  // ==========================================================================
  // Search & Breakdown
  // ==========================================================================

  async search(options: SearchPuzzlePathOptions): Promise<SearchResponse> {
    return await this.engine.search(options);
  }

  async calculateBreakdown(
    assignment: readonly string[],
    useRaceBonus?: boolean,
  ): Promise<ScoreBreakdown> {
    return await this.engine.breakdown(assignment, useRaceBonus);
  }

  async calculateDeepBreakdown(
    assignment: readonly string[],
    useRaceBonus?: boolean,
  ): Promise<DeepScoreBreakdown> {
    return await this.engine.deepBreakdown(assignment, useRaceBonus);
  }

  async evaluateBoardSubtrees(
    depth: number,
    fixedNodes: Partial<Record<TreeNodeId, string>>,
    useRaceBonus?: boolean,
  ): Promise<Record<number, number>> {
    return await this.engine.evaluateBoard(depth, fixedNodes, useRaceBonus);
  }

  async abortSearch(): Promise<void> {
    await this.engine.abortAndRestart();
  }

  // ==========================================================================
  // Source.kt Sync (Manual GitHub raw / Manual local file)
  // ==========================================================================

  private async applySourceOutcome(outcome: SyncOutcome): Promise<SyncOutcome> {
    this.currentSourceContent = outcome.record.content;
    const reloadRes = await this.engine.reloadSource(outcome.record.content);
    this.characters = reloadRes.characters;
    await this.syncExcludedToEngine();
    this.sourceMeta = {
      sha: outcome.record.sha,
      updatedAt: outcome.record.updatedAt,
      origin: outcome.record.origin,
      elementScoreCount: reloadRes.elementScoreCount,
    };
    this.store.settings.lastKnownSourceSha = outcome.record.sha;
    this.store.settings.lastKnownCharacters = this.characters.slice();
    await this.persistAndEmit();
    return outcome;
  }

  getSourceSyncCooldownRemainingMs(): number {
    if (this.lastSourceSyncAt <= 0) return 0;
    const elapsed = this.nowFn() - this.lastSourceSyncAt;
    return elapsed >= SOURCE_SYNC_COOLDOWN_MS ? 0 : SOURCE_SYNC_COOLDOWN_MS - elapsed;
  }

  async syncFromGitHubRaw(): Promise<SyncOutcome> {
    if (this.sourceSyncInFlight) {
      throw new CodedError(
        "err.source.sync_in_progress",
        undefined,
        "相性データの更新確認を実行中です。",
      );
    }
    const remainingMs = this.getSourceSyncCooldownRemainingMs();
    if (remainingMs > 0) {
      const seconds = Math.ceil(remainingMs / 1000);
      throw new CodedError(
        "err.source.cooldown",
        { seconds },
        `直前に更新確認を行いました。あと ${seconds} 秒お待ちください。`,
      );
    }

    this.sourceSyncInFlight = true;
    try {
      const outcome = await this.syncService.fetchLatestFromGitHubRaw(
        this.currentSourceContent || undefined,
      );
      this.lastSourceSyncAt = this.nowFn();
      if (!outcome.isUpdated) {
        return outcome;
      }
      return await this.applySourceOutcome(outcome);
    } finally {
      this.sourceSyncInFlight = false;
    }
  }

  async importManualSourceText(content: string): Promise<SyncOutcome> {
    const outcome = await this.syncService.importManualSource(
      content,
      this.currentSourceContent || undefined,
    );
    return await this.applySourceOutcome(outcome);
  }

  // ==========================================================================
  // App Settings & Persistence
  // ==========================================================================

  async setLocale(locale: LocaleCode): Promise<void> {
    const resolved = this.i18n.setLocale(locale);
    this.store.settings.locale = resolved;
    await this.syncExcludedToEngine();
    await this.persistAndEmit();
  }

  async setTheme(theme: ThemeMode): Promise<void> {
    this.store.settings.theme = theme;
    await this.persistAndEmit();
  }

  getEffectiveUseRaceBonus(): boolean {
    return this.transientUseRaceBonus ?? this.store.settings.useRaceBonus;
  }

  async setUseRaceBonus(enabled: boolean): Promise<void> {
    this.transientUseRaceBonus = null;
    this.store.settings.useRaceBonus = enabled;
    await this.engine.setUseRaceBonus(enabled);
    await this.persistAndEmit();
  }

  /**
   * Temporarily override useRaceBonus for the current session (e.g. when opening a shared #q= URL)
   * without overwriting the user's persisted setting in IndexedDB.
   */
  async applyTransientUseRaceBonus(enabled: boolean): Promise<void> {
    this.transientUseRaceBonus = Boolean(enabled);
    await this.engine.setUseRaceBonus(this.transientUseRaceBonus);
    this.emit();
  }

  async setInstantSearch(enabled: boolean): Promise<void> {
    this.store.settings.instantSearch = enabled;
    await this.persistAndEmit();
  }

  async setShowExcludeUntranslatedOption(enabled: boolean): Promise<void> {
    const next = Boolean(enabled);
    this.store.settings.showExcludeUntranslatedOption = next;
    if (!next && this.store.settings.excludeUntranslated) {
      this.store.settings.excludeUntranslated = false;
      await this.syncExcludedToEngine();
    }
    await this.persistAndEmit();
  }

  async setExcludeUntranslated(enabled: boolean): Promise<void> {
    this.store.settings.excludeUntranslated =
      Boolean(enabled) && this.store.settings.showExcludeUntranslatedOption;
    await this.syncExcludedToEngine();
    await this.persistAndEmit();
  }

  async setShowCharaNameEditorTab(enabled: boolean): Promise<void> {
    this.store.settings.showCharaNameEditorTab = Boolean(enabled);
    await this.persistAndEmit();
  }

  async setShowRaceNameEditorTab(enabled: boolean): Promise<void> {
    this.store.settings.showRaceNameEditorTab = Boolean(enabled);
    await this.persistAndEmit();
  }

  // ==========================================================================
  // Per-locale User Character Name Overrides
  // ==========================================================================

  async setCharaNameOverride(
    locale: NonJaLocaleCode,
    jpName: string,
    rawCustomName: string | null,
  ): Promise<{ isOverridden: boolean; savedName: string | null }> {
    const cleanJp = jpName.trim();
    if (!cleanJp) {
      return { isOverridden: false, savedName: null };
    }
    const cleanCustom = rawCustomName === null ? "" : validateCustomCharaName(rawCustomName);
    const bundled = this.i18n.getBundledCharaName(cleanJp, locale);
    const currentMap = { ...(this.store.charaNameOverrides[locale] ?? {}) };

    let isOverridden = false;
    let savedName: string | null = null;
    if (!cleanCustom || (bundled !== null && cleanCustom === bundled)) {
      delete currentMap[cleanJp];
    } else {
      currentMap[cleanJp] = cleanCustom;
      isOverridden = true;
      savedName = cleanCustom;
    }

    if (Object.keys(currentMap).length > 0) {
      this.store.charaNameOverrides[locale] = currentMap;
    } else {
      delete this.store.charaNameOverrides[locale];
    }

    this.i18n.setAllCharaOverrides(this.store.charaNameOverrides);
    if (this.i18n.getLocale() === locale && this.isExcludeUntranslatedActive()) {
      await this.syncExcludedToEngine();
    }
    await this.persistAndEmit();
    return { isOverridden, savedName };
  }

  async resetCharaNameOverride(
    locale: NonJaLocaleCode,
    jpName: string,
  ): Promise<boolean> {
    const cleanJp = jpName.trim();
    if (!cleanJp || !this.store.charaNameOverrides[locale]?.[cleanJp]) {
      return false;
    }
    await this.setCharaNameOverride(locale, cleanJp, null);
    return true;
  }

  async resetLocaleCharaNameOverrides(locale: NonJaLocaleCode): Promise<number> {
    const existing = this.store.charaNameOverrides[locale];
    const count = existing ? Object.keys(existing).length : 0;
    if (count === 0) return 0;

    delete this.store.charaNameOverrides[locale];
    this.i18n.setAllCharaOverrides(this.store.charaNameOverrides);
    if (this.i18n.getLocale() === locale && this.isExcludeUntranslatedActive()) {
      await this.syncExcludedToEngine();
    }
    await this.persistAndEmit();
    return count;
  }

  // ==========================================================================
  // Per-locale User Race Name Overrides (keyed by normalized Japanese base name)
  // ==========================================================================

  async setRaceNameOverride(
    locale: NonJaLocaleCode,
    raceName: string,
    rawCustomName: string | null,
  ): Promise<{ isOverridden: boolean; savedName: string | null }> {
    const cleanBase = normalizeRaceBaseName(raceName);
    if (!isSafeObjectKey(cleanBase)) {
      return { isOverridden: false, savedName: null };
    }
    const cleanCustom = rawCustomName === null ? "" : validateCustomRaceName(rawCustomName);
    const bundled = this.i18n.getBundledRaceName(cleanBase, locale);
    const currentMap = { ...(this.store.raceNameOverrides[locale] ?? {}) };

    let isOverridden = false;
    let savedName: string | null = null;
    if (!cleanCustom || (bundled !== null && cleanCustom === bundled)) {
      delete currentMap[cleanBase];
    } else {
      currentMap[cleanBase] = cleanCustom;
      isOverridden = true;
      savedName = cleanCustom;
    }

    if (Object.keys(currentMap).length > 0) {
      this.store.raceNameOverrides[locale] = currentMap;
    } else {
      delete this.store.raceNameOverrides[locale];
    }

    this.i18n.setAllRaceOverrides(this.store.raceNameOverrides);
    await this.persistAndEmit();
    return { isOverridden, savedName };
  }

  async resetRaceNameOverride(
    locale: NonJaLocaleCode,
    raceName: string,
  ): Promise<boolean> {
    const cleanBase = normalizeRaceBaseName(raceName);
    if (!cleanBase || !this.store.raceNameOverrides[locale]?.[cleanBase]) {
      return false;
    }
    await this.setRaceNameOverride(locale, cleanBase, null);
    return true;
  }

  async resetLocaleRaceNameOverrides(locale: NonJaLocaleCode): Promise<number> {
    const existing = this.store.raceNameOverrides[locale];
    const count = existing ? Object.keys(existing).length : 0;
    if (count === 0) return 0;

    delete this.store.raceNameOverrides[locale];
    this.i18n.setAllRaceOverrides(this.store.raceNameOverrides);
    await this.persistAndEmit();
    return count;
  }

  async requestPersistentStorage(): Promise<boolean | null> {
    const persisted = await this.storage.requestPersistentStorage();
    this.persistence = { backend: this.storage.getBackend(), persisted };
    this.emit();
    return persisted;
  }

  // ==========================================================================
  // Profiles
  // ==========================================================================

  async createProfile(
    name: string,
    characters: Iterable<string> = [],
    note?: string,
  ): Promise<UserProfile> {
    const profile = this.profileService.createProfile(name, characters, note);
    await this.persistAndEmit();
    return profile;
  }

  async updateProfileCharacters(
    id: string,
    characters: Iterable<string>,
    note?: string,
  ): Promise<UserProfile> {
    const profile = this.profileService.updateProfileCharacters(id, characters, note);
    if (this.store.activeExcludeProfileId === id) {
      await this.syncExcludedToEngine();
    }
    await this.persistAndEmit();
    return profile;
  }

  async renameProfile(id: string, newName: string): Promise<UserProfile> {
    const profile = this.profileService.renameProfile(id, newName);
    if (this.store.activeExcludeProfileId === id) {
      await this.syncExcludedToEngine();
    }
    await this.persistAndEmit();
    return profile;
  }

  private resolveUniqueProfileName(baseName: string): string {
    const fitWithSuffix = (base: string, suffix: string): string => {
      const maxBase = Math.max(
        1,
        MAX_PROFILE_NAME_LENGTH - countProfileNameChars(suffix),
      );
      return `${Array.from(base).slice(0, maxBase).join("").trim()}${suffix}`;
    };

    let targetName = Array.from(baseName)
      .slice(0, MAX_PROFILE_NAME_LENGTH)
      .join("")
      .trim();
    let suffix = 2;
    while (this.profileService.findProfileByName(targetName)) {
      targetName = fitWithSuffix(baseName, ` (${suffix++})`);
    }
    return targetName;
  }

  getProfileDisplayName(id: string): string | null {
    const userProf = this.profileService.getProfile(id);
    if (userProf) return userProf.name;
    const preset = this.rawPresetById.get(id);
    if (preset) return this.i18n.tr(preset.i18nKey);
    return null;
  }

  async duplicateProfile(id: string, newName?: string): Promise<UserProfile> {
    const preset = this.getEffectivePresetProfile(id);
    if (preset) {
      const baseName = newName !== undefined ? newName : this.i18n.tr(preset.i18nKey);
      const targetName =
        newName !== undefined ? baseName : this.resolveUniqueProfileName(baseName);
      return await this.createProfile(targetName, preset.characters);
    }
    const profile = this.profileService.duplicateProfile(id, newName);
    await this.persistAndEmit();
    return profile;
  }

  async deleteProfile(id: string): Promise<boolean> {
    const wasActive = this.store.activeExcludeProfileId === id;
    const deleted = this.profileService.deleteProfile(id);
    if (deleted) {
      if (wasActive) {
        await this.syncExcludedToEngine();
      }
      await this.persistAndEmit();
    }
    return deleted;
  }

  async setActiveExcludeProfile(id: string | null): Promise<void> {
    this.profileService.setActiveExcludeProfile(id);
    await this.syncExcludedToEngine();
    await this.persistAndEmit();
  }

  async appendCharactersToProfile(
    id: string,
    characters: Iterable<string>,
    alsoActivate = false,
  ): Promise<{ profile: UserProfile; addedCount: number }> {
    const res = this.profileService.appendCharacters(id, characters);
    if (alsoActivate) {
      this.profileService.setActiveExcludeProfile(id);
    }
    if (this.store.activeExcludeProfileId === id) {
      await this.syncExcludedToEngine();
    }
    await this.persistAndEmit();
    return res;
  }

  resolveSlotDomain(spec: SlotDomainSpec): string[] {
    return this.profileService.resolveSlotDomain(spec, this.availableCharacters);
  }

  // ==========================================================================
  // G1 Races (Patch-based)
  // ==========================================================================

  async setCharacterG1Races(
    chara: string,
    races: Iterable<string>,
  ): Promise<{ isOverridden: boolean }> {
    const res = this.g1Service.setCharacterRaces(chara, races);
    await this.engine.setRaceMap(this.g1Service.getEffectiveRaceMap());
    await this.persistAndEmit();
    return res;
  }

  async resetCharacterG1Races(chara: string): Promise<boolean> {
    const changed = this.g1Service.resetCharacterRaces(chara);
    if (changed) {
      await this.engine.setRaceMap(this.g1Service.getEffectiveRaceMap());
      await this.persistAndEmit();
    }
    return changed;
  }

  async resetAllG1Overrides(): Promise<number> {
    const count = this.g1Service.resetAllOverrides();
    if (count > 0) {
      await this.engine.setRaceMap(this.g1Service.getEffectiveRaceMap());
      await this.persistAndEmit();
    }
    return count;
  }

  getG1RegistrationProgress(
    targetCharacters: readonly string[] = this.characters,
  ): RegistrationProgress {
    return this.g1Service.getRegistrationProgress(targetCharacters);
  }

  getSamePeriodRaces(raceName: string): readonly string[] {
    return this.g1Service.getSamePeriodRaces(raceName);
  }

  findG1PeriodConflicts(races: Iterable<string>): PeriodConflict[] {
    return this.g1Service.findPeriodConflicts(races);
  }

  // ==========================================================================
  // Saved Search Queries
  // ==========================================================================

  async saveSearchQuery(
    input: Omit<SavedSearchQuery, "id" | "updatedAt">,
  ): Promise<SavedSearchQuery> {
    const query: SavedSearchQuery = {
      ...input,
      id: createId(),
      updatedAt: new Date().toISOString(),
    };
    this.store.savedQueries = [query, ...this.store.savedQueries];
    await this.persistAndEmit();
    return query;
  }

  async deleteSearchQuery(id: string): Promise<boolean> {
    const before = this.store.savedQueries.length;
    this.store.savedQueries = this.store.savedQueries.filter((q) => q.id !== id);
    if (this.store.savedQueries.length !== before) {
      await this.persistAndEmit();
      return true;
    }
    return false;
  }

  // ==========================================================================
  // Portability (JSON Backup / Compact Share Codes)
  // ==========================================================================

  exportBackup(): string {
    return exportBackupJson(this.store);
  }

  async importBackup(
    jsonText: string,
    mode: "replace" | "merge" = "merge",
  ): Promise<ImportResult> {
    const result = importBackupJson(jsonText, this.store, mode);
    this.store = result.store;
    this.transientUseRaceBonus = null;
    this.i18n.setLocale(this.store.settings.locale);
    this.i18n.setAllCharaOverrides(this.store.charaNameOverrides);
    this.i18n.setAllRaceOverrides(this.store.raceNameOverrides);
    await this.engine.setUseRaceBonus(this.store.settings.useRaceBonus);
    await this.engine.setRaceMap(this.g1Service.getEffectiveRaceMap());
    await this.syncExcludedToEngine();
    await this.persistAndEmit();
    return result;
  }

  encodeProfileShareCode(profileId: string): string {
    const prof =
      this.profileService.getProfile(profileId) ??
      this.getEffectivePresetProfile(profileId);
    if (!prof) {
      throw new CodedError(
        "err.profile.not_found",
        undefined,
        `プロファイルが見つかりません: ${profileId}`,
      );
    }
    return encodeProfileShareCode(prof.characters, CHARACTER_ID_LEDGER);
  }

  encodeCharacterSelectionShareCode(characters: Iterable<string>): string {
    return encodeProfileShareCode(characters, CHARACTER_ID_LEDGER);
  }

  decodeProfileShareCode(code: string): SharedProfilePayload {
    return decodeProfileShareCode(code, CHARACTER_ID_LEDGER);
  }

  /**
   * Apply a decoded character-selection share code onto an existing profile.
   */
  async applyShareCodeToProfile(
    profileId: string,
    code: string,
  ): Promise<{ profile: UserProfile; unknownIdCount: number }> {
    const decoded = decodeProfileShareCode(code, CHARACTER_ID_LEDGER);
    const profile = await this.updateProfileCharacters(profileId, decoded.characters);
    return { profile, unknownIdCount: decoded.unknownIdCount };
  }

  /**
   * Import a character-selection share code as a newly created profile.
   */
  async importProfileShareCode(
    code: string,
    profileName?: string,
  ): Promise<{ profile: UserProfile; unknownIdCount: number }> {
    const decoded = decodeProfileShareCode(code, CHARACTER_ID_LEDGER);
    const defaultName = this.i18n.tr("profile.default_shared_name");
    const baseName = (profileName ?? "").trim() || defaultName;

    const targetName = this.resolveUniqueProfileName(baseName);
    const profile = await this.createProfile(targetName, decoded.characters);
    return { profile, unknownIdCount: decoded.unknownIdCount };
  }

  dispose(): void {
    this.engine.dispose();
    this.storage.close();
    this.listeners.clear();
  }
}

export type { SourceDiff };
