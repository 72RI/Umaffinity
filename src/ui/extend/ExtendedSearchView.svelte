<script lang="ts">
  import { onDestroy, type Snippet } from "svelte";
  import {
    extractSubtreeAssignment,
    getDepthFromNodeCount,
    getGraftTargetNodes,
    getNodeCountForDepth,
    getNodeDepth,
    mapGraftNode,
    MAX_UI_TREE_DEPTH,
    MIN_TREE_DEPTH,
    normalizeTreeDepth,
    validateTreeSelection,
    type SearchObjective,
    type SearchResult,
    type TreeNodeId,
    type TreeSlotNodeId,
  } from "../../engine";
  import { appBridge } from "../../lib/appState.svelte";
  import { buildDefaultPathname, getAppBasePath } from "../../lib/appMode";
  import { copyTextToClipboard } from "../../lib/clipboard";
  import {
    encodeSearchStateToHash,
    type ShareableSearchState,
    type SlotDomainSpec,
  } from "../../store";
  import LeftSidebar from "./LeftSidebar.svelte";
  import NodePickerModal from "./NodePickerModal.svelte";
  import ResultDetailModal from "./ResultDetailModal.svelte";
  import ResultsSidebar from "./ResultsSidebar.svelte";
  import TreeCanvas from "./TreeCanvas.svelte";
  import {
    buildRankSummaryTokens,
    formatResultCopyText,
    getNodeRoleLabel,
  } from "./treeUiHelpers";

  export interface SearchStatusSnapshot {
    count: number;
    searching: boolean;
    hasError: boolean;
    hasRoot: boolean;
  }

  interface Props {
    initialQuery?: ShareableSearchState | null;
    leftOpen?: boolean;
    rightOpen?: boolean;
    onCloseLeft?: () => void;
    onCloseRight?: () => void;
    onStatusChange?: (status: SearchStatusSnapshot) => void;
    desktopFooter?: Snippet;
  }

  let {
    initialQuery = null,
    leftOpen = false,
    rightOpen = false,
    onCloseLeft,
    onCloseRight,
    onStatusChange,
    desktopFooter,
  }: Props = $props();

  // Arbitrary-depth inheritance tree board state (nodes 1 .. 2^(depth+1)-1)
  let depth = $state(MIN_TREE_DEPTH);
  let rootChar = $state("");
  let fixedSlots = $state<Partial<Record<TreeSlotNodeId, string>>>({});
  let domainSlots = $state<Partial<Record<TreeSlotNodeId, SlotDomainSpec>>>({});

  const MIN_RESULTS = 1;
  const MAX_RESULTS = 300;
  const DEFAULT_RESULTS = 30;

  // Search options
  let objective = $state<SearchObjective>("total");
  let allowDuplicates = $state(false);
  let maxResults = $state(DEFAULT_RESULTS);
  let maxResultsInput = $state(String(DEFAULT_RESULTS));
  let maxPerParent = $state(1);
  let maxPerParentInput = $state("1");

  // Execution & results state
  let searching = $state(false);
  let lastElapsedMs = $state<number | null>(null);
  let results = $state<SearchResult[]>([]);
  let subtreeScoresList = $state<number[][]>([]);
  let liveSubtreeScores = $state<Record<number, number>>({});
  let activePickerNode = $state<TreeNodeId | null>(null);
  let searchSeq = 0;
  let evalSeq = 0;

  // Modal detail state (either from sidebar "Expand Detail" or clicking a live subtree score badge)
  let modalDetail = $state<{
    score: number;
    assignment: string[];
    subtreeScores: number[];
    initialSubtreeRoot: number | null;
  } | null>(null);

  // Unified pointer-event Drag & Drop state (Sidebar -> TreeCanvas arbitrary node)
  let dragState = $state<{
    resultIdx: number;
    result: SearchResult;
    subtreeScores: number[];
    resultDepth: number;
    pointerType: string;
    x: number;
    y: number;
    targetNodeId: TreeNodeId | null;
  } | null>(null);

  const dropPreviewNodes = $derived.by(() => {
    if (!dragState || dragState.targetNodeId === null) {
      return new Set<TreeNodeId>();
    }
    const targetDepth = getNodeDepth(dragState.targetNodeId);
    const previewMaxDepth = Math.min(
      MAX_UI_TREE_DEPTH,
      Math.max(depth, targetDepth + dragState.resultDepth),
    );
    return new Set(
      getGraftTargetNodes(
        dragState.targetNodeId,
        dragState.resultDepth,
        previewMaxDepth,
      ),
    );
  });

  function parseStrictIntInRange(raw: string, min: number, max: number): number | null {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) return null;
    const num = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(num) || num < min || num > max) return null;
    return num;
  }

  function onMaxResultsInput(raw: string): void {
    maxResultsInput = raw;
    const parsed = parseStrictIntInRange(raw, MIN_RESULTS, MAX_RESULTS);
    if (parsed !== null) {
      maxResults = parsed;
      if (maxPerParent > parsed) {
        maxPerParent = parsed;
        maxPerParentInput = String(parsed);
      }
    }
  }

  function onMaxResultsBlur(): void {
    const parsed = parseStrictIntInRange(maxResultsInput, MIN_RESULTS, MAX_RESULTS);
    const resolved = parsed ?? MIN_RESULTS;
    maxResults = resolved;
    maxResultsInput = String(resolved);
    if (maxPerParent > resolved) {
      maxPerParent = resolved;
      maxPerParentInput = String(resolved);
    }
  }

  function onMaxPerParentInput(raw: string): void {
    maxPerParentInput = raw;
    const parsed = parseStrictIntInRange(raw, 1, maxResults);
    if (parsed !== null) {
      maxPerParent = parsed;
    }
  }

  function onMaxPerParentBlur(): void {
    const parsed = parseStrictIntInRange(maxPerParentInput, 1, maxResults);
    const resolved = parsed ?? 1;
    maxPerParent = resolved;
    maxPerParentInput = String(resolved);
  }

  // Hydrate from URL hash if provided
  let appliedInitialQuery = false;
  $effect(() => {
    if (appliedInitialQuery || !initialQuery || !appBridge.snap.initialized) return;
    appliedInitialQuery = true;
    const avail = new Set(appBridge.snap.availableCharacters);
    const resolvedDepth = normalizeTreeDepth(initialQuery.depth, MAX_UI_TREE_DEPTH);
    depth = resolvedDepth;

    if (avail.has(initialQuery.root)) {
      rootChar = initialQuery.root;
    }
    if (initialQuery.fixed) {
      const maxNode = getNodeCountForDepth(resolvedDepth);
      const nextFixed: Partial<Record<TreeSlotNodeId, string>> = {};
      for (let nid = 2; nid <= maxNode; nid++) {
        const c = initialQuery.fixed[nid];
        if (c && avail.has(c)) nextFixed[nid] = c;
      }
      fixedSlots = nextFixed;
    }
    if (typeof initialQuery.allowDuplicates === "boolean") {
      allowDuplicates = initialQuery.allowDuplicates;
    }
    if (
      typeof initialQuery.maxResults === "number" &&
      Number.isFinite(initialQuery.maxResults)
    ) {
      const clamped = Math.max(
        MIN_RESULTS,
        Math.min(MAX_RESULTS, Math.floor(initialQuery.maxResults)),
      );
      maxResults = clamped;
      maxResultsInput = String(clamped);
    }
    if (
      typeof initialQuery.maxPerParent === "number" &&
      Number.isFinite(initialQuery.maxPerParent)
    ) {
      const clamped = Math.max(
        1,
        Math.min(maxResults, Math.floor(initialQuery.maxPerParent)),
      );
      maxPerParent = clamped;
      maxPerParentInput = String(clamped);
    }
    if (typeof initialQuery.useRaceBonus === "boolean") {
      void appBridge.controller.applyTransientUseRaceBonus(initialQuery.useRaceBonus);
    }
    if (initialQuery.objective === "child-first" || initialQuery.objective === "min-151") {
      objective = initialQuery.objective;
    }
  });

  // Clean removed characters if global exclusion changes
  $effect(() => {
    const avail = new Set(appBridge.snap.availableCharacters);
    if (rootChar && !avail.has(rootChar)) {
      rootChar = "";
    }
    let changed = false;
    const nextFixed: Partial<Record<TreeSlotNodeId, string>> = { ...fixedSlots };
    for (const [k, v] of Object.entries(nextFixed)) {
      if (v && !avail.has(v)) {
        delete nextFixed[Number(k)];
        changed = true;
      }
    }
    if (changed) fixedSlots = nextFixed;
  });

  // Active fixed nodes within current depth (domain slots are excluded from fixed-duplicate errors)
  const activeFixedByNode = $derived.by(() => {
    const maxNode = getNodeCountForDepth(depth);
    const map: Partial<Record<TreeNodeId, string>> = {};
    if (rootChar) map[1] = rootChar;
    for (let nid = 2; nid <= maxNode; nid++) {
      if (domainSlots[nid]) continue;
      const val = fixedSlots[nid];
      if (val) map[nid] = val;
    }
    return map;
  });

  const validation = $derived.by(() => validateTreeSelection(depth, activeFixedByNode));

  // Evaluate live compatibility scores for any completed 7-node depth-2 subtrees on the canvas
  $effect(() => {
    if (!appBridge.snap.initialized) return;
    const currentDepth = depth;
    const fixedSnapshot = { ...activeFixedByNode };
    const useRb = appBridge.snap.effectiveUseRaceBonus;
    void appBridge.snap.version;

    const seq = ++evalSeq;
    void appBridge.controller
      .evaluateBoardSubtrees(currentDepth, fixedSnapshot, useRb)
      .then((scores) => {
        if (seq !== evalSeq) return;
        liveSubtreeScores = scores;
      })
      .catch(() => {
        if (seq !== evalSeq) return;
        liveSubtreeScores = {};
      });
  });

  // Always-on instant search (with slight debounce at depth >= 4 to stay responsive)
  $effect(() => {
    if (!appBridge.snap.initialized) return;
    const currentDepth = depth;
    const currentObjective = objective;
    const currentRoot = rootChar;
    const currentFixed = $state.snapshot(fixedSlots);
    const currentDomains = domainSlots;
    const currentAllowDup = allowDuplicates;
    const currentMpp = maxPerParent;
    const currentMaxRes = maxResults;
    const currentUseRb = appBridge.snap.effectiveUseRaceBonus;
    void appBridge.snap.activeExcludeProfileId;
    void appBridge.snap.version;

    if (!validation.isValid || !currentRoot) {
      searchSeq++;
      searching = false;
      results = [];
      subtreeScoresList = [];
      lastElapsedMs = null;
      return;
    }

    const reqSeq = ++searchSeq;
    const maxNode = getNodeCountForDepth(currentDepth);
    const scopedFixed: Partial<Record<TreeSlotNodeId, string>> = {};
    const resolvedDomains: Partial<Record<TreeSlotNodeId, string[]>> = {};

    for (let nid = 2; nid <= maxNode; nid++) {
      const spec = currentDomains[nid];
      if (spec) {
        resolvedDomains[nid] = appBridge.controller.resolveSlotDomain(spec);
      } else if (currentFixed[nid]) {
        scopedFixed[nid] = currentFixed[nid];
      }
    }

    const runSearch = (): void => {
      if (reqSeq !== searchSeq) return;
      searching = true;
      void appBridge.controller
        .search({
          depth: currentDepth,
          rootCharacter: currentRoot,
          partialNodes: scopedFixed,
          domainNodes: resolvedDomains,
          allowDuplicates: currentAllowDup,
          maxPerParent: currentMpp,
          maxResults: currentMaxRes,
          useRaceBonus: currentUseRb,
          objective: currentObjective,
        })
        .then((res) => {
          if (reqSeq !== searchSeq) return;
          results = res.results;
          subtreeScoresList = res.subtreeScores;
          lastElapsedMs = res.elapsedMs;
        })
        .catch((err) => {
          if (reqSeq !== searchSeq) return;
          const msg = appBridge.formatError(err);
          if (msg !== "Search aborted.") {
            appBridge.pushToast(
              appBridge.tr("toast.search_error", { message: msg }),
              "error",
              5000,
            );
          }
        })
        .finally(() => {
          if (reqSeq === searchSeq) {
            searching = false;
          }
        });
    };

    if (currentDepth >= 4) {
      const timer = setTimeout(runSearch, 120);
      return () => clearTimeout(timer);
    }
    runSearch();
  });

  async function abortCurrentSearch(): Promise<void> {
    searchSeq++;
    searching = false;
    try {
      await appBridge.controller.abortSearch();
      appBridge.pushToast(appBridge.tr("toast.search_aborted"), "info", 2200);
    } catch {
      // Ignore abort cleanup error
    }
  }

  function setNodeFixed(nodeId: TreeNodeId, chara: string | null): void {
    if (nodeId === 1) {
      rootChar = chara ?? "";
      return;
    }
    const nextDomain = { ...domainSlots };
    delete nextDomain[nodeId];
    domainSlots = nextDomain;

    const nextFixed = { ...fixedSlots };
    if (chara) nextFixed[nodeId] = chara;
    else delete nextFixed[nodeId];
    fixedSlots = nextFixed;
  }

  function setNodeDomain(nodeId: TreeNodeId, spec: SlotDomainSpec | null): void {
    if (nodeId === 1) return;
    const nextFixed = { ...fixedSlots };
    delete nextFixed[nodeId];
    fixedSlots = nextFixed;

    const nextDomain = { ...domainSlots };
    if (spec) nextDomain[nodeId] = spec;
    else delete nextDomain[nodeId];
    domainSlots = nextDomain;
  }

  function clearNode(nodeId: TreeNodeId): void {
    if (nodeId === 1) {
      rootChar = "";
      return;
    }
    const nextFixed = { ...fixedSlots };
    delete nextFixed[nodeId];
    fixedSlots = nextFixed;

    const nextDomain = { ...domainSlots };
    delete nextDomain[nodeId];
    domainSlots = nextDomain;
  }

  function resetAll(): void {
    rootChar = "";
    fixedSlots = {};
    domainSlots = {};
    results = [];
    subtreeScoresList = [];
    liveSubtreeScores = {};
    lastElapsedMs = null;
  }

  // Notify App.svelte so the right hamburger button displays live count/spinner/error badges
  $effect(() => {
    onStatusChange?.({
      count: results.length,
      searching,
      hasError: validation.errorNodes.size > 0,
      hasRoot: Boolean(rootChar),
    });
  });

  // Mobile drag-and-drop edge auto-scroll so dragging from bottom results up to canvas works cleanly
  let dragAutoScrollRaf: number | null = null;
  let lastDragPointerY = 0;

  function stopDragAutoScroll(): void {
    if (dragAutoScrollRaf !== null) {
      cancelAnimationFrame(dragAutoScrollRaf);
      dragAutoScrollRaf = null;
    }
  }

  function stepDragAutoScroll(): void {
    if (!dragState || typeof window === "undefined") {
      dragAutoScrollRaf = null;
      return;
    }
    if (window.innerWidth < 1024) {
      const edge = 72;
      const vh = window.innerHeight;
      let delta = 0;
      if (lastDragPointerY < edge) {
        delta = -Math.ceil(((edge - lastDragPointerY) / edge) * 14);
      } else if (lastDragPointerY > vh - edge) {
        delta = Math.ceil(((lastDragPointerY - (vh - edge)) / edge) * 14);
      }
      if (delta !== 0) {
        window.scrollBy(0, delta);
        const hit = hitTestTreeNode(dragState.x, dragState.y);
        if (hit !== dragState.targetNodeId) {
          dragState = { ...dragState, targetNodeId: hit };
        }
      }
    }
    dragAutoScrollRaf = requestAnimationFrame(stepDragAutoScroll);
  }

  onDestroy(() => {
    stopDragAutoScroll();
  });

  // Drag & Drop handlers (Sidebar result -> arbitrary TreeCanvas node)
  function startResultDrag(
    idx: number,
    point: { clientX: number; clientY: number; pointerId: number; pointerType: string },
  ): void {
    const res = results[idx];
    if (!res) return;
    const rDepth = Math.max(2, getDepthFromNodeCount(res.assignment.length));
    lastDragPointerY = point.clientY;
    dragState = {
      resultIdx: idx,
      result: res,
      subtreeScores: subtreeScoresList[idx] ?? [res.score],
      resultDepth: rDepth,
      pointerType: point.pointerType,
      x: point.clientX,
      y: point.clientY,
      targetNodeId: hitTestTreeNode(point.clientX, point.clientY),
    };
    stopDragAutoScroll();
    dragAutoScrollRaf = requestAnimationFrame(stepDragAutoScroll);
  }

  function hitTestTreeNode(clientX: number, clientY: number): TreeNodeId | null {
    const el = document.elementFromPoint(clientX, clientY);
    const nodeEl = el?.closest<HTMLElement>("[data-tree-node-id]");
    if (!nodeEl) return null;
    const parsed = Number.parseInt(nodeEl.dataset.treeNodeId ?? "", 10);
    return Number.isFinite(parsed) && parsed >= 1 ? parsed : null;
  }

  function updateDragPosition(clientX: number, clientY: number): void {
    if (!dragState) return;
    lastDragPointerY = clientY;
    const hit = hitTestTreeNode(clientX, clientY);
    dragState = {
      ...dragState,
      x: clientX,
      y: clientY,
      targetNodeId: hit,
    };
  }

  function finishDrag(clientX: number, clientY: number): void {
    if (!dragState) return;
    stopDragAutoScroll();
    const finalTarget = hitTestTreeNode(clientX, clientY) ?? dragState.targetNodeId;
    const dropped = dragState;
    dragState = null;
    if (finalTarget !== null) {
      graftResultOntoNode(dropped.result, dropped.resultDepth, finalTarget);
    }
  }

  function cancelDrag(): void {
    stopDragAutoScroll();
    dragState = null;
  }

  function onGlobalPointerMove(e: PointerEvent): void {
    if (!dragState) return;
    updateDragPosition(e.clientX, e.clientY);
  }

  function onGlobalPointerUp(e: PointerEvent): void {
    if (!dragState) return;
    finishDrag(e.clientX, e.clientY);
  }

  function onGlobalPointerCancel(e: PointerEvent): void {
    if (!dragState) return;
    if (e.pointerType === "mouse" || dragState.pointerType !== "touch") {
      cancelDrag();
    }
  }

  // Non-passive touch listeners lock page scroll during active long-press drag on iOS/Android
  $effect(() => {
    if (typeof window === "undefined") return;

    const handleGlobalTouchMove = (e: TouchEvent): void => {
      if (!dragState) return;
      e.preventDefault();
      const t = e.touches[0];
      if (t) updateDragPosition(t.clientX, t.clientY);
    };

    const handleGlobalTouchEnd = (e: TouchEvent): void => {
      if (!dragState) return;
      const t = e.changedTouches[0];
      finishDrag(t ? t.clientX : dragState.x, t ? t.clientY : dragState.y);
    };

    const handleGlobalTouchCancel = (): void => {
      if (dragState) cancelDrag();
    };

    window.addEventListener("touchmove", handleGlobalTouchMove, { passive: false });
    window.addEventListener("touchend", handleGlobalTouchEnd, { passive: true });
    window.addEventListener("touchcancel", handleGlobalTouchCancel, { passive: true });
    return () => {
      window.removeEventListener("touchmove", handleGlobalTouchMove);
      window.removeEventListener("touchend", handleGlobalTouchEnd);
      window.removeEventListener("touchcancel", handleGlobalTouchCancel);
    };
  });

  function graftResultOntoNode(
    res: SearchResult,
    resultDepth: number,
    targetRoot: TreeNodeId,
  ): void {
    const targetDepth = getNodeDepth(targetRoot);
    const neededDepth = targetDepth + resultDepth;
    const clipped = neededDepth > MAX_UI_TREE_DEPTH;
    const nextDepth = Math.min(MAX_UI_TREE_DEPTH, Math.max(depth, neededDepth));
    const maxNodeId = getNodeCountForDepth(nextDepth);
    const srcCount = res.assignment.length;

    const nextFixed = { ...fixedSlots };
    const nextDomains = { ...domainSlots };
    let nextRoot = rootChar;
    let placedCount = 0;

    for (let src = 1; src <= srcCount; src++) {
      const dst = mapGraftNode(targetRoot, src);
      if (dst > maxNodeId) continue;
      const chara = res.assignment[src - 1];
      if (!chara) continue;
      if (dst === 1) {
        nextRoot = chara;
      } else {
        nextFixed[dst] = chara;
        delete nextDomains[dst];
      }
      placedCount++;
    }

    const expanded = nextDepth > depth;
    depth = nextDepth;
    rootChar = nextRoot;
    fixedSlots = nextFixed;
    domainSlots = nextDomains;

    const slotLabel = getNodeRoleLabel(targetRoot, (k, p) => appBridge.tr(k, p));
    if (clipped) {
      appBridge.pushToast(
        appBridge.tr("toast.graft_clipped", {
          slot: slotLabel,
          count: placedCount,
          maxDepth: MAX_UI_TREE_DEPTH,
        }),
        "warning",
        3800,
      );
    } else if (expanded) {
      appBridge.pushToast(
        appBridge.tr("toast.graft_expanded", {
          slot: slotLabel,
          count: placedCount,
          depth: nextDepth,
        }),
        "success",
        3000,
      );
    } else {
      appBridge.pushToast(
        appBridge.tr("toast.graft_placed", {
          slot: slotLabel,
          count: placedCount,
        }),
        "info",
        2400,
      );
    }
  }

  function openResultModal(idx: number, initialSubtreeRoot: number | null = null): void {
    const item = results[idx];
    if (!item) return;
    modalDetail = {
      score: item.score,
      assignment: item.assignment.slice(),
      subtreeScores: (subtreeScoresList[idx] ?? [item.score]).slice(),
      initialSubtreeRoot,
    };
  }

  function openCanvasSubtreeModal(rootNodeId: TreeNodeId): void {
    const score = liveSubtreeScores[rootNodeId];
    if (score === undefined) return;
    // Extract the 7-node tuple from activeFixedByNode
    const maxNode = getNodeCountForDepth(depth);
    const fullArr = new Array<string>(maxNode).fill("");
    for (let u = 1; u <= maxNode; u++) {
      fullArr[u - 1] = activeFixedByNode[u] ?? "";
    }
    const tuple = extractSubtreeAssignment(fullArr, rootNodeId);
    if (tuple.some((c) => !c)) return;
    modalDetail = {
      score,
      assignment: tuple.slice(),
      subtreeScores: [score],
      initialSubtreeRoot: 1,
    };
  }

  async function copyShareUrl(): Promise<void> {
    if (!rootChar) return;
    const maxNode = getNodeCountForDepth(depth);
    const scopedFixed: Partial<Record<TreeSlotNodeId, string>> = {};
    for (let nid = 2; nid <= maxNode; nid++) {
      if (!domainSlots[nid] && fixedSlots[nid]) {
        scopedFixed[nid] = fixedSlots[nid];
      }
    }
    const hash = encodeSearchStateToHash({
      depth,
      objective,
      root: rootChar,
      fixed: scopedFixed,
      allowDuplicates,
      maxPerParent,
      maxResults,
      useRaceBonus: appBridge.snap.effectiveUseRaceBonus,
    });
    const url = `${window.location.origin}${buildDefaultPathname(getAppBasePath())}${hash}`;
    const ok = await copyTextToClipboard(url);
    appBridge.pushToast(
      ok ? appBridge.tr("toast.url_copied") : appBridge.tr("toast.copy_failed"),
      ok ? "success" : "error",
      2500,
    );
  }

  async function copyTreeText(
    score: number,
    assignment: readonly string[],
    subScores: readonly number[],
  ): Promise<void> {
    const text = formatResultCopyText(
      score,
      assignment,
      subScores,
      (k, p) => appBridge.tr(k, p),
      (c) => appBridge.trChara(c),
    );
    const ok = await copyTextToClipboard(text);
    appBridge.pushToast(
      ok ? appBridge.tr("toast.tree_copied") : appBridge.tr("toast.copy_failed"),
      ok ? "success" : "error",
      2000,
    );
  }

  async function copyResultByIdx(idx: number): Promise<void> {
    const item = results[idx];
    if (!item) return;
    await copyTreeText(item.score, item.assignment, subtreeScoresList[idx] ?? [item.score]);
  }
