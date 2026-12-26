<script lang="ts">
  import {
    getDepthFromNodeCount,
    getSubtreeCountForDepth,
    type DeepScoreBreakdown,
  } from "../../engine";
  import { appBridge } from "../../lib/appState.svelte";
  import GraphicalPedigreePreview from "./GraphicalPedigreePreview.svelte";
  import {
    buildRankSummaryTokens,
    getNodeRoleLabel,
    rankVisual,
  } from "./treeUiHelpers";

  interface Props {
    score: number;
    assignment: readonly string[];
    subtreeScores: readonly number[];
    initialSubtreeRoot?: number | null;
    onCopyText: () => void;
    onClose: () => void;
  }

  let {
    score,
    assignment,
    subtreeScores,
    initialSubtreeRoot = null,
    onCopyText,
    onClose,
  }: Props = $props();

  const depth = $derived(Math.max(2, getDepthFromNodeCount(assignment.length)));
  const subtreeCount = $derived(getSubtreeCountForDepth(depth));
  const summaryTokens = $derived(buildRankSummaryTokens(subtreeScores));

  let selectedSubtreeRoot = $state<number | null>(null);
  let breakdown = $state<DeepScoreBreakdown | null>(null);
  let loading = $state(false);
  let reqSeq = 0;

  $effect(() => {
    selectedSubtreeRoot =
      initialSubtreeRoot === null
        ? null
        : Math.max(1, Math.min(subtreeCount, initialSubtreeRoot));
  });

  $effect(() => {
    const snapAssign = assignment.slice();
    const useRb = appBridge.snap.effectiveUseRaceBonus;
    const seq = ++reqSeq;
    loading = true;
    breakdown = null;
    void appBridge.controller
      .calculateDeepBreakdown(snapAssign, useRb)
      .then((bd) => {
        if (seq !== reqSeq) return;
        breakdown = bd;
      })
      .catch(() => {
        if (seq !== reqSeq) return;
        breakdown = null;
      })
      .finally(() => {
        if (seq === reqSeq) loading = false;
      });
  });

  const activeSubtree = $derived.by(() => {
    if (!breakdown) return null;
    return (
      breakdown.subtrees.find((s) => s.rootNodeId === selectedSubtreeRoot) ??
      breakdown.subtrees[0] ??
      null
    );
  });

  function onKeydown(e: KeyboardEvent): void {
    if (appBridge.activeDialog) return;
    if (e.key === "Escape") {
      onClose();
    }
  }
</script>

<svelte:window onkeydown={onKeydown} />

<div
  class="fixed inset-0 z-40 flex items-center justify-center bg-black/60 p-1.5 sm:p-2"
  role="dialog"
  aria-modal="true"
  tabindex="-1"
  aria-label={appBridge.tr("lightbox.title_detail", {
    title: appBridge.trChara(assignment[0] ?? ""),
  })}
  onkeydown={onKeydown}
  onclick={(e) => {
    if (e.target === e.currentTarget) onClose();
  }}
