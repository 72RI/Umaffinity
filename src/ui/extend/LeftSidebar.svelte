<script lang="ts">
  import {
    getNodeCountForDepth,
    getSubtreeCountForDepth,
    type SearchObjective,
  } from "../../engine";
  import { SUPPORTED_LOCALES, type LocaleCode } from "../../i18n";
  import { appBridge } from "../../lib/appState.svelte";
  import { saveBackupViaFilePicker, type ThemeMode } from "../../store";

  export interface SearchControlsConfig {
    depth: number;
    onDepthChange: (d: number) => void;
    objective: SearchObjective;
    onObjectiveChange: (o: SearchObjective) => void;
    allowDuplicates: boolean;
    onAllowDuplicatesChange: (v: boolean) => void;
    maxResultsInput: string;
    onMaxResultsInput: (raw: string) => void;
    onMaxResultsBlur: () => void;
    maxPerParentInput: string;
    onMaxPerParentInput: (raw: string) => void;
    onMaxPerParentBlur: () => void;
    minResults: number;
    maxResultsLimit: number;
    maxResultsCurrent: number;
    hasRoot: boolean;
    onResetAll: () => void;
    onCopyShareUrl: () => void;
  }

  interface Props {
    open: boolean;
    onClose: () => void;
    searchControls?: SearchControlsConfig | null;
  }

  let { open, onClose, searchControls = null }: Props = $props();

  const DEPTH_CHOICES = [2, 3, 4, 5, 6] as const;
  let backupFileInput: HTMLInputElement | undefined = $state();

  async function onLocaleChange(nextLocale: LocaleCode): Promise<void> {
    await appBridge.setLocale(nextLocale);
    appBridge.pushToast(
      appBridge.tr("toast.language_changed", {
        language: SUPPORTED_LOCALES[nextLocale] ?? nextLocale,
      }),
      "info",
      2500,
    );
  }

  async function onExportBackup(): Promise<void> {
    const json = appBridge.controller.exportBackup();
    try {
      const saved = await saveBackupViaFilePicker(json, "umaffinity-backup.json");
      if (saved) {
        appBridge.pushToast(appBridge.tr("toast.backup_saved"), "success");
      }
    } catch (err) {
      appBridge.pushToast(appBridge.formatError(err), "error", 5000);
    }
  }

  async function onImportBackupFile(e: Event): Promise<void> {
    const input = e.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const res = await appBridge.controller.importBackup(text, "merge");
      appBridge.pushToast(
        appBridge.tr("toast.backup_imported", {
          profiles: res.importedProfiles,
          g1: res.importedG1Overrides,
        }),
        "success",
        4000,
      );
    } catch (err) {
      appBridge.pushToast(appBridge.formatError(err), "error", 5000);
    }
  }

  function onWindowKeydown(e: KeyboardEvent): void {
    if (!open || appBridge.activeDialog) return;
    if (e.key === "Escape") {
      onClose();
    }
  }
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#if open}
  <!-- Desktop: modeless overlay drawer (no dark backdrop so canvas updates live). Mobile: top collapsible drawer above canvas. -->
  <aside
    aria-label={appBridge.tr("drawer.left_title")}
    class="w-full border-b border-slate-200 bg-white px-3.5 py-3 text-xs shadow-sm lg:fixed lg:bottom-14 lg:left-2.5 lg:top-[62px] lg:z-[25] lg:w-80 lg:overflow-y-auto lg:rounded-xl lg:border lg:border-slate-200/90 lg:bg-white/95 lg:shadow-2xl lg:backdrop-blur-md dark:border-slate-800 dark:bg-slate-900 dark:lg:border-slate-700/90 dark:lg:bg-slate-900/95"
  >
    <div class="mb-3 flex items-center justify-between border-b border-slate-100 pb-2 dark:border-slate-800">
      <h2 class="text-xs font-extrabold tracking-tight text-slate-800 dark:text-slate-100">
        {appBridge.tr("drawer.left_title")}
      </h2>
      <button
        type="button"
        class="rounded-md px-1.5 py-0.5 text-sm leading-none text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:hover:bg-slate-800 dark:hover:text-slate-100"
        aria-label={appBridge.tr("drawer.close_aria")}
        title={appBridge.tr("drawer.close_aria")}
        onclick={onClose}
      >
        ×
      </button>
    </div>

    <div class="flex flex-col gap-4">
      {#if searchControls}
        {@const sc = searchControls}
        <!-- Section 1: Search Conditions -->
        <section class="flex flex-col gap-2.5">
          <h3 class="text-[11px] font-bold uppercase tracking-wider text-cyan-700 dark:text-cyan-400">
            {appBridge.tr("drawer.section_search")}
          </h3>

          <label class="flex flex-col gap-1">
            <span class="font-semibold text-slate-600 dark:text-slate-400">
              {appBridge.tr("tree.depth_label")}
            </span>
            <select
              value={sc.depth}
              onchange={(e) => sc.onDepthChange(Number(e.currentTarget.value))}
              class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950"
            >
              {#each DEPTH_CHOICES as d (d)}
                <option value={d}>
                  {appBridge.tr("tree.depth_option", {
                    depth: d,
                    nodes: getNodeCountForDepth(d),
                    subtrees: getSubtreeCountForDepth(d),
                  })}
                </option>
              {/each}
            </select>
          </label>

          <label class="flex flex-col gap-1">
            <span class="font-semibold text-slate-600 dark:text-slate-400">
              {appBridge.tr("tree.objective_label")}
            </span>
            <select
              value={sc.objective}
              onchange={(e) => sc.onObjectiveChange(e.currentTarget.value as SearchObjective)}
              class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="total">{appBridge.tr("tree.objective_total")}</option>
              <option value="child-first">{appBridge.tr("tree.objective_child_first")}</option>
              <option value="min-151">{appBridge.tr("tree.objective_min_151")}</option>
            </select>
            {#if sc.depth <= 2}
              <span class="text-[10.5px] text-slate-500 dark:text-slate-400">
                {appBridge.tr("tree.objective_depth_hint")}
              </span>
            {/if}
          </label>

          <label
            class="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 p-2 dark:border-slate-800 dark:bg-slate-950/60"
            title={appBridge.tr("tree.allow_dup_tip")}
          >
            <input
              type="checkbox"
              checked={sc.allowDuplicates}
              onchange={(e) => sc.onAllowDuplicatesChange(e.currentTarget.checked)}
              class="mt-0.5 accent-cyan-600"
            />
            <span class="leading-snug">{appBridge.tr("search.allow_dup")}</span>
          </label>

          <div class="grid grid-cols-2 gap-2">
            <label class="flex flex-col gap-1">
              <span class="truncate text-slate-600 dark:text-slate-400">
                {appBridge.tr("search.max_results")}
              </span>
              <input
                type="text"
                inputmode="numeric"
                value={sc.maxResultsInput}
                oninput={(e) => sc.onMaxResultsInput(e.currentTarget.value)}
                onblur={sc.onMaxResultsBlur}
                title={appBridge.tr("search.range_tip", {
                  min: sc.minResults,
                  max: sc.maxResultsLimit,
                })}
                class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
            <label class="flex flex-col gap-1">
              <span class="truncate text-slate-600 dark:text-slate-400">
                {appBridge.tr("search.max_parents")}
              </span>
              <input
                type="text"
                inputmode="numeric"
                value={sc.maxPerParentInput}
                oninput={(e) => sc.onMaxPerParentInput(e.currentTarget.value)}
                onblur={sc.onMaxPerParentBlur}
                title={appBridge.tr("search.range_tip", {
                  min: 1,
                  max: sc.maxResultsCurrent,
                })}
                class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </label>
          </div>

          <div class="grid grid-cols-2 gap-2 pt-0.5">
            <button
              type="button"
              class="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
              onclick={sc.onResetAll}
            >
              {appBridge.tr("search.reset_all")}
            </button>
            <button
              type="button"
              disabled={!sc.hasRoot}
              class="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:hover:bg-slate-800"
              onclick={sc.onCopyShareUrl}
            >
              {appBridge.tr("search.copy_url")}
            </button>
          </div>
        </section>

        <hr class="border-slate-100 dark:border-slate-800" />
      {/if}

      <!-- Section 2: Global Settings -->
      <section class="flex flex-col gap-2.5">
        <h3 class="text-[11px] font-bold uppercase tracking-wider text-cyan-700 dark:text-cyan-400">
          {appBridge.tr("drawer.section_global")}
        </h3>

        <label class="flex flex-col gap-1">
          <span class="font-semibold text-slate-600 dark:text-slate-400">
            {appBridge.tr("settings.exclude_label")}
          </span>
          <select
            value={appBridge.snap.activeExcludeProfileId ?? ""}
            onchange={(e) =>
              appBridge.controller.setActiveExcludeProfile(
                e.currentTarget.value || null,
              )}
            class="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          >
            <option value="">
              {appBridge.tr("settings.exclude_none", {
                count: appBridge.snap.visibleCharacters.length,
              })}
            </option>
            {#each appBridge.snap.profiles as prof (prof.id)}
              <option value={prof.id}>{prof.name} (-{prof.characters.length})</option>
            {/each}
          </select>
        </label>

        <label class="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 p-2 dark:border-slate-800 dark:bg-slate-950/60">
          <input
            type="checkbox"
            checked={appBridge.snap.effectiveUseRaceBonus}
            onchange={(e) =>
              appBridge.controller.setUseRaceBonus(e.currentTarget.checked)}
            class="mt-0.5 accent-cyan-600"
          />
          <span class="leading-snug">{appBridge.tr("menu.race_bonus")}</span>
        </label>

        {#if appBridge.snap.locale !== "ja" && appBridge.snap.settings.showExcludeUntranslatedOption}
          <label class="flex cursor-pointer items-start gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 p-2 dark:border-slate-800 dark:bg-slate-950/60">
            <input
              type="checkbox"
              checked={appBridge.snap.settings.excludeUntranslated}
              onchange={(e) =>
                appBridge.controller.setExcludeUntranslated(
                  e.currentTarget.checked,
                )}
              class="mt-0.5 accent-cyan-600"
            />
            <span class="leading-snug">{appBridge.tr("search.exclude_untranslated")}</span>
          </label>
        {/if}
      </section>

      <hr class="border-slate-100 dark:border-slate-800" />

      <!-- Section 3: Data & Display -->
      <section class="flex flex-col gap-2.5">
        <h3 class="text-[11px] font-bold uppercase tracking-wider text-cyan-700 dark:text-cyan-400">
          {appBridge.tr("drawer.section_app")}
        </h3>

        <div class="grid grid-cols-2 gap-2">
          <button
            type="button"
            class="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            onclick={onExportBackup}
          >
            {appBridge.tr("settings.export_json")}
          </button>
          <button
            type="button"
            class="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
            onclick={() => backupFileInput?.click()}
          >
            {appBridge.tr("settings.import_json")}
          </button>
        </div>

        <div class="grid grid-cols-2 gap-2">
          <label class="flex flex-col gap-1">
            <span class="truncate text-slate-600 dark:text-slate-400">
              {appBridge.tr("menu.language")}
            </span>
            <select
              aria-label={appBridge.tr("menu.language")}
              value={appBridge.snap.locale}
              onchange={(e) => onLocaleChange(e.currentTarget.value as LocaleCode)}
              class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              {#each Object.entries(SUPPORTED_LOCALES) as [code, label] (code)}
                <option value={code}>{label}</option>
              {/each}
            </select>
          </label>
          <label class="flex flex-col gap-1">
            <span class="truncate text-slate-600 dark:text-slate-400">
              {appBridge.tr("settings.theme_aria")}
            </span>
            <select
              aria-label={appBridge.tr("settings.theme_aria")}
              value={appBridge.snap.settings.theme}
              onchange={(e) =>
                appBridge.controller.setTheme(e.currentTarget.value as ThemeMode)}
              class="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
            >
              <option value="system">{appBridge.tr("settings.theme_system")}</option>
              <option value="light">{appBridge.tr("settings.theme_light")}</option>
              <option value="dark">{appBridge.tr("settings.theme_dark")}</option>
            </select>
          </label>
        </div>
      </section>
    </div>

    <input
      bind:this={backupFileInput}
      type="file"
      accept=".json,application/json"
      class="hidden"
      onchange={onImportBackupFile}
    />
  </aside>
{/if}
