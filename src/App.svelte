<script lang="ts">
  import { onMount } from "svelte";
  import {
    APP_LICENSE_SPDX,
    APP_REPO_URL,
    DATA_SOURCE_REPO_NAME,
    DATA_SOURCE_REPO_URL,
  } from "./config/links";
  import type { HelpModalTabId, HelpPageId } from "./i18n";
  import {
    buildDefaultPathname,
    buildExtendPathname,
    clearExtendSessionAllowed,
    getAppBasePath,
    markExtendSessionAllowed,
    setExtendLocaleHandoff,
  } from "./lib/appMode";
  import { appBridge } from "./lib/appState.svelte";
  import {
    decodeSearchStateFromHash,
    extractProfileShareCodeFromHash,
    type ShareableSearchState,
  } from "./store";
  import CharaNameEditorView from "./ui/CharaNameEditorView.svelte";
  import DialogHost from "./ui/DialogHost.svelte";
  import G1EditorView from "./ui/G1EditorView.svelte";
  import HelpModal from "./ui/HelpModal.svelte";
  import ProfileView from "./ui/ProfileView.svelte";
  import RaceNameEditorView from "./ui/RaceNameEditorView.svelte";
  import ToastHost from "./ui/ToastHost.svelte";
  import type DefaultSearchViewType from "./ui/SearchView.svelte";
  import type SettingsBarType from "./ui/SettingsBar.svelte";
  import type ExtendedSearchViewType from "./ui/extend/ExtendedSearchView.svelte";
  import type LeftSidebarType from "./ui/extend/LeftSidebar.svelte";

  type ActivePageId = HelpPageId | "charaNames" | "raceNames";

  const isExtendMode = appBridge.appMode === "extend";
  const basePath = getAppBasePath();
  const extendHref = buildExtendPathname(basePath);
  const defaultHref = buildDefaultPathname(basePath);

  let activePage = $state<ActivePageId>("search");
  let showHelp = $state(false);
  let helpTab = $state<HelpModalTabId | null>(null);
  let bootError = $state<string | null>(null);
  let initialQuery = $state<ShareableSearchState | null>(null);
  let syncingSource = $state(false);
  let syncCooldownSec = $state(0);
  let syncCooldownTimer: ReturnType<typeof setInterval> | null = null;

  // Dynamically loaded mode-specific components so default mode never loads extended canvas JS.
  let DefaultSearchView = $state.raw<typeof DefaultSearchViewType | null>(null);
  let SettingsBarComp = $state.raw<typeof SettingsBarType | null>(null);
  let ExtendedSearchViewComp = $state.raw<typeof ExtendedSearchViewType | null>(null);
  let LeftSidebarComp = $state.raw<typeof LeftSidebarType | null>(null);
  let uiLoaded = $state(false);

  // Extended mode sidebars start CLOSED on initial load to give the canvas maximum space.
  let leftOpen = $state(false);
  let rightOpen = $state(false);
  let searchStatus = $state({
    count: 0,
    searching: false,
    hasError: false,
    hasRoot: false,
  });

  const isSearchFullViewport = $derived(
    isExtendMode &&
      activePage === "search" &&
      appBridge.snap.initialized &&
      uiLoaded,
  );

  const hasActiveLeftFilters = $derived(
    appBridge.snap.activeExcludeProfileId !== null ||
      appBridge.snap.effectiveUseRaceBonus ||
      (appBridge.snap.locale !== "ja" && appBridge.snap.settings.excludeUntranslated),
  );

  function stopSyncCooldownTimer(): void {
    if (syncCooldownTimer !== null) {
      clearInterval(syncCooldownTimer);
      syncCooldownTimer = null;
    }
  }

  function startSyncCooldownCountdown(): void {
    const refresh = (): void => {
      const remainingMs = appBridge.controller.getSourceSyncCooldownRemainingMs();
      syncCooldownSec = Math.ceil(remainingMs / 1000);
      if (syncCooldownSec <= 0) {
        stopSyncCooldownTimer();
      }
    };
    stopSyncCooldownTimer();
    refresh();
    if (syncCooldownSec > 0) {
      syncCooldownTimer = setInterval(refresh, 1000);
    }
  }

  async function onFetchLatestSource(): Promise<void> {
    if (syncingSource || syncCooldownSec > 0) return;
    syncingSource = true;
    try {
      const outcome = await appBridge.controller.syncFromGitHubRaw();
      startSyncCooldownCountdown();
      if (!outcome.isUpdated) {
        appBridge.pushToast(appBridge.tr("toast.source_up_to_date"), "info");
      } else {
        appBridge.pushToast(
          appBridge.tr("toast.source_updated", {
            count: appBridge.snap.characters.length,
          }),
          "success",
        );
        if (outcome.diff.addedCharacters.length > 0) {
          appBridge.notifyNewCharacters(outcome.diff.addedCharacters);
        }
      }
    } catch (err) {
      startSyncCooldownCountdown();
      appBridge.pushToast(appBridge.formatError(err), "error", 5000);
    } finally {
      syncingSource = false;
    }
  }

  function onSwitchToExtendClick(): void {
    markExtendSessionAllowed();
    if (appBridge.snap.locale !== appBridge.snap.settings.locale) {
      setExtendLocaleHandoff(appBridge.snap.locale);
    }
  }

  function onReturnToDefaultClick(): void {
    clearExtendSessionAllowed();
  }

  const showCharaEditorTab = $derived(
    appBridge.snap.locale !== "ja" &&
      appBridge.snap.settings.showCharaNameEditorTab,
  );

  const showRaceEditorTab = $derived(
    appBridge.snap.locale !== "ja" &&
      appBridge.snap.settings.showRaceNameEditorTab,
  );

  $effect(() => {
    if (!showCharaEditorTab && activePage === "charaNames") {
      activePage = "search";
    }
    if (!showRaceEditorTab && activePage === "raceNames") {
      activePage = "search";
    }
  });

  $effect(() => {
    if (appBridge.snap.locale === "ja" && helpTab === "translation") {
      helpTab = "search";
    }
  });

  function openHelp(): void {
    if (helpTab === null) {
      helpTab =
        activePage === "charaNames" || activePage === "raceNames"
          ? appBridge.snap.locale === "ja"
            ? "search"
            : "translation"
          : activePage;
    } else if (helpTab === "translation" && appBridge.snap.locale === "ja") {
      helpTab = "search";
    }
    showHelp = true;
  }

  async function loadModeComponents(): Promise<void> {
    if (isExtendMode) {
      const [extSearchMod, leftSidebarMod] = await Promise.all([
        import("./ui/extend/ExtendedSearchView.svelte"),
        import("./ui/extend/LeftSidebar.svelte"),
      ]);
      ExtendedSearchViewComp = extSearchMod.default;
      LeftSidebarComp = leftSidebarMod.default;
    } else {
      const [searchMod, settingsMod] = await Promise.all([
        import("./ui/SearchView.svelte"),
        import("./ui/SettingsBar.svelte"),
      ]);
      DefaultSearchView = searchMod.default;
      SettingsBarComp = settingsMod.default;
    }
  }

  onMount(() => {
    void (async () => {
      try {
        await Promise.all([appBridge.init(), loadModeComponents()]);
        const hash = window.location.hash;
        if (hash) {
          const decodedQuery = decodeSearchStateFromHash(hash);
          if (decodedQuery) {
            initialQuery = decodedQuery;
            const isExtendedQuery =
              (decodedQuery.depth !== undefined && decodedQuery.depth > 2) ||
              (decodedQuery.objective !== undefined &&
                decodedQuery.objective !== "total");
            if (!isExtendMode && isExtendedQuery) {
              appBridge.pushToast(
                appBridge.tr("toast.extend_share_query"),
                "info",
                0,
                [
                  {
                    label: appBridge.tr("toast.open_in_extend"),
                    onClick: () => {
                      markExtendSessionAllowed();
                      if (
                        appBridge.snap.locale !== appBridge.snap.settings.locale
                      ) {
                        setExtendLocaleHandoff(appBridge.snap.locale);
                      }
                      window.location.assign(`${extendHref}${hash}`);
                    },
                  },
                ],
              );
            }
          }
          uiLoaded = true;
          const sharedProfileCode = extractProfileShareCodeFromHash(hash);
          if (sharedProfileCode) {
            try {
              const { profile: prof, unknownIdCount } =
                await appBridge.controller.importProfileShareCode(sharedProfileCode);
              const note =
                unknownIdCount > 0
                  ? appBridge.tr("profile.share_unknown_skipped", {
                      count: unknownIdCount,
                    })
                  : "";
              appBridge.pushToast(
                `${appBridge.tr("profile.share_link_imported", {
                  name: prof.name,
                  count: prof.characters.length,
                })}${note}`,
                "success",
                4000,
              );
            } catch (err) {
              appBridge.pushToast(appBridge.formatError(err), "error", 4500);
            }
          }
        } else {
          uiLoaded = true;
        }
      } catch (err) {
        bootError = appBridge.formatError(err);
      }
    })();

    return () => {
      stopSyncCooldownTimer();
      appBridge.dispose();
    };
  });
