<script lang="ts">
  import { onDestroy, untrack } from "svelte";
  import type { DeepScoreBreakdown, SearchObjective, SearchResult } from "../../engine";
  import { appBridge } from "../../lib/appState.svelte";
  import GraphicalPedigreePreview from "./GraphicalPedigreePreview.svelte";
  import {
    buildRankSummaryTokens,
    getNodeRoleLabel,
    rankVisual,
  } from "./treeUiHelpers";

  export interface DragStartPoint {
    clientX: number;
    clientY: number;
    pointerId: number;
    pointerType: string;
  }

  interface Props {
    results: SearchResult[];
    subtreeScoresList: number[][];
    searching: boolean;
    lastElapsedMs: number | null;
    hasRoot: boolean;
    hasValidationError: boolean;
    activeDragIdx: number | null;
    objective?: SearchObjective;
    onStartDrag: (idx: number, point: DragStartPoint) => void;
    onOpenModal: (idx: number, initialSubtreeRoot?: number) => void;
    onCopyResult: (idx: number) => void;
    onAbortSearch: () => void;
    onClose?: () => void;
  }

  let {
    results,
    subtreeScoresList,
    searching,
    lastElapsedMs,
    hasRoot,
    hasValidationError,
    activeDragIdx,
    objective = "total",
    onStartDrag,
    onOpenModal,
    onCopyResult,
    onAbortSearch,
    onClose,
  }: Props = $props();

  let expandedSet = $state<Set<number>>(new Set());
  let selectedSubtreeByIdx = $state<Record<number, number>>({});
  let breakdownByIdx = $state<Record<number, DeepScoreBreakdown>>({});
  let loadingBreakdown = $state<Set<number>>(new Set());
  let resultsGeneration = 0;

  // Reset accordion & cached breakdowns whenever the result set updates; auto-expand #1
  $effect(() => {
    const currentResults = results;
    void appBridge.snap.effectiveUseRaceBonus;
    untrack(() => {
      resultsGeneration++;
      breakdownByIdx = {};
      loadingBreakdown = new Set();
      if (currentResults.length > 0) {
        expandedSet = new Set([0]);
        selectedSubtreeByIdx = { 0: 1 };
        void fetchBreakdownFor(0);
      } else {
        expandedSet = new Set();
        selectedSubtreeByIdx = {};
      }
    });
  });

  function toggleExpand(idx: number): void {
    const next = new Set(expandedSet);
    if (next.has(idx)) {
      next.delete(idx);
      expandedSet = next;
      return;
    }
    next.add(idx);
    expandedSet = next;
    if (!(idx in selectedSubtreeByIdx)) {
      selectedSubtreeByIdx = { ...selectedSubtreeByIdx, [idx]: 1 };
    }
    if (!breakdownByIdx[idx] && !loadingBreakdown.has(idx)) {
      void fetchBreakdownFor(idx);
    }
  }

  function collapseAll(): void {
    expandedSet = new Set();
  }

  async function fetchBreakdownFor(idx: number): Promise<void> {
    const item = results[idx];
    if (!item) return;
    const gen = resultsGeneration;
    const nextLoading = new Set(loadingBreakdown);
    nextLoading.add(idx);
    loadingBreakdown = nextLoading;

    try {
      const bd = await appBridge.controller.calculateDeepBreakdown(
        $state.snapshot(item.assignment),
        appBridge.snap.effectiveUseRaceBonus,
      );
      if (gen !== resultsGeneration) return;
      breakdownByIdx = { ...breakdownByIdx, [idx]: bd };
    } catch {
      // Ignore stale or failed breakdown fetch
    } finally {
      if (gen === resultsGeneration) {
        const done = new Set(loadingBreakdown);
        done.delete(idx);
        loadingBreakdown = done;
      }
    }
  }

  // Distinguish click/tap (expand) vs long-press (~350ms) or PC mouse drag (> 7px)
  const LONG_PRESS_MS = 350;
  const MOUSE_DRAG_SQ = 49;
  const TOUCH_CANCEL_SQ = 100;

  let pressingIdx = $state<number | null>(null);
  let pendingPress: {
    idx: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    pointerId: number;
    pointerType: string;
    timer: ReturnType<typeof setTimeout> | null;
  } | null = null;
  let suppressNextClickIdx: number | null = null;

  function clearPendingPress(): void {
    if (pendingPress?.timer !== null && pendingPress?.timer !== undefined) {
      clearTimeout(pendingPress.timer);
    }
    pendingPress = null;
    pressingIdx = null;
  }

  onDestroy(clearPendingPress);

  function activateDrag(
    idx: number,
    clientX: number,
    clientY: number,
    pointerId: number,
    pointerType: string,
  ): void {
    clearPendingPress();
    suppressNextClickIdx = idx;
    if (
      pointerType !== "mouse" &&
      typeof navigator !== "undefined" &&
      typeof navigator.vibrate === "function"
    ) {
      try {
        navigator.vibrate(20);
      } catch {
        // Ignore vibration permission errors
      }
    }
    onStartDrag(idx, { clientX, clientY, pointerId, pointerType });
  }

  function onHeaderPointerDown(idx: number, e: PointerEvent): void {
    suppressNextClickIdx = null;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    clearPendingPress();
    pressingIdx = idx;
    const timer = setTimeout(() => {
      if (pendingPress && pendingPress.idx === idx) {
        activateDrag(
          idx,
          pendingPress.lastX,
          pendingPress.lastY,
          pendingPress.pointerId,
          pendingPress.pointerType,
        );
      }
    }, LONG_PRESS_MS);
    pendingPress = {
      idx,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      pointerId: e.pointerId,
      pointerType: e.pointerType,
      timer,
    };
  }

  function onWindowPointerMove(e: PointerEvent): void {
    if (!pendingPress || e.pointerId !== pendingPress.pointerId) return;
    pendingPress.lastX = e.clientX;
    pendingPress.lastY = e.clientY;
    const dx = e.clientX - pendingPress.startX;
    const dy = e.clientY - pendingPress.startY;
    const distSq = dx * dx + dy * dy;
    if (pendingPress.pointerType === "mouse") {
      if (distSq >= MOUSE_DRAG_SQ) {
        activateDrag(pendingPress.idx, e.clientX, e.clientY, e.pointerId, "mouse");
      }
    } else if (distSq >= TOUCH_CANCEL_SQ) {
      clearPendingPress();
    }
  }

  function onWindowPointerUp(e: PointerEvent): void {
    if (pendingPress && e.pointerId === pendingPress.pointerId) {
      clearPendingPress();
    }
  }

  function onHeaderClick(idx: number): void {
    if (suppressNextClickIdx === idx) {
      suppressNextClickIdx = null;
      return;
    }
    toggleExpand(idx);
  }