</script>

<svelte:window
  onpointermove={onGlobalPointerMove}
  onpointerup={onGlobalPointerUp}
  onpointercancel={onGlobalPointerCancel}
/>

<div class={`flex flex-1 flex-col lg:h-full lg:overflow-hidden ${dragState ? "select-none" : ""}`}>
  <!-- Left Sidebar: Overlay drawer on desktop (lg:), top collapsible panel on mobile (< lg) -->
  <LeftSidebar
    open={leftOpen}
    onClose={() => onCloseLeft?.()}
    searchControls={{
      depth,
      onDepthChange: (d) => (depth = d),
      objective,
      onObjectiveChange: (o) => (objective = o),
      allowDuplicates,
      onAllowDuplicatesChange: (v) => (allowDuplicates = v),
      maxResultsInput,
      onMaxResultsInput,
      onMaxResultsBlur,
      maxPerParentInput,
      onMaxPerParentInput,
      onMaxPerParentBlur,
      minResults: MIN_RESULTS,
      maxResultsLimit: MAX_RESULTS,
      maxResultsCurrent: maxResults,
      hasRoot: Boolean(rootChar),
      onResetAll: resetAll,
      onCopyShareUrl: copyShareUrl,
    }}
  />

  <!-- Main Workspace: Full-viewport Tree Canvas + Right Push Sidebar (desktop) / Always-expanded below canvas (mobile) -->
  <div class="flex flex-1 flex-col lg:h-full lg:flex-row lg:overflow-hidden">
    <div class="relative flex min-w-0 flex-1 flex-col lg:h-full">
      <TreeCanvas
        {depth}
        {rootChar}
        {fixedSlots}
        {domainSlots}
        errorNodes={validation.errorNodes}
        {liveSubtreeScores}
        isDraggingResult={dragState !== null}
        draggingResultDepth={dragState?.resultDepth ?? 2}
        dropTargetNodeId={dragState?.targetNodeId ?? null}
        {dropPreviewNodes}
        {desktopFooter}
        onResetAll={resetAll}
        onNodeClick={(nid) => (activePickerNode = nid)}
        onNodeClear={clearNode}
        onSubtreeScoreClick={openCanvasSubtreeModal}
      />
    </div>

    <!-- Desktop: push-mode right drawer (preserves expanded state across toggles). Mobile: always visible below canvas. -->
    <div class={rightOpen ? "block lg:flex lg:h-full lg:shrink-0" : "block lg:hidden"}>
      <ResultsSidebar
        {results}
        {subtreeScoresList}
        {searching}
        {lastElapsedMs}
        hasRoot={Boolean(rootChar)}
        hasValidationError={validation.errorNodes.size > 0}
        activeDragIdx={dragState?.resultIdx ?? null}
        {objective}
        onStartDrag={startResultDrag}
        onOpenModal={openResultModal}
        onCopyResult={copyResultByIdx}
        onAbortSearch={abortCurrentSearch}
        onClose={() => onCloseRight?.()}
      />
    </div>
  </div>
