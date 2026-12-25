<script lang="ts">
  import { untrack } from "svelte";
  import { groupCharactersByKana } from "../../data";
  import { appBridge } from "../../lib/appState.svelte";
  import { MAX_PROFILE_NAME_LENGTH, type SlotDomainSpec } from "../../store";
  import CharacterGrid from "../CharacterGrid.svelte";

  interface Props {
    nodeLabel: string;
    isRoot: boolean;
    currentFixed: string | null;
    currentDomain: SlotDomainSpec | null;
    onSelectFixed: (chara: string | null) => void;
    onApplyDomain: (spec: SlotDomainSpec | null) => void;
    onClose: () => void;
  }

  let {
    nodeLabel,
    isRoot,
    currentFixed,
    currentDomain,
    onSelectFixed,
    onApplyDomain,
    onClose,
  }: Props = $props();

  type PickerTab = "single" | "profile" | "custom";
  let activeTab = $state<PickerTab>("single");
  let filterText = $state("");
  let selectedProfileId = $state("");
  let inverted = $state(false);
  let customSet = $state<Set<string>>(new Set());

  $effect(() => {
    const spec = currentDomain;
    const rootFlag = isRoot;
    untrack(() => {
      if (!rootFlag && spec?.type === "custom") {
        activeTab = "custom";
        customSet = new Set(spec.characters);
        if (!selectedProfileId) {
          selectedProfileId = appBridge.snap.profiles[0]?.id ?? "";
        }
      } else if (!rootFlag && spec?.type === "profile") {
        activeTab = "profile";
        selectedProfileId = spec.profileId;
        inverted = spec.inverted;
      } else {
        activeTab = "single";
        selectedProfileId = appBridge.snap.profiles[0]?.id ?? "";
        inverted = false;
        customSet = new Set();
      }
      filterText = "";
    });
  });

  function onKeydown(e: KeyboardEvent): void {
    if (appBridge.activeDialog) return;
    if (e.key === "Escape") {
      onClose();
    }
  }

  const filteredChars = $derived.by(() => {
    const q = filterText.trim().toLowerCase();
    const list = appBridge.snap.availableCharacters;
    if (!q) return list;
    return list.filter((c) => {
      const disp = appBridge.trChara(c).toLowerCase();
      return disp.includes(q) || c.toLowerCase().includes(q);
    });
  });

  const groupedChars = $derived.by(() => groupCharactersByKana(filteredChars));

  const previewChars = $derived.by(() => {
    if (!selectedProfileId) return [];
    return appBridge.controller.resolveSlotDomain({
      type: "profile",
      profileId: selectedProfileId,
      inverted,
    });
  });

  function chooseSingle(chara: string): void {
    onSelectFixed(chara);
    onClose();
  }

  function clearNode(): void {
    onSelectFixed(null);
    onApplyDomain(null);
    onClose();
  }

  function applyDomainSelection(): void {
    if (activeTab === "profile") {
      if (!selectedProfileId || previewChars.length === 0) {
        appBridge.pushToast(appBridge.tr("slot.warn_zero_candidates"), "warning");
        return;
      }
      onApplyDomain({ type: "profile", profileId: selectedProfileId, inverted });
      onClose();
      return;
    }

    const availSet = new Set(appBridge.snap.availableCharacters);
    const chosen = Array.from(customSet).filter((c) => availSet.has(c));
    if (chosen.length === 0) {
      appBridge.pushToast(appBridge.tr("slot.warn_zero_checked"), "warning");
      return;
    }
    onApplyDomain({ type: "custom", characters: chosen });
    onClose();
  }

  async function saveCustomAsProfile(): Promise<void> {
    if (customSet.size === 0) {
      appBridge.pushToast(appBridge.tr("slot.warn_empty_save"), "warning");
      return;
    }
    const name = await appBridge.prompt({
      title: appBridge.tr("slot.save_as_profile"),
      message: `${appBridge.tr("slot.save_new_prompt")}${appBridge.tr("common.max_chars_hint", { max: MAX_PROFILE_NAME_LENGTH })}`,
      maxLength: MAX_PROFILE_NAME_LENGTH,
    });
    if (!name || !name.trim()) return;
    try {
      const created = await appBridge.controller.createProfile(
        name.trim(),
        customSet,
      );
      selectedProfileId = created.id;
      appBridge.pushToast(
        appBridge.tr("slot.save_new_done_body", {
          name: created.name,
          count: created.characters.length,
        }),
        "success",
      );
    } catch (err) {
      appBridge.pushToast(appBridge.formatError(err), "error");
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  class="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-3 sm:p-4"
  role="dialog"
  aria-modal="true"
  tabindex="-1"
  aria-label={appBridge.tr("picker.dialog_title", { slot: nodeLabel })}
  onkeydown={onKeydown}
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div
    class="flex max-h-[88vh] w-full max-w-3xl flex-col rounded-xl border border-slate-200 bg-slate-50 shadow-2xl dark:border-slate-700 dark:bg-slate-950"
  >
    <!-- Header -->
    <div class="flex items-center justify-between border-b border-slate-200 px-4 py-3 dark:border-slate-800">
      <h2 class="text-sm font-bold">
        {appBridge.tr("picker.dialog_title", { slot: nodeLabel })}
      </h2>
      <button
        type="button"
        class="text-sm opacity-70 hover:opacity-100"
        aria-label={appBridge.tr("common.close")}
        onclick={onClose}
      >
        ✕
      </button>
    </div>

    <!-- Tabs -->
    <div class="flex flex-wrap border-b border-slate-200 px-4 pt-2 dark:border-slate-800">
      <button
        type="button"
        class={`border-b-2 px-3 py-1.5 text-xs font-semibold ${activeTab === "single" ? "border-cyan-600 text-cyan-600 dark:text-cyan-400" : "border-transparent opacity-70 hover:opacity-100"}`}
        onclick={() => (activeTab = "single")}
      >
        {appBridge.tr("picker.tab_single")}
      </button>
      {#if !isRoot}
        <button
          type="button"
          class={`border-b-2 px-3 py-1.5 text-xs font-semibold ${activeTab === "profile" ? "border-cyan-600 text-cyan-600 dark:text-cyan-400" : "border-transparent opacity-70 hover:opacity-100"}`}
          onclick={() => (activeTab = "profile")}
        >
          {appBridge.tr("slot.tab_profile")}
        </button>
        <button
          type="button"
          class={`border-b-2 px-3 py-1.5 text-xs font-semibold ${activeTab === "custom" ? "border-cyan-600 text-cyan-600 dark:text-cyan-400" : "border-transparent opacity-70 hover:opacity-100"}`}
          onclick={() => (activeTab = "custom")}
        >
          {appBridge.tr("slot.tab_custom")}
        </button>
      {/if}
    </div>

    <!-- Body -->
    <div class="flex-1 overflow-y-auto p-4">
      {#if activeTab === "single"}
        <div class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center gap-2">
            <input
              type="text"
              bind:value={filterText}
              placeholder={appBridge.tr("grid.search_placeholder")}
              class="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs focus:border-cyan-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
            />
            <span class="shrink-0 text-xs text-slate-500">
              {appBridge.tr("grid.count_badge", {
                count: filteredChars.length,
                total: appBridge.snap.availableCharacters.length,
              })}
            </span>
          </div>

          {#if groupedChars.length === 0}
            <p class="py-8 text-center text-xs text-slate-500">
              {appBridge.tr("picker.no_matches")}
            </p>
          {:else}
            <div class="flex flex-col gap-2.5">
              {#each groupedChars as group (group.rowName)}
                <div class="rounded-lg border border-slate-200 bg-white p-2.5 dark:border-slate-800 dark:bg-slate-900">
                  <div class="mb-1.5 text-[11px] font-bold text-slate-500 dark:text-slate-400">
                    {appBridge.trKanaRow(group.rowName)}
                  </div>
                  <div class="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-4">
                    {#each group.characters as c (c)}
                      {@const isSelected = currentFixed === c && !currentDomain}
                      <button
                        type="button"
                        class={`truncate rounded-md border px-2 py-1.5 text-left text-xs transition ${
                          isSelected
                            ? "border-cyan-600 bg-cyan-50 font-bold text-cyan-800 ring-1 ring-cyan-500 dark:bg-cyan-950/70 dark:text-cyan-200"
                            : "border-slate-200 bg-slate-50/70 hover:border-cyan-400 hover:bg-cyan-50/50 dark:border-slate-800 dark:bg-slate-950/60 dark:hover:border-cyan-700 dark:hover:bg-cyan-950/30"
                        }`}
                        title={appBridge.trChara(c)}
                        onclick={() => chooseSingle(c)}
                      >
                        {appBridge.trChara(c)}
                      </button>
                    {/each}
                  </div>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      {:else if activeTab === "profile"}
        <div class="flex flex-col gap-3">
          <div class="flex flex-wrap items-center gap-3">
            <label class="flex items-center gap-2 text-xs font-semibold">
              <span>{appBridge.tr("slot.use_profile")}</span>
              <select
                bind:value={selectedProfileId}
                class="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900"
              >
                <optgroup label={appBridge.tr("profile.group_user")}>
                  {#each appBridge.snap.profiles as prof (prof.id)}
                    <option value={prof.id}>
                      {prof.name} ({prof.characters.length})
                    </option>
                  {/each}
                </optgroup>
                <optgroup label={appBridge.tr("profile.group_presets")}>
                  {#each appBridge.snap.presetProfiles as preset (preset.id)}
                    <option value={preset.id}>
                      {appBridge.tr(preset.i18nKey)} ({preset.characters.length})
                    </option>
                  {/each}
                </optgroup>
              </select>
            </label>
            <label class="flex cursor-pointer items-center gap-1.5 text-xs">
              <input type="checkbox" bind:checked={inverted} class="accent-cyan-600" />
              <span>{appBridge.tr("slot.invert_profile")}</span>
            </label>
          </div>

          <div class="rounded-lg border border-slate-200 bg-white p-3 text-xs dark:border-slate-800 dark:bg-slate-900">
            <p class="mb-2 font-semibold text-cyan-700 dark:text-cyan-400">
              {appBridge.tr("slot.preview_count", { count: previewChars.length })}
            </p>
            {#if previewChars.length === 0}
              <p class="italic text-slate-500">{appBridge.tr("slot.preview_empty")}</p>
            {:else}
              <p class="leading-relaxed">
                {previewChars.map((c) => appBridge.trChara(c)).join(" / ")}
              </p>
            {/if}
          </div>
        </div>
      {:else}
        <div class="mb-2 flex items-center justify-between gap-2">
          <p class="text-xs text-slate-600 dark:text-slate-400">
            {appBridge.tr("slot.custom_info")}
          </p>
          <button
            type="button"
            class="shrink-0 rounded border border-cyan-600 px-2.5 py-1 text-xs text-cyan-700 hover:bg-cyan-50 dark:text-cyan-400 dark:hover:bg-cyan-950"
            onclick={saveCustomAsProfile}
          >
            {appBridge.tr("slot.save_as_profile")}
          </button>
        </div>
        <CharacterGrid
          characters={appBridge.snap.availableCharacters}
          selected={customSet}
          onChange={(next) => (customSet = next)}
        />
      {/if}
    </div>

    <!-- Footer -->
    <div class="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
      <button
        type="button"
        class="rounded border border-slate-300 px-3 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
        onclick={clearNode}
      >
        {appBridge.tr("picker.clear_node")}
      </button>
      <div class="flex gap-2">
        <button
          type="button"
          class="rounded border border-slate-300 px-3 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          onclick={onClose}
        >
          {appBridge.tr("common.cancel")}
        </button>
        {#if activeTab !== "single"}
          <button
            type="button"
            class="rounded bg-cyan-700 px-4 py-1.5 text-xs font-semibold text-white hover:bg-cyan-600"
            onclick={applyDomainSelection}
          >
            {appBridge.tr("slot.apply_slot")}
          </button>
        {/if}
      </div>
    </div>
  </div>
</div>