</script>

<svelte:window
  onpointermove={onWindowPointerMove}
  onpointerup={onWindowPointerUp}
  onpointercancel={onWindowPointerUp}
/>

<aside class="flex w-full shrink-0 flex-col border-t border-slate-200 bg-white lg:h-full lg:w-80 lg:border-l lg:border-t-0 lg:pt-[58px] xl:w-96 dark:border-slate-800 dark:bg-slate-900">
  <!-- Sidebar Header -->
  <div class="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 text-xs dark:border-slate-800">
    <div class="flex items-center gap-2">
      <span class="font-bold text-slate-700 dark:text-slate-200">
        {appBridge.tr("sidebar.title")}
      </span>
      {#if !searching && lastElapsedMs !== null}
        <span class="text-[11px] text-slate-500">
          {appBridge.tr("search.status_summary", {
            count: results.length,
            ms: lastElapsedMs.toFixed(1),
          })}
        </span>
      {/if}
    </div>

    <div class="flex items-center gap-1.5">
      {#if searching}
        <span class="text-[11px] font-medium text-cyan-600 dark:text-cyan-400">
          {appBridge.tr("search.searching")}
        </span>
        <button
          type="button"
          class="rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300"
          onclick={onAbortSearch}
        >
          {appBridge.tr("sidebar.abort_search")}
        </button>
      {:else if expandedSet.size > 0}
        <button
          type="button"
          class="rounded border border-slate-300 px-2 py-0.5 text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
          onclick={collapseAll}
        >
          {appBridge.tr("sidebar.collapse_all")}
        </button>
      {/if}
      {#if onClose}
        <button
          type="button"
          class="hidden rounded-md px-1.5 py-0.5 text-sm leading-none text-slate-500 hover:bg-slate-100 hover:text-slate-800 lg:inline-flex dark:hover:bg-slate-800 dark:hover:text-slate-100"
          aria-label={appBridge.tr("drawer.close_aria")}
          title={appBridge.tr("drawer.close_aria")}
          onclick={onClose}
        >
          ×
        </button>
      {/if}
    </div>
  </div>

  <!-- Drag Hint Sub-banner -->
  {#if results.length > 0}
    <div class="border-b border-slate-100 bg-slate-50/80 px-3 py-1.5 text-[11px] text-slate-500 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-400">
      {appBridge.tr("sidebar.drag_hint")}
    </div>
  {/if}

  <!-- Vertical Infinite-Scroll Result List (1 column; natural height on mobile, full-height inner scroll on desktop) -->
  <div class="flex-1 p-2 lg:overflow-y-auto">
    {#if hasValidationError}
      <p class="p-4 text-center text-xs font-semibold text-rose-500">
        {appBridge.tr("search.dup_error")}
      </p>
    {:else if !hasRoot}
      <p class="p-6 text-center text-xs text-slate-500">
        {appBridge.tr("sidebar.empty_no_root")}
      </p>
    {:else if !searching && results.length === 0 && lastElapsedMs !== null}
      <p class="p-6 text-center text-xs font-semibold text-amber-600 dark:text-amber-400">
        {appBridge.tr("toast.no_results")}
      </p>
    {:else if results.length > 0}
      <div class="flex flex-col gap-1.5">
        {#each results as item, idx (`${item.score}-${item.assignment.join("|")}-${idx}`)}
          {@const subScores = subtreeScoresList[idx] ?? [item.score]}
          {@const tokens = buildRankSummaryTokens(subScores)}
          {@const isExpanded = expandedSet.has(idx)}
          {@const isBeingDragged = activeDragIdx === idx}
          {@const bd = breakdownByIdx[idx] ?? null}
          {@const selSubRoot = selectedSubtreeByIdx[idx] ?? 1}
          {@const activeSub =
            bd?.subtrees.find((s) => s.rootNodeId === selSubRoot) ??
            bd?.subtrees[0] ??
            null}

          <div
            class={`rounded-lg border transition ${
              isBeingDragged
                ? "border-cyan-500 bg-cyan-50/70 opacity-60 ring-1 ring-cyan-400 dark:bg-cyan-950/50"
                : pressingIdx === idx
                  ? "border-cyan-400 bg-cyan-50/40 ring-1 ring-cyan-400/70 dark:bg-cyan-950/30"
                  : isExpanded
                    ? "border-cyan-500/70 bg-white shadow-sm dark:border-cyan-700 dark:bg-slate-900"
                    : "border-slate-200 bg-white hover:border-cyan-400 dark:border-slate-800 dark:bg-slate-900/90"
            }`}
          >
            <!-- Collapsed Header Row: #Rank + Total Score + Rank Symbol Summary + Chevron (Long-press / PC drag) -->
            <button
              type="button"
              class="flex w-full cursor-grab items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition select-none active:cursor-grabbing"
              style="-webkit-touch-callout: none; -webkit-user-select: none;"
              aria-expanded={isExpanded}
              onpointerdown={(e) => onHeaderPointerDown(idx, e)}
              onclick={() => onHeaderClick(idx)}
              oncontextmenu={(e) => e.preventDefault()}
            >
              <div class="flex min-w-0 items-baseline gap-2">
                <span class="w-7 shrink-0 text-[11px] font-medium text-slate-400">
                  #{idx + 1}
                </span>
                <span class="text-sm font-extrabold tabular-nums text-slate-900 dark:text-slate-100">
                  {item.score}
                </span>
                {#if objective === "child-first" && subScores.length > 1}
                  {@const childMeta = rankVisual(subScores[0])}
                  <span
                    class={`shrink-0 rounded border px-1.5 py-0.5 text-[10px] font-bold leading-none tabular-nums ${childMeta.badgeCls}`}
                    title={appBridge.tr("sidebar.child_score_tip", { score: subScores[0] })}
                  >
                    {appBridge.tr("sidebar.child_score_badge", { score: subScores[0] })}
                  </span>
                {/if}
              </div>

              <div class="flex min-w-0 items-center gap-1.5">
                <span
                  class="flex flex-wrap items-center justify-end gap-1 text-xs font-bold"
                  title={subScores.join(" / ")}
                >
                  {#each tokens as tok, ti (ti)}
                    <span class={tok.cls}>
                      {tok.symbol}{#if tok.count !== undefined}<span class="text-[10px]">×{tok.count}</span>{/if}
                    </span>
                  {/each}
                </span>
                <span class="shrink-0 text-[10px] text-slate-400">
                  {isExpanded ? "▾" : "▸"}
                </span>
              </div>
            </button>

            <!-- Expanded Graphical Detail View -->
            {#if isExpanded}
              <div class="space-y-2.5 border-t border-slate-100 p-2.5 text-xs dark:border-slate-800">
                <!-- Graphical Top-Down Pedigree Preview -->
                <GraphicalPedigreePreview
                  assignment={item.assignment}
                  subtreeScores={subScores}
                  selectedSubtreeRoot={selSubRoot}
                  compact={true}
                  onSelectSubtree={(id) =>
                    (selectedSubtreeByIdx = { ...selectedSubtreeByIdx, [idx]: id })}
                />

                <!-- Subtree Score Pills (when depth >= 3) -->
                {#if subScores.length > 1}
                  <div class="flex flex-wrap gap-1">
                    {#each subScores as sc, sIdx (sIdx)}
                      {@const rootId = sIdx + 1}
                      {@const rm = rankVisual(sc)}
                      {@const isSel = selSubRoot === rootId}
                      <button
                        type="button"
                        class={`rounded border px-1.5 py-0.5 text-[10px] transition ${
                          isSel
                            ? "border-cyan-600 bg-cyan-50 font-bold text-cyan-800 dark:bg-cyan-950/70 dark:text-cyan-200"
                            : "border-slate-200 bg-slate-50 hover:border-cyan-400 dark:border-slate-800 dark:bg-slate-950"
                        }`}
                        onclick={() =>
                          (selectedSubtreeByIdx = { ...selectedSubtreeByIdx, [idx]: rootId })}
                      >
                        <span class="text-slate-500 dark:text-slate-400">
                          {getNodeRoleLabel(rootId, (k, p) => appBridge.tr(k, p))}
                        </span>
                        <span class={`ml-0.5 font-bold ${rm.cls}`}>
                          {rm.symbol}{sc}
                        </span>
                      </button>
                    {/each}
                  </div>
                {/if}

                <!-- Score Breakdown -->
                {#if loadingBreakdown.has(idx)}
                  <p class="text-[11px] text-slate-500">{appBridge.tr("search.searching")}</p>
                {:else if bd && activeSub}
                  {@const subBd = activeSub.breakdown}
                  <div class="rounded-md border border-slate-200 bg-slate-50 p-2 text-[11px] dark:border-slate-800 dark:bg-slate-950">
                    {#if bd.subtrees.length > 1}
                      <p class="mb-1 font-bold text-slate-700 dark:text-slate-200">
                        {appBridge.tr("detail.deep_total_header", {
                          base: bd.baseCompatTotal,
                          bonus: bd.raceBonusTotal,
                          total: bd.total,
                          count: bd.subtrees.length,
                        })}
                      </p>
                    {/if}
                    <p class="mb-1.5 font-semibold text-cyan-700 dark:text-cyan-400">
                      {#if bd.subtrees.length > 1}
                        [{getNodeRoleLabel(activeSub.rootNodeId, (k, p) => appBridge.tr(k, p))}: {appBridge.trChara(activeSub.assignment[0])}]
                      {/if}
                      {appBridge.tr("detail.breakdown_header", {
                        base: subBd.baseCompat,
                        bonus: subBd.raceBonusTotal,
                        total: subBd.total,
                      })}
                    </p>
                    <div class="grid grid-cols-2 gap-x-2 gap-y-0.5 text-[10px] text-slate-600 dark:text-slate-400">
                      <span>{appBridge.tr("detail.pair_c_p1", { score: subBd.childParent1 })}</span>
                      <span>{appBridge.tr("detail.pair_c_p2", { score: subBd.childParent2 })}</span>
                      <span>{appBridge.tr("detail.pair_p1_p2", { score: subBd.parent1Parent2 })}</span>
                      <span>{appBridge.tr("detail.pair_c_p1_g1", { score: subBd.leftGrand1 })}</span>
                      <span>{appBridge.tr("detail.pair_c_p1_g2", { score: subBd.leftGrand2 })}</span>
                      <span>{appBridge.tr("detail.pair_c_p2_g3", { score: subBd.rightGrand3 })}</span>
                      <span>{appBridge.tr("detail.pair_c_p2_g4", { score: subBd.rightGrand4 })}</span>
                    </div>
                    {#if subBd.racePairs.some((p) => p.commonRaces.length > 0)}
                      <div class="mt-1.5 border-t border-slate-200 pt-1.5 dark:border-slate-800">
                        <p class="mb-0.5 font-semibold text-[10px]">{appBridge.tr("detail.common_g1_title")}</p>
                        <ul class="space-y-0.5 text-[10px]">
                          {#each subBd.racePairs as rp}
                            {#if rp.commonRaces.length > 0}
                              <li>
                                <span class="font-medium">
                                  {appBridge.trChara(rp.pair[0])} × {appBridge.trChara(rp.pair[1])} (+{rp.bonus}):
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

                <!-- Actions (No "Load onto Board" button — use Drag & Drop!) -->
                <div class="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                  <button
                    type="button"
                    class="rounded border border-slate-300 px-2 py-1 text-[11px] hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"
                    onclick={() => onCopyResult(idx)}
                  >
                    {appBridge.tr("detail.copy_text")}
                  </button>
                  <button
                    type="button"
                    class="rounded border border-cyan-600/70 bg-cyan-50 px-2.5 py-1 text-[11px] font-semibold text-cyan-800 hover:bg-cyan-100 dark:bg-cyan-950/60 dark:text-cyan-300 dark:hover:bg-cyan-900/60"
                    onclick={() => onOpenModal(idx, selSubRoot)}
                  >
                    {appBridge.tr("sidebar.open_large_detail")}
                  </button>
                </div>
              </div>
            {/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>
</aside>
