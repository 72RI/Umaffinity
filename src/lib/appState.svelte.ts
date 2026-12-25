/**
 * Thin Svelte 5 Runes bridge over the framework-agnostic AppController.
 * Replace src/ui/* freely without touching src/engine, src/store, src/i18n, or src/sync.
 */

import { registerSW } from "virtual:pwa-register";
import {
  buildLocalePathname,
  detectBrowserLocale,
  getLocaleFromPathname,
  isSupportedLocale,
  LOCALE_HTML_LANG,
  type HelpDocId,
  type HelpPageDoc,
  type LocaleCode,
  type TranslationNoticeDoc,
} from "../i18n";
import {
  AppController,
  type AppSnapshot,
  type ThemeMode,
} from "../store";
import {
  consumeExtendLocaleHandoff,
  detectAppMode,
  getAppBasePath,
  isExtendPathname,
  type AppMode,
} from "./appMode";

function detectInitialUrlLocale(appMode: AppMode): LocaleCode | null {
  if (appMode === "extend") {
    return consumeExtendLocaleHandoff();
  }
  if (typeof window !== "undefined") {
    const fromPath = getLocaleFromPathname(
      window.location.pathname,
      getAppBasePath(),
    );
    if (fromPath) return fromPath;
  }
  if (typeof document !== "undefined") {
    const attr = document.documentElement.dataset.pageLocale;
    if (isSupportedLocale(attr)) return attr;
  }
  return null;
}

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface ToastItem {
  id: number;
  message: string;
  tone: "info" | "success" | "warning" | "error";
  actions?: ToastAction[];
}

export interface ConfirmDialogOptions {
  message: string;
  title?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "primary" | "danger";
}

export interface PromptDialogOptions {
  message: string;
  title?: string;
  defaultValue?: string;
  placeholder?: string;
  maxLength?: number;
  confirmLabel?: string;
  cancelLabel?: string;
}

export type ActiveDialogState =
  | {
      id: number;
      kind: "confirm";
      title?: string;
      message: string;
      confirmLabel?: string;
      cancelLabel?: string;
      tone: "primary" | "danger";
      resolve: (confirmed: boolean) => void;
    }
  | {
      id: number;
      kind: "prompt";
      title?: string;
      message: string;
      defaultValue: string;
      placeholder?: string;
      maxLength?: number;
      confirmLabel?: string;
      cancelLabel?: string;
      resolve: (value: string | null) => void;
    };

class ReactiveAppBridge {
  readonly appMode: AppMode = detectAppMode(getAppBasePath());
  private readonly initialUrlLocale = detectInitialUrlLocale(this.appMode);
  readonly controller = new AppController({
    baseDataUrl: `${getAppBasePath()}data`,
    initialLocale: this.initialUrlLocale ?? detectBrowserLocale(),
  });
  snap = $state<AppSnapshot>(this.controller.getSnapshot());
  toasts = $state<ToastItem[]>([]);
  activeDialog = $state<ActiveDialogState | null>(null);
  pwaNeedRefresh = $state(false);
  pwaOfflineReady = $state(false);
  /** Session-only Danger Zone flag (Toggle 3): resets to false on page reload or when Tab 4 / non-ja is disabled. */
  allowEditExistingCharaNames = $state(false);

  private nextToastId = 1;
  private nextDialogId = 1;
  private dialogQueue: ActiveDialogState[] = [];
  private updateSWFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
  private unsubscribeController: (() => void) | null = null;
  private mediaQuery: MediaQueryList | null = null;

  constructor() {
    this.unsubscribeController = this.controller.subscribe((next) => {
      this.snap = next;
      if (next.locale === "ja" || !next.settings.showCharaNameEditorTab) {
        this.allowEditExistingCharaNames = false;
      }
      this.applyThemeToDocument(next.settings.theme);
      this.syncDocumentMetadata(next.locale);
      // If already on a localized subpath (e.g. /ja/) and locale changed (e.g. via backup import), keep URL in sync.
      // Never rewrite /extend/ URLs to /{locale}/.
      if (
        this.appMode !== "extend" &&
        next.initialized &&
        typeof window !== "undefined" &&
        !isExtendPathname(window.location.pathname, getAppBasePath())
      ) {
        const pathLocale = getLocaleFromPathname(
          window.location.pathname,
          getAppBasePath(),
        );
        if (pathLocale !== null && pathLocale !== next.locale) {
          this.syncUrlToLocale(next.locale);
        }
      }
    });
  }

  tr(key: string, params?: Record<string, string | number>): string {
    void this.snap.locale;
    return this.controller.i18n.tr(key, params);
  }