</script>

{#snippet footerLinks()}
  <span>{appBridge.tr("footer.license", { license: APP_LICENSE_SPDX })}</span>
  <a
    href={APP_REPO_URL}
    target="_blank"
    rel="noopener noreferrer"
    class="underline decoration-slate-400/60 underline-offset-2 hover:text-cyan-700 dark:hover:text-cyan-400"
  >
    {appBridge.tr("footer.source_code")}
  </a>
  <span>
    {appBridge.tr("footer.data_source")}
    <a
      href={DATA_SOURCE_REPO_URL}
      target="_blank"
      rel="noopener noreferrer"
      class="underline decoration-slate-400/60 underline-offset-2 hover:text-cyan-700 dark:hover:text-cyan-400"
    >
      {DATA_SOURCE_REPO_NAME}
    </a>
  </span>
{/snippet}

{#snippet desktopFooterPill()}
  <footer class="pointer-events-auto flex flex-wrap items-center justify-end gap-x-3 gap-y-0.5 rounded-xl border border-slate-200/90 bg-white/88 px-2.5 py-1.5 text-[10.5px] text-slate-600 shadow-md backdrop-blur-md dark:border-slate-700/90 dark:bg-slate-900/88 dark:text-slate-400">
    {@render footerLinks()}
  </footer>
{/snippet}

{#snippet modeSwitchButton()}
  {#if isExtendMode}
    <a
      href={defaultHref}
      title={appBridge.tr("mode.return_to_default_tip")}
      onclick={onReturnToDefaultClick}
      class="rounded-lg border border-slate-400/60 bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-200 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
    >
      {appBridge.tr("mode.return_to_default")}
    </a>
  {:else}
    <a
      href={extendHref}
      referrerpolicy="same-origin"
      rel="nofollow"
      title={appBridge.tr("mode.switch_to_extend_tip")}
      onclick={onSwitchToExtendClick}
      class="rounded-lg border border-indigo-500/50 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 dark:border-indigo-400/40 dark:bg-indigo-950/50 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
    >
      {appBridge.tr("mode.switch_to_extend")}
    </a>
  {/if}
{/snippet}

<div
  class={isExtendMode
    ? isSearchFullViewport
      ? "flex min-h-dvh flex-col lg:h-dvh lg:overflow-hidden"
      : "flex min-h-dvh flex-col"
    : "mx-auto flex min-h-screen max-w-7xl flex-col gap-3 p-3 sm:p-4"}
>
  <header
    class={isExtendMode
      ? isSearchFullViewport
        ? "sticky top-0 z-30 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white/90 px-2.5 py-2 backdrop-blur-md lg:pointer-events-none lg:fixed lg:inset-x-0 lg:top-0 lg:flex-nowrap lg:items-start lg:border-b-0 lg:bg-transparent lg:p-2.5 lg:backdrop-blur-none dark:border-slate-800 dark:bg-slate-900/90 lg:dark:bg-transparent"
        : "sticky top-0 z-30 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/80 bg-white/90 px-3 py-2 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/90"
      : "flex flex-wrap items-center justify-between gap-2"}
  >
    <!-- Left Cluster -->
    <div
      class={isExtendMode
        ? isSearchFullViewport
          ? "flex flex-wrap items-center gap-2 lg:pointer-events-auto lg:rounded-xl lg:border lg:border-slate-200/90 lg:bg-white/88 lg:px-2 lg:py-1.5 lg:shadow-sm lg:backdrop-blur-md dark:lg:border-slate-700/90 dark:lg:bg-slate-900/88"
          : "flex flex-wrap items-center gap-2"
        : "flex flex-wrap items-center gap-2"}
    >
      {#if isExtendMode && appBridge.snap.initialized}
        <button
          type="button"
          class={`relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border text-sm transition ${
            leftOpen
              ? "border-cyan-600 bg-cyan-50 text-cyan-700 dark:border-cyan-500 dark:bg-cyan-950/70 dark:text-cyan-300"
              : "border-slate-300 bg-white/90 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900/90 dark:text-slate-200 dark:hover:bg-slate-800"
          }`}
          aria-expanded={leftOpen}
          aria-label={appBridge.tr("drawer.toggle_left_aria")}
          title={appBridge.tr("drawer.toggle_left_aria")}
          onclick={() => (leftOpen = !leftOpen)}
        >
          <span aria-hidden="true" class="leading-none">☰</span>
          {#if hasActiveLeftFilters && !leftOpen}
            <span class="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-cyan-500 ring-2 ring-white dark:ring-slate-900"></span>
          {/if}
        </button>
      {/if}

      <h1
        class={isExtendMode
          ? "text-base font-extrabold tracking-tight text-cyan-700 sm:text-lg dark:text-cyan-400"
          : "text-lg font-extrabold tracking-tight text-cyan-700 dark:text-cyan-400"}
      >
        {appBridge.tr("app.title")}
      </h1>
      {#if appBridge.snap.sourceMeta}
        <span
          class={isExtendMode
            ? "rounded bg-slate-200/90 px-2 py-0.5 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"
            : "rounded bg-slate-200 px-2 py-0.5 text-[11px] text-slate-700 dark:bg-slate-800 dark:text-slate-300"}
        >
          {appBridge.tr("app.char_count_badge", {
            count: appBridge.snap.characters.length,
            origin: appBridge.tr(`app.origin.${appBridge.snap.sourceMeta.origin}`),
          })}
        </span>
        {#if appBridge.snap.initialized}
          <button
            type="button"
            disabled={syncingSource || syncCooldownSec > 0}
            class="rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
            onclick={onFetchLatestSource}
          >
            {syncingSource
              ? appBridge.tr("settings.checking_source")
              : syncCooldownSec > 0
                ? appBridge.tr("settings.check_source_cooldown", {
                    seconds: syncCooldownSec,
                  })
                : appBridge.tr("settings.check_source")}
          </button>
        {/if}
      {/if}
    </div>

    <!-- Right Cluster: Navigation Tabs + Help + Mode Switch + Extended Right Hamburger -->
    <div
      class={isExtendMode
        ? isSearchFullViewport
          ? "flex flex-wrap items-center gap-1.5 lg:pointer-events-auto lg:rounded-xl lg:border lg:border-slate-200/90 lg:bg-white/88 lg:px-2 lg:py-1.5 lg:shadow-sm lg:backdrop-blur-md dark:lg:border-slate-700/90 dark:lg:bg-slate-900/88"
          : "flex flex-wrap items-center gap-1.5"
        : "flex flex-wrap items-center gap-2"}
    >
      <nav
        class={isExtendMode
          ? "flex gap-1 rounded-lg bg-slate-200/80 p-0.5 text-xs font-semibold dark:bg-slate-800"
          : "flex gap-1 rounded-lg bg-slate-200/80 p-1 text-xs font-semibold dark:bg-slate-800"}
      >
        <button
          type="button"
          class={`${isExtendMode ? "px-2.5 py-1 sm:px-3" : "px-3 py-1.5"} rounded-md ${activePage === "search" ? "bg-white text-cyan-700 shadow-sm dark:bg-slate-900 dark:text-cyan-400" : "opacity-75 hover:opacity-100"}`}
          onclick={() => (activePage = "search")}
        >
          {appBridge.tr("menu.show_search")}
        </button>
        <button
          type="button"
          class={`${isExtendMode ? "px-2.5 py-1 sm:px-3" : "px-3 py-1.5"} rounded-md ${activePage === "profiles" ? "bg-white text-cyan-700 shadow-sm dark:bg-slate-900 dark:text-cyan-400" : "opacity-75 hover:opacity-100"}`}
          onclick={() => (activePage = "profiles")}
        >
          {appBridge.tr("menu.show_profile_editor")}
        </button>
        <button
          type="button"
          class={`${isExtendMode ? "px-2.5 py-1 sm:px-3" : "px-3 py-1.5"} rounded-md ${activePage === "g1" ? "bg-white text-cyan-700 shadow-sm dark:bg-slate-900 dark:text-cyan-400" : "opacity-75 hover:opacity-100"}`}
          onclick={() => (activePage = "g1")}
        >
          {appBridge.tr("menu.show_g1_editor")}
        </button>
        {#if showCharaEditorTab}
          <button
            type="button"
            class={`${isExtendMode ? "px-2.5 py-1 sm:px-3" : "px-3 py-1.5"} rounded-md ${activePage === "charaNames" ? "bg-white text-cyan-700 shadow-sm dark:bg-slate-900 dark:text-cyan-400" : "opacity-75 hover:opacity-100"}`}
            onclick={() => (activePage = "charaNames")}
          >
            {appBridge.tr("menu.show_chara_name_editor")}
          </button>
        {/if}
        {#if showRaceEditorTab}
          <button
            type="button"
            class={`${isExtendMode ? "px-2.5 py-1 sm:px-3" : "px-3 py-1.5"} rounded-md ${activePage === "raceNames" ? "bg-white text-cyan-700 shadow-sm dark:bg-slate-900 dark:text-cyan-400" : "opacity-75 hover:opacity-100"}`}
            onclick={() => (activePage = "raceNames")}
          >
            {appBridge.tr("menu.show_race_name_editor")}
          </button>
        {/if}
      </nav>

      <button
        type="button"
        class={isExtendMode
          ? "rounded-lg border border-cyan-600/50 bg-cyan-50 px-2.5 py-1 text-xs font-semibold text-cyan-800 hover:bg-cyan-100 dark:bg-cyan-950/50 dark:text-cyan-300 dark:hover:bg-cyan-900/60"
          : "rounded-lg border border-cyan-600/50 bg-cyan-50 px-3 py-1.5 text-xs font-semibold text-cyan-800 hover:bg-cyan-100 dark:bg-cyan-950/50 dark:text-cyan-300 dark:hover:bg-cyan-900/60"}
        onclick={openHelp}
      >
        ? {appBridge.tr("menu.help")}
      </button>

      {@render modeSwitchButton()}

      {#if isSearchFullViewport}
        <button
          type="button"
          class={`relative hidden h-8 items-center justify-center gap-1 rounded-lg border px-2 text-sm transition lg:inline-flex ${
            rightOpen
              ? "border-cyan-600 bg-cyan-50 text-cyan-700 dark:border-cyan-500 dark:bg-cyan-950/70 dark:text-cyan-300"
              : "border-slate-300 bg-white/90 text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900/90 dark:text-slate-200 dark:hover:bg-slate-800"
          }`}
          aria-expanded={rightOpen}
          aria-label={appBridge.tr("drawer.toggle_right_aria")}
          title={appBridge.tr("drawer.toggle_right_aria")}
          onclick={() => (rightOpen = !rightOpen)}
        >
          <span aria-hidden="true" class="leading-none">☰</span>
          {#if searchStatus.searching}
            <span class="h-2 w-2 animate-pulse rounded-full bg-cyan-500"></span>
          {:else if searchStatus.hasError}
            <span class="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-white">
              !
            </span>
          {:else if searchStatus.count > 0}
            <span class="rounded-full bg-cyan-600 px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums text-white dark:bg-cyan-500 dark:text-slate-950">
              {searchStatus.count}
            </span>
          {/if}
        </button>
      {/if}
    </div>
  </header>

  {#if bootError}
    <div class={isExtendMode ? "mx-auto w-full max-w-7xl p-4" : ""}>
      <div class="rounded-xl border border-rose-500/40 bg-rose-50 p-4 text-sm text-rose-700 dark:bg-rose-950/40 dark:text-rose-200">
        {appBridge.tr("app.init_error", { message: bootError })}
      </div>
    </div>
  {:else if !appBridge.snap.initialized || !uiLoaded}
    <div class={isExtendMode ? "mx-auto w-full max-w-7xl p-4" : ""}>
      <div class="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
        {appBridge.tr("toast.startup")}
      </div>
    </div>
  {:else if isExtendMode}
    {#if activePage === "search" && ExtendedSearchViewComp}
      <main class="flex flex-1 flex-col lg:h-full lg:overflow-hidden">
        <ExtendedSearchViewComp
          {initialQuery}
          {leftOpen}
          {rightOpen}
          onCloseLeft={() => (leftOpen = false)}
          onCloseRight={() => (rightOpen = false)}
          onStatusChange={(s) => (searchStatus = s)}
          desktopFooter={desktopFooterPill}
        />
      </main>
      <footer class="mt-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-1 border-t border-slate-200/80 bg-white px-3 py-2.5 text-[11px] text-slate-500 lg:hidden dark:border-slate-800 dark:bg-slate-900 dark:text-slate-400">
        {@render footerLinks()}
      </footer>
    {:else}
      {#if LeftSidebarComp}
        <LeftSidebarComp
          open={leftOpen}
          onClose={() => (leftOpen = false)}
          searchControls={null}
        />
      {/if}
      <main class="mx-auto w-full max-w-7xl flex-1 p-3 sm:p-4">
        {#if activePage === "profiles"}
          <ProfileView />
        {:else if activePage === "g1"}
          <G1EditorView />
        {:else if activePage === "charaNames"}
          <CharaNameEditorView />
        {:else}
          <RaceNameEditorView />
        {/if}
      </main>
      <footer class="mt-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-1 border-t border-slate-200/80 px-4 py-2.5 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
        {@render footerLinks()}
      </footer>
    {/if}
  {:else}
    {#if SettingsBarComp}
      <SettingsBarComp />
    {/if}
    <main class="flex-1">
      {#if activePage === "search" && DefaultSearchView}
        <DefaultSearchView {initialQuery} />
      {:else if activePage === "profiles"}
        <ProfileView />
      {:else if activePage === "g1"}
        <G1EditorView />
      {:else if activePage === "charaNames"}
        <CharaNameEditorView />
      {:else}
        <RaceNameEditorView />
      {/if}
    </main>
    <footer class="mt-auto flex flex-wrap items-center justify-end gap-x-4 gap-y-1 border-t border-slate-200/80 pt-2.5 text-[11px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
      {@render footerLinks()}
    </footer>
  {/if}
</div>

<ToastHost />
<DialogHost />

{#if showHelp}
  <HelpModal
    activeTab={helpTab ?? "search"}
    onTabChange={(tab) => (helpTab = tab)}
    onClose={() => (showHelp = false)}
  />
{/if}