>
  <div class="flex h-full w-full flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900">
    <!-- Header -->
    <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-4 py-3 dark:border-slate-800">
      <div class="flex flex-wrap items-center gap-2">
        <h3 class="text-base font-bold">
          {#if depth === 2 && summaryTokens.length === 1}
            <span class={summaryTokens[0].cls}>{summaryTokens[0].symbol}</span> : {score}
          {:else}
            {appBridge.tr("tree.total_score_label", { score })}
            <span class="ml-1.5 inline-flex items-center gap-1 text-sm">
              {#each summaryTokens as tok, i (i)}
                <span class={tok.cls}>
                  {tok.symbol}{#if tok.count !== undefined}×{tok.count}{/if}
                </span>
              {/each}
            </span>
          {/if}
        </h3>
        <span class="rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
          {appBridge.tr("tree.depth_short", { depth, subtrees: subtreeCount })}
        </span>
      </div>
      <button
        type="button"
        class="text-sm opacity-70 hover:opacity-100"
        aria-label={appBridge.tr("lightbox.close")}
        onclick={onClose}
      >
        ✕
      </button>
    </div>

    <!-- Scrollable Content -->
    <div class="flex-1 space-y-3 overflow-y-auto p-3 sm:p-4">
      <!-- Graphical Top-Down Pedigree Tree (single outer modal scroll, no nested vertical scrollbar) -->
      <GraphicalPedigreePreview
        {assignment}
        {subtreeScores}
        selectedSubtreeRoot={selectedSubtreeRoot}
        compact={false}
        onSelectSubtree={(id) => (selectedSubtreeRoot = id)}
      />

      {#if loading}
        <p class="text-xs text-slate-500">{appBridge.tr("search.searching")}</p>
      {:else if breakdown}
        {#if breakdown.subtrees.length > 1}
          <!-- Overall Deep Tree Summary + Subtree Selector Tabs -->
          <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
            <p class="mb-2 font-bold">
              {appBridge.tr("detail.deep_total_header", {
                base: breakdown.baseCompatTotal,
                bonus: breakdown.raceBonusTotal,
                total: breakdown.total,
                count: breakdown.subtrees.length,
              })}
            </p>
            <div class="flex flex-wrap gap-1.5">
              {#each breakdown.subtrees as st (st.rootNodeId)}
                {@const rm = rankVisual(st.breakdown.total)}
                {@const isSel = selectedSubtreeRoot === st.rootNodeId}
                <button
                  type="button"
                  class={`rounded-md border px-2 py-1 text-[11px] transition ${
                    isSel
                      ? "border-cyan-600 bg-cyan-50 font-bold text-cyan-800 dark:bg-cyan-950/70 dark:text-cyan-200"
                      : "border-slate-200 bg-white hover:border-cyan-400 dark:border-slate-800 dark:bg-slate-900"
                  }`}
                  onclick={() =>
                    (selectedSubtreeRoot =
                      selectedSubtreeRoot === st.rootNodeId ? null : st.rootNodeId)}
                >
                  <span class="text-slate-500 dark:text-slate-400">
                    {getNodeRoleLabel(st.rootNodeId, (k, p) => appBridge.tr(k, p))}
                  </span>
                  <span class="mx-1 font-medium">
                    {appBridge.trChara(st.assignment[0])}
                  </span>
                  <span class={`font-bold ${rm.cls}`}>
                    {rm.symbol}{st.breakdown.total}
                  </span>
                </button>
              {/each}
            </div>
          </div>
        {/if}

        <!-- Selected Depth-2 Subtree Detailed Breakdown -->
        {#if activeSubtree}
          {@const bd = activeSubtree.breakdown}
          <div class="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs dark:border-slate-800 dark:bg-slate-950">
            <p class="mb-2 font-bold">
              {#if breakdown.subtrees.length > 1}
                <span class="mr-1.5 text-cyan-700 dark:text-cyan-400">
                  [{getNodeRoleLabel(activeSubtree.rootNodeId, (k, p) => appBridge.tr(k, p))}: {appBridge.trChara(activeSubtree.assignment[0])}]
                </span>
              {/if}
              {appBridge.tr("detail.breakdown_header", {
                base: bd.baseCompat,
                bonus: bd.raceBonusTotal,
                total: bd.total,
              })}
            </p>
            <div class="grid grid-cols-1 gap-1 text-[11px] text-slate-600 sm:grid-cols-2 dark:text-slate-400">
              <span>{appBridge.tr("detail.pair_c_p1", { score: bd.childParent1 })}</span>
              <span>{appBridge.tr("detail.pair_c_p2", { score: bd.childParent2 })}</span>
              <span>{appBridge.tr("detail.pair_p1_p2", { score: bd.parent1Parent2 })}</span>
              <span>{appBridge.tr("detail.pair_c_p1_g1", { score: bd.leftGrand1 })}</span>
              <span>{appBridge.tr("detail.pair_c_p1_g2", { score: bd.leftGrand2 })}</span>
              <span>{appBridge.tr("detail.pair_c_p2_g3", { score: bd.rightGrand3 })}</span>
              <span>{appBridge.tr("detail.pair_c_p2_g4", { score: bd.rightGrand4 })}</span>
            </div>
            {#if bd.racePairs.some((p) => p.commonRaces.length > 0)}
              <div class="mt-2 border-t border-slate-200 pt-2 dark:border-slate-800">
                <p class="mb-1 font-semibold">{appBridge.tr("detail.common_g1_title")}</p>
                <ul class="space-y-1 text-[11px]">
                  {#each bd.racePairs as rp}
                    {#if rp.commonRaces.length > 0}
                      <li>
                        <span class="font-medium">
                          {appBridge.trChara(rp.pair[0])} × {appBridge.trChara(rp.pair[1])}
                          (+{rp.bonus}):
                        </span>
                        <span class="text-slate-500">
                          {rp.commonRaces.map((r) => appBridge.trRace(r)).join(", ")}
                        </span>
                      </li>
                    {/if}
                  {/each}
                </ul>
              </div>
            {/if}
          </div>
        {/if}
      {/if}
    </div>

    <!-- Footer (Load-to-board removed in favor of Drag & Drop) -->
    <div class="flex flex-wrap justify-end gap-2 border-t border-slate-200 px-4 py-3 dark:border-slate-800">
      <button
        type="button"
        class="rounded border border-slate-300 px-3 py-1.5 text-xs hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
        onclick={onCopyText}
      >
        {appBridge.tr("detail.copy_text")}
      </button>
      <button
        type="button"
        class="rounded bg-slate-800 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-700"
        onclick={onClose}
      >
        {appBridge.tr("lightbox.close")}
      </button>
    </div>
  </div>
</div>