  trChara(name: string): string {
    void this.snap.locale;
    void this.snap.version;
    return this.controller.i18n.trChara(name);
  }

  getBundledCharaName(name: string): string | null {
    void this.snap.locale;
    return this.controller.i18n.getBundledCharaName(name);
  }

  getUserCharaOverride(name: string): string | null {
    void this.snap.locale;
    void this.snap.version;
    return this.controller.i18n.getUserCharaOverride(name);
  }

  hasBundledCharaTranslation(name: string): boolean {
    void this.snap.locale;
    return this.controller.i18n.hasBundledCharaTranslation(name);
  }

  isCharaTranslated(name: string): boolean {
    void this.snap.locale;
    void this.snap.version;
    return this.controller.i18n.isCharaTranslated(name);
  }

  setAllowEditExistingCharaNames(enabled: boolean): void {
    this.allowEditExistingCharaNames =
      Boolean(enabled) &&
      this.snap.locale !== "ja" &&
      this.snap.settings.showCharaNameEditorTab;
  }

  trRace(name: string): string {
    void this.snap.locale;
    void this.snap.version;
    return this.controller.i18n.trRace(name);
  }

  getUserRaceOverride(name: string): string | null {
    void this.snap.locale;
    void this.snap.version;
    return this.controller.i18n.getUserRaceOverride(name);
  }

  trGrade(name: string): string {
    void this.snap.locale;
    return this.controller.i18n.trGrade(name);
  }

  trPeriod(name: string): string {
    void this.snap.locale;
    return this.controller.i18n.trPeriod(name);
  }

  trKanaRow(name: string): string {
    void this.snap.locale;
    return this.controller.i18n.trKanaRow(name);
  }

  formatError(err: unknown): string {
    void this.snap.locale;
    return this.controller.i18n.formatError(err);
  }

  getHelpPage(pageId: HelpDocId): HelpPageDoc {
    void this.snap.locale;
    return this.controller.i18n.getHelpPage(pageId);
  }

  getTranslationNotice(): TranslationNoticeDoc | null {
    void this.snap.locale;
    return this.controller.i18n.getTranslationNotice();
  }

  async init(): Promise<void> {
    this.setupThemeMediaListener();
    this.setupPwaRegistration();

    const { syncOutcome, newCharactersSinceLastVisit } =
      await this.controller.bootstrap({ urlLocale: this.initialUrlLocale });
    this.applyThemeToDocument(this.snap.settings.theme);
    this.syncDocumentMetadata(this.snap.locale);

    // Automatically request persistent storage in the background when IndexedDB is active and not yet persisted
    if (
      this.snap.persistence.backend === "indexeddb" &&
      this.snap.persistence.persisted === false
    ) {
      void this.controller.requestPersistentStorage().catch(() => {
        // Ignore in restricted or unsupported browser contexts
      });
    }

    if (syncOutcome.diff.updatedCharacters.length > 0) {
      const names = syncOutcome.diff.updatedCharacters
        .map((c) => this.controller.i18n.trChara(c))
        .join(", ");
      this.pushToast(
        this.controller.i18n.tr("toast.compat_updated", { names }),
        "info",
        4500,
      );
    }

    if (newCharactersSinceLastVisit.length > 0) {
      this.notifyNewCharacters(newCharactersSinceLastVisit);
    }
  }

  notifyNewCharacters(added: string[]): void {
    const names = added.map((c) => this.controller.i18n.trChara(c)).join(", ");
    const targetId =
      this.snap.activeExcludeProfileId ?? this.snap.profiles[0]?.id ?? null;

    this.pushToast(
      this.controller.i18n.tr("toast.new_chara_added", { names }),
      "info",
      0,
      targetId
        ? [
            {
              label: this.controller.i18n.tr("toast.add_to_exclude"),
              onClick: async () => {
                const res = await this.controller.appendCharactersToProfile(
                  targetId,
                  added,
                  true,
                );
                this.pushToast(
                  this.controller.i18n.tr("toast.added_to_exclude_done", {
                    profile: res.profile.name,
                    count: res.addedCount,
                  }),
                  "success",
                  3500,
                );
              },
            },
          ]
        : undefined,
    );
  }

  pushToast(
    message: string,
    tone: ToastItem["tone"] = "info",
    durationMs = 3000,
    actions?: ToastAction[],
  ): number {
    const id = this.nextToastId++;
    this.toasts = [...this.toasts, { id, message, tone, actions }];
    if (durationMs > 0) {
      setTimeout(() => this.dismissToast(id), durationMs);
    }
    return id;
  }

  dismissToast(id: number): void {
    this.toasts = this.toasts.filter((t) => t.id !== id);
  }