</div>

<!-- Unified Node Picker Modal (Single Char Search + Profile / Custom Pool) -->
{#if activePickerNode !== null}
  {@const nid = activePickerNode}
  <NodePickerModal
    nodeLabel={getNodeRoleLabel(nid, (k, p) => appBridge.tr(k, p))}
    isRoot={nid === 1}
    currentFixed={nid === 1 ? rootChar || null : (fixedSlots[nid] ?? null)}
    currentDomain={nid === 1 ? null : (domainSlots[nid] ?? null)}
    onSelectFixed={(c) => setNodeFixed(nid, c)}
    onApplyDomain={(spec) => setNodeDomain(nid, spec)}
    onClose={() => (activePickerNode = null)}
  />
{/if}

<!-- Large Graphical Detail Modal -->
{#if modalDetail}
  {@const md = modalDetail}
  <ResultDetailModal
    score={md.score}
    assignment={md.assignment}
    subtreeScores={md.subtreeScores}
    initialSubtreeRoot={md.initialSubtreeRoot}
    onCopyText={() => copyTreeText(md.score, md.assignment, md.subtreeScores)}
    onClose={() => (modalDetail = null)}
  />
{/if}

<!-- Floating Drag Ghost Pill -->
{#if dragState}
  {@const tokens = buildRankSummaryTokens(dragState.subtreeScores)}
  {@const isTouchDrag = dragState.pointerType !== "mouse"}
  {@const ghostLeft = isTouchDrag
    ? Math.max(12, Math.min((typeof window !== "undefined" ? window.innerWidth : 400) - 180, dragState.x - 80))
    : dragState.x + 14}
  {@const ghostTop = isTouchDrag ? Math.max(8, dragState.y - 52) : dragState.y + 14}
  <div
    class="pointer-events-none fixed z-50 flex items-center gap-2 rounded-lg border border-cyan-500 bg-white/95 px-3 py-1.5 text-xs shadow-xl dark:bg-slate-900/95"
    style={`left:${ghostLeft}px;top:${ghostTop}px;`}
  >
    <span class="font-semibold text-slate-400">#{dragState.resultIdx + 1}</span>
    <span class="font-extrabold tabular-nums text-slate-900 dark:text-slate-100">
      {dragState.result.score}
    </span>
    <span class="flex items-center gap-0.5 font-bold">
      {#each tokens as tok, i (i)}
        <span class={tok.cls}>
          {tok.symbol}{#if tok.count !== undefined}<span class="text-[10px]">×{tok.count}</span>{/if}
        </span>
      {/each}
    </span>
    {#if dragState.targetNodeId !== null}
      <span class="rounded bg-cyan-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
        → {getNodeRoleLabel(dragState.targetNodeId, (k, p) => appBridge.tr(k, p))}
      </span>
    {/if}
  </div>
{/if}
