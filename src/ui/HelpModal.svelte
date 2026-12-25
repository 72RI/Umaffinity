<script lang="ts">
  import type { HelpModalTabId, HelpPageId } from "../i18n";
  import { appBridge } from "../lib/appState.svelte";

  interface Props {
    activeTab: HelpModalTabId;
    onTabChange: (tab: HelpModalTabId) => void;
    onClose: () => void;
  }

  let { activeTab, onTabChange, onClose }: Props = $props();

  const effectiveTab = $derived<HelpModalTabId>(
    activeTab === "translation" && appBridge.snap.locale === "ja"
      ? "search"
      : activeTab,
  );

  const tabs = $derived.by((): readonly { id: HelpModalTabId; labelKey: string }[] => {
    const base: { id: HelpModalTabId; labelKey: string }[] = [
      { id: "search", labelKey: "help.tab_search" },
      { id: "profiles", labelKey: "help.tab_profiles" },
      { id: "g1", labelKey: "help.tab_g1" },
    ];
    if (appBridge.snap.locale !== "ja") {
      base.push({ id: "translation", labelKey: "help.tab_translation" });
    }
    return base;
  });

  const doc = $derived(
    effectiveTab === "translation"
      ? null
      : effectiveTab === "search" && appBridge.appMode === "extend"
        ? appBridge.getHelpPage("searchExtended")
        : appBridge.getHelpPage(effectiveTab as HelpPageId),
  );

  const translationNotice = $derived(appBridge.getTranslationNotice());

  const headerSubtitle = $derived(
    effectiveTab === "translation"
      ? (translationNotice?.title ?? appBridge.tr("help.tab_translation"))
      : (doc?.title ?? ""),
  );

  function onKeydown(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      onClose();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  class="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3 sm:p-4"
  role="dialog"
  aria-modal="true"
  tabindex="-1"
  aria-label={appBridge.tr("help.modal_title")}
  onkeydown={onKeydown}
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div
    class="flex max-h-[90vh] w-full max-w-3xl flex-col rounded-xl border border-slate-200 bg-slate-50 shadow-2xl dark:border-slate-700 dark:bg-slate-950"
  >
    <!-- Header -->
    <div class="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
      <h2 class="text-sm font-bold text-cyan-700 dark:text-cyan-400">
        {appBridge.tr("help.modal_title")} — {headerSubtitle}
      </h2>
      <button
        type="button"
        class="rounded px-2 py-0.5 text-sm opacity-70 hover:bg-slate-200 hover:opacity-100 dark:hover:bg-slate-800"
        aria-label={appBridge.tr("common.close")}
        onclick={onClose}
      >
        ✕
      </button>
    </div>

    <!-- 3-Page Help Switch Tabs -->
    <div class="flex flex-wrap gap-1 border-b border-slate-200 bg-white px-4 pt-2 dark:border-slate-800 dark:bg-slate-900">
      {#each tabs as tab (tab.id)}
        <button
          type="button"
          class={`border-b-2 px-3 py-1.5 text-xs font-semibold transition ${effectiveTab === tab.id ? "border-cyan-600 text-cyan-700 dark:text-cyan-400" : "border-transparent opacity-65 hover:opacity-100"}`}
          onclick={() => onTabChange(tab.id)}
        >
          {appBridge.tr(tab.labelKey)}
        </button>
      {/each}
    </div>

    <!-- Help Body -->
    <div class="flex-1 space-y-5 overflow-y-auto p-4 text-xs leading-relaxed sm:p-5">
      {#if effectiveTab === "translation" && translationNotice}
        <section class="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <h3 class="mb-2 text-xs font-bold text-cyan-700 dark:text-cyan-400">
            {translationNotice.title}
          </h3>
          <ul class="list-disc space-y-1.5 pl-5 text-slate-700 dark:text-slate-300">
            {#each translationNotice.items as item}
              <li>{item}</li>
            {/each}
          </ul>
        </section>

        <!-- Hidden Feature Visibility & Danger Zone Toggles -->
        <section class="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <h3 class="mb-2.5 text-xs font-bold text-slate-900 dark:text-slate-100">
            {appBridge.tr("translation.options_heading")}
          </h3>
          <div class="flex flex-col gap-2.5">
            <label class="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={appBridge.snap.settings.showExcludeUntranslatedOption}
                onchange={(e) =>
                  appBridge.controller.setShowExcludeUntranslatedOption(
                    e.currentTarget.checked,
                  )}
                class="accent-cyan-600"
              />
              <span>{appBridge.tr("translation.toggle_show_exclude_untranslated")}</span>
            </label>

            <div class="flex flex-col gap-2">
              <label class="flex cursor-pointer items-center gap-2 text-xs">
                <input
                  type="checkbox"
                  checked={appBridge.snap.settings.showCharaNameEditorTab}
                  onchange={(e) =>
                    appBridge.controller.setShowCharaNameEditorTab(
                      e.currentTarget.checked,
                    )}
                  class="accent-cyan-600"
                />
                <span>{appBridge.tr("translation.toggle_show_chara_editor")}</span>
              </label>

              <div class="ml-6 flex flex-col gap-2 border-l-2 border-slate-200 pl-3 dark:border-slate-700">
                <label
                  class={`flex items-center gap-2 text-xs ${appBridge.snap.settings.showCharaNameEditorTab ? "cursor-pointer" : "cursor-not-allowed opacity-50"}`}
                >
                  <input
                    type="checkbox"
                    disabled={!appBridge.snap.settings.showCharaNameEditorTab}
                    checked={appBridge.allowEditExistingCharaNames}
                    onchange={(e) =>
                      appBridge.setAllowEditExistingCharaNames(
                        e.currentTarget.checked,
                      )}
                    class="accent-rose-600"
                  />
                  <span>{appBridge.tr("translation.toggle_edit_existing_chara")}</span>
                </label>

                {#if appBridge.allowEditExistingCharaNames}
                  <p class="rounded-md border border-rose-500/40 bg-rose-50 px-3 py-2 text-[11px] leading-relaxed text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                    {appBridge.tr("translation.danger_edit_existing_warning")}
                  </p>
                {/if}
              </div>
            </div>

            <label class="flex cursor-pointer items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={appBridge.snap.settings.showRaceNameEditorTab}
                onchange={(e) =>
                  appBridge.controller.setShowRaceNameEditorTab(
                    e.currentTarget.checked,
                  )}
                class="accent-cyan-600"
              />
              <span>{appBridge.tr("translation.toggle_show_race_editor")}</span>
            </label>
          </div>
        </section>
      {:else if doc}
        <p class="rounded-lg border border-cyan-600/20 bg-cyan-50/70 p-3 text-slate-800 dark:bg-cyan-950/30 dark:text-slate-200">
          {doc.lead}
        </p>

        <!-- Quick Start -->
        <section class="rounded-lg border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <h3 class="mb-2 text-xs font-bold text-cyan-700 dark:text-cyan-400">
            {doc.quickStartHeading}
          </h3>
          <ol class="list-decimal space-y-1.5 pl-5 text-slate-700 dark:text-slate-300">
            {#each doc.quickStart as step}
              <li>{step}</li>
            {/each}
          </ol>
        </section>

        <!-- Sections -->
        {#each doc.sections as sec}
          <section class="space-y-2.5">
            <h3 class="border-b border-slate-200 pb-1 text-xs font-bold text-slate-900 dark:border-slate-800 dark:text-slate-100">
              {sec.heading}
            </h3>

            {#if sec.recipes && sec.recipes.length > 0}
              <div class="space-y-2.5">
                {#each sec.recipes as recipe}
                  <div class="rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                    <p class="mb-1.5 font-bold text-slate-900 dark:text-slate-100">
                      {recipe.goal}
                    </p>
                    <ul class="list-disc space-y-1 pl-5 text-slate-700 dark:text-slate-300">
                      {#each recipe.steps as s}
                        <li>{s}</li>
                      {/each}
                    </ul>
                    {#if recipe.note}
                      <p class="mt-2 rounded bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                        {recipe.note}
                      </p>
                    {/if}
                  </div>
                {/each}
              </div>
            {/if}

            {#if sec.items && sec.items.length > 0}
              <dl class="space-y-2 rounded-lg border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                {#each sec.items as item}
                  <div class="border-b border-slate-100 pb-2 last:border-b-0 last:pb-0 dark:border-slate-800">
                    <dt class="font-bold text-slate-900 dark:text-slate-100">{item.label}</dt>
                    <dd class="mt-0.5 text-slate-700 dark:text-slate-300">{item.detail}</dd>
                  </div>
                {/each}
              </dl>
            {/if}

            {#if sec.notes && sec.notes.length > 0}
              <ul class="list-disc space-y-1.5 rounded-lg border border-slate-200 bg-white p-3 pl-7 text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                {#each sec.notes as note}
                  <li>{note}</li>
                {/each}
              </ul>
            {/if}
          </section>
        {/each}
      {/if}
    </div>

    <!-- Footer -->
    <div class="flex justify-end border-t border-slate-200 px-4 py-2.5 dark:border-slate-800">
      <button
        type="button"
        class="rounded-lg bg-slate-800 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-700 dark:bg-slate-700 dark:hover:bg-slate-600"
        onclick={onClose}
      >
        {appBridge.tr("common.close")}
      </button>
    </div>
  </div>
</div>