  private enqueueDialog(dialog: ActiveDialogState): void {
    if (!this.activeDialog) {
      this.activeDialog = dialog;
    } else {
      this.dialogQueue.push(dialog);
    }
  }

  confirm(options: string | ConfirmDialogOptions): Promise<boolean> {
    const normalized: ConfirmDialogOptions =
      typeof options === "string" ? { message: options } : options;
    return new Promise<boolean>((resolve) => {
      this.enqueueDialog({
        id: this.nextDialogId++,
        kind: "confirm",
        title: normalized.title,
        message: normalized.message,
        confirmLabel: normalized.confirmLabel,
        cancelLabel: normalized.cancelLabel,
        tone: normalized.tone ?? "primary",
        resolve,
      });
    });
  }

  prompt(options: string | PromptDialogOptions): Promise<string | null> {
    const normalized: PromptDialogOptions =
      typeof options === "string" ? { message: options } : options;
    return new Promise<string | null>((resolve) => {
      this.enqueueDialog({
        id: this.nextDialogId++,
        kind: "prompt",
        title: normalized.title,
        message: normalized.message,
        defaultValue: normalized.defaultValue ?? "",
        placeholder: normalized.placeholder,
        maxLength: normalized.maxLength,
        confirmLabel: normalized.confirmLabel,
        cancelLabel: normalized.cancelLabel,
        resolve,
      });
    });
  }

  resolveActiveDialog(result: boolean | string | null): void {
    const current = this.activeDialog;
    if (!current) return;
    this.activeDialog = this.dialogQueue.shift() ?? null;
    if (current.kind === "confirm") {
      current.resolve(Boolean(result));
    } else {
      current.resolve(typeof result === "string" ? result : null);
    }
  }

  async setLocale(locale: LocaleCode): Promise<void> {
    await this.controller.setLocale(locale);
    this.syncUrlToLocale(this.snap.locale);
  }

  private syncDocumentMetadata(locale: LocaleCode): void {
    if (typeof document === "undefined") return;
    document.documentElement.lang = LOCALE_HTML_LANG[locale] ?? locale;
    document.title = this.controller.i18n.tr("seo.title");
  }

  private syncUrlToLocale(locale: LocaleCode): void {
    if (this.appMode === "extend") return;
    if (typeof window === "undefined" || !window.history?.replaceState) return;
    if (isExtendPathname(window.location.pathname, getAppBasePath())) return;
    try {
      const targetPath = buildLocalePathname(locale, getAppBasePath());
      const nextUrl = `${targetPath}${window.location.search}${window.location.hash}`;
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentUrl) {
        window.history.replaceState(window.history.state, "", nextUrl);
      }
    } catch {
      // Ignore in restricted history contexts
    }
  }

  async applyPwaUpdate(): Promise<void> {
    if (this.updateSWFn) {
      await this.updateSWFn(true);
    }
  }

  private setupPwaRegistration(): void {
    if (typeof window === "undefined") return;
    try {
      this.updateSWFn = registerSW({
        immediate: true,
        onNeedRefresh: () => {
          this.pwaNeedRefresh = true;
          this.pushToast(
            this.tr("toast.pwa_update_available"),
            "info",
            0,
            [
              {
                label: this.tr("toast.pwa_update_action"),
                onClick: () => this.applyPwaUpdate(),
              },
            ],
          );
        },
        onOfflineReady: () => {
          this.pwaOfflineReady = true;
        },
      });
    } catch {
      // Ignored in dev or non-SW environments
    }
  }

  private setupThemeMediaListener(): void {
    if (typeof window === "undefined" || !window.matchMedia) return;
    this.mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    this.mediaQuery.addEventListener("change", () => {
      if (this.snap.settings.theme === "system") {
        this.applyThemeToDocument("system");
      }
    });
  }

  private applyThemeToDocument(mode: ThemeMode): void {
    if (typeof document === "undefined") return;
    const isDark =
      mode === "dark" ||
      (mode === "system" && Boolean(this.mediaQuery?.matches));
    document.documentElement.classList.toggle("dark", isDark);
  }

  dispose(): void {
    const pending: ActiveDialogState[] = [];
    if (this.activeDialog) pending.push(this.activeDialog);
    pending.push(...this.dialogQueue);
    this.activeDialog = null;
    this.dialogQueue = [];
    for (const dlg of pending) {
      if (dlg.kind === "confirm") dlg.resolve(false);
      else dlg.resolve(null);
    }
    this.unsubscribeController?.();
    this.controller.dispose();
  }
}

export const appBridge = new ReactiveAppBridge();
