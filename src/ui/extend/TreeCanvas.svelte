<script lang="ts">
  import { flushSync, type Snippet } from "svelte";
  import {
    getNodeCountForDepth,
    getNodeDepth,
    getNodeIndexInLevel,
    getSubtreeCountForDepth,
    MAX_UI_TREE_DEPTH,
    type TreeNodeId,
    type TreeSlotNodeId,
  } from "../../engine";
  import { appBridge } from "../../lib/appState.svelte";
  import type { SlotDomainSpec } from "../../store";
  import {
    computeTreeLayoutMetrics,
    getCompactNodeRoleLabel,
    getNodeRoleLabel,
    isVerticalWritingLocale,
    rankVisual,
  } from "./treeUiHelpers";

  interface Props {
    depth: number;
    rootChar: string;
    fixedSlots: Partial<Record<TreeSlotNodeId, string>>;
    domainSlots: Partial<Record<TreeSlotNodeId, SlotDomainSpec>>;
    errorNodes: Set<TreeNodeId>;
    liveSubtreeScores: Record<number, number>;
    isDraggingResult: boolean;
    draggingResultDepth: number;
    dropTargetNodeId: TreeNodeId | null;
    dropPreviewNodes: Set<TreeNodeId>;
    /** Extra top padding inside scrollable canvas (for desktop overlay HUD clearance). */
    overlayTopClearance?: number;
    /** Extra bottom padding inside scrollable canvas (for floating controls & slim footer). */
    overlayBottomClearance?: number;
    desktopFooter?: Snippet;
    onResetAll?: () => void;
    onNodeClick: (nodeId: TreeNodeId) => void;
    onNodeClear: (nodeId: TreeNodeId) => void;
    onSubtreeScoreClick: (rootNodeId: TreeNodeId) => void;
  }

  let {
    depth,
    rootChar,
    fixedSlots,
    domainSlots,
    errorNodes,
    liveSubtreeScores,
    isDraggingResult,
    draggingResultDepth,
    dropTargetNodeId,
    dropPreviewNodes,
    overlayTopClearance = 72,
    overlayBottomClearance = 84,
    desktopFooter,
    onResetAll,
    onNodeClick,
    onNodeClear,
    onSubtreeScoreClick,
  }: Props = $props();

  let scrollEl: HTMLDivElement | undefined = $state();
  let contentEl: HTMLDivElement | undefined = $state();
  let containerWidth = $state(900);
  let zoomMode = $state<"auto" | number>("auto");
  let isPanning = $state(false);
  let hoveredNodeId = $state<TreeNodeId | null>(null);
  let panStart: { x: number; y: number; scrollLeft: number; scrollTop: number; pointerId: number } | null = null;
  let pinchState: { startDist: number; startZoom: number; lastMidX: number; lastMidY: number } | null = null;
  let hasUserInteracted = false;
  let lastCenteredDepth: number | null = null;

  const MIN_ZOOM = 0.25;
  const MAX_ZOOM = 2.0;

  function clampZoom(z: number): number {
    return Math.round(Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z)) * 1000) / 1000;
  }

  function applyZoomAtPoint(targetZoom: number, clientX: number, clientY: number): void {
    if (!scrollEl || !contentEl) {
      zoomMode = clampZoom(targetZoom);
      return;
    }
    const oldZoom = effectiveZoom;
    const nextZoom = clampZoom(targetZoom);
    if (Math.abs(nextZoom - oldZoom) < 0.0005) return;

    const contentRect = contentEl.getBoundingClientRect();
    const logicalX = (clientX - contentRect.left) / oldZoom;
    const logicalY = (clientY - contentRect.top) / oldZoom;

    hasUserInteracted = true;
    flushSync(() => {
      zoomMode = nextZoom;
    });

    const nextContentRect = contentEl.getBoundingClientRect();
    scrollEl.scrollLeft += nextContentRect.left + logicalX * nextZoom - clientX;
    scrollEl.scrollTop += nextContentRect.top + logicalY * nextZoom - clientY;
  }

  function selectZoomPreset(mode: "auto" | number): void {
    if (!scrollEl || !contentEl) {
      zoomMode = mode;
      return;
    }
    const scrollRect = scrollEl.getBoundingClientRect();
    const anchorX = scrollRect.left + scrollRect.width / 2;
    const anchorY = scrollRect.top + scrollRect.height / 2;
    if (typeof mode === "number") {
      applyZoomAtPoint(mode, anchorX, anchorY);
      return;
    }
    const oldZoom = effectiveZoom;
    const contentRect = contentEl.getBoundingClientRect();
    const logicalX = (anchorX - contentRect.left) / oldZoom;
    const logicalY = (anchorY - contentRect.top) / oldZoom;
    hasUserInteracted = true;
    flushSync(() => {
      zoomMode = "auto";
    });
    const nextZoom = effectiveZoom;
    const nextContentRect = contentEl.getBoundingClientRect();
    scrollEl.scrollLeft += nextContentRect.left + logicalX * nextZoom - anchorX;
    scrollEl.scrollTop += nextContentRect.top + logicalY * nextZoom - anchorY;
  }

  const useVerticalText = $derived(isVerticalWritingLocale(appBridge.snap.locale));

  // Hybrid adaptive geometry (Option 3):
  // - Depth 2-4 CJK matches English/Korean (54px) with auto-computed gap from containerWidth.
  // - Depth 5 CJK uses 36px linear midpoint; Depth 6 CJK scales 18..24px on wide viewports.
  const nodeCount = $derived(getNodeCountForDepth(depth));
  const subtreeCount = $derived(getSubtreeCountForDepth(depth));
  const layout = $derived(
    computeTreeLayoutMetrics({
      depth,
      containerWidth,
      vertical: useVerticalText,
      compact: false,
    }),
  );
  const cardW = $derived(layout.cardW);
  const leafStep = $derived(layout.leafStep);
  const cardH = $derived(layout.cardH);
  const rowGap = $derived(layout.rowGap);
  const rowStep = $derived(cardH + rowGap);
  const padX = $derived(layout.padX);
  const padY = $derived(layout.padY);
  const logicalW = $derived(layout.logicalW);
  const logicalH = $derived(layout.logicalH);
  const centerLineX = $derived(layout.centerLineX);

  const effectiveZoom = $derived.by(() => {
    if (typeof zoomMode === "number") return zoomMode;
    if (logicalW <= containerWidth - 16) return 1;
    return Math.max(0.35, Math.min(1, (containerWidth - 16) / logicalW));
  });

  const scaledW = $derived(Math.ceil(logicalW * effectiveZoom));
  const scaledH = $derived(Math.ceil(logicalH * effectiveZoom));

  $effect(() => {
    if (!scrollEl || typeof ResizeObserver === "undefined") return;
    let rafId: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const nextWidth = entries[entries.length - 1]?.contentRect.width;
      if (nextWidth === undefined) return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        containerWidth = nextWidth;
        rafId = null;
      });
    });
    ro.observe(scrollEl);
    containerWidth = scrollEl.clientWidth || 900;
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  });

  // Center horizontally around the root ("子") whenever tree depth changes or initial layout settles
  $effect(() => {
    const el = scrollEl;
    const currentDepth = depth;
    void scaledW;
    void containerWidth;
    if (!el) return;

    const depthChanged = lastCenteredDepth !== currentDepth;
    if (depthChanged) {
      hasUserInteracted = false;
    }
    if (!depthChanged && hasUserInteracted) return;

    const centerScroll = (): void => {
      if (!depthChanged && hasUserInteracted) return;
      if (el.clientWidth <= 0 || el.scrollWidth <= 0) return;
      el.scrollLeft = Math.max(0, Math.round((el.scrollWidth - el.clientWidth) / 2));
      el.scrollTop = 0;
      lastCenteredDepth = currentDepth;
    };
    centerScroll();
    const rafId = requestAnimationFrame(centerScroll);
    return () => cancelAnimationFrame(rafId);
  });

  // Non-passive mouse wheel & 2-finger touch pinch zoom on the tree canvas
  $effect(() => {
    const el = scrollEl;
    if (!el) return;

    const handleWheel = (e: WheelEvent): void => {
      if (!e.ctrlKey && (e.deltaY === 0 || Math.abs(e.deltaX) > Math.abs(e.deltaY))) {
        return;
      }
      if (e.deltaY === 0) return;
      e.preventDefault();
      const rawDelta =
        e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
      const clampedDelta = Math.max(-240, Math.min(240, rawDelta));
      const sensitivity = e.ctrlKey ? 0.01 : 0.0015;
      applyZoomAtPoint(
        effectiveZoom * Math.exp(-clampedDelta * sensitivity),
        e.clientX,
        e.clientY,
      );
    };

    const startPinchFromTouches = (touches: TouchList): void => {
      const t0 = touches[0];
      const t1 = touches[1];
      if (!t0 || !t1) return;
      const dist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
      const midX = (t0.clientX + t1.clientX) / 2;
      const midY = (t0.clientY + t1.clientY) / 2;
      pinchState = {
        startDist: dist,
        startZoom: effectiveZoom,
        lastMidX: midX,
        lastMidY: midY,
      };
    };

    const handleTouchStart = (e: TouchEvent): void => {
      if (e.touches.length === 2 && !isDraggingResult) {
        e.preventDefault();
        hasUserInteracted = true;
        panStart = null;
        isPanning = false;
        startPinchFromTouches(e.touches);
      }
    };

    const handleTouchMove = (e: TouchEvent): void => {
      if (!pinchState || e.touches.length !== 2) return;
      e.preventDefault();
      const t0 = e.touches[0];
      const t1 = e.touches[1];
      if (!t0 || !t1) return;
      const dist = Math.max(10, Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY));
      const midX = (t0.clientX + t1.clientX) / 2;
      const midY = (t0.clientY + t1.clientY) / 2;
      el.scrollLeft -= midX - pinchState.lastMidX;
      el.scrollTop -= midY - pinchState.lastMidY;
      pinchState.lastMidX = midX;
      pinchState.lastMidY = midY;
      applyZoomAtPoint(pinchState.startZoom * (dist / pinchState.startDist), midX, midY);
    };

    const handleTouchEnd = (e: TouchEvent): void => {
      if (e.touches.length < 2) {
        pinchState = null;
      } else if (e.touches.length === 2 && !isDraggingResult) {
        startPinchFromTouches(e.touches);
      }
    };

    el.addEventListener("wheel", handleWheel, { passive: false });
    el.addEventListener("touchstart", handleTouchStart, { passive: false });
    el.addEventListener("touchmove", handleTouchMove, { passive: false });
    el.addEventListener("touchend", handleTouchEnd);
    el.addEventListener("touchcancel", handleTouchEnd);
    return () => {
      el.removeEventListener("wheel", handleWheel);
      el.removeEventListener("touchstart", handleTouchStart);
      el.removeEventListener("touchmove", handleTouchMove);
      el.removeEventListener("touchend", handleTouchEnd);
      el.removeEventListener("touchcancel", handleTouchEnd);
    };
  });

  function nodeCenterX(nodeId: number): number {
    const d = getNodeDepth(nodeId);
    const idx = getNodeIndexInLevel(nodeId);
    const span = Math.pow(2, depth - d) * leafStep;
    return padX + (idx + 0.5) * span + (layout.gap < 0 ? 0.5 : 0);
  }

  function nodeTopY(nodeId: number): number {
    return padY + getNodeDepth(nodeId) * rowStep;
  }

  function getFixedFor(nodeId: number): string | null {
    if (nodeId === 1) return rootChar || null;
    return fixedSlots[nodeId] ?? null;
  }

  function getDomainFor(nodeId: number): SlotDomainSpec | null {
    if (nodeId === 1) return null;
    return domainSlots[nodeId] ?? null;
  }

  function formatDomainBadge(spec: SlotDomainSpec): string {
    const resolved = appBridge.controller.resolveSlotDomain(spec);
    if (spec.type === "profile") {
      const name = appBridge.controller.getProfileDisplayName(spec.profileId) ?? "?";
      const suffix = spec.inverted ? appBridge.tr("search.slot_label_inverted") : "";
      return appBridge.tr("search.slot_label_profile", {
        name,
        suffix,
        count: resolved.length,
      });
    }
    return appBridge.tr("search.slot_label_custom", { count: resolved.length });
  }

  const hoveredChara = $derived(
    hoveredNodeId !== null && !domainSlots[hoveredNodeId]
      ? getFixedFor(hoveredNodeId)
      : null,
  );

  const hoveredLineageNodes = $derived.by(() => {
    const set = new Set<TreeNodeId>();
    if (hoveredNodeId === null || isDraggingResult) return set;
    // Include ancestors up to root
    let cur = hoveredNodeId;
    while (cur >= 1) {
      set.add(cur);
      cur = cur >> 1;
    }
    // Include immediate depth-2 subtree rooted at hovered node (when present)
    if (hoveredNodeId <= subtreeCount) {
      const p1 = hoveredNodeId * 2;
      const p2 = p1 + 1;
      set.add(p1);
      set.add(p2);
      set.add(p1 * 2);
      set.add(p1 * 2 + 1);
      set.add(p2 * 2);
      set.add(p2 * 2 + 1);
    }
    return set;
  });

  // Smooth mouse drag-to-pan on empty canvas background
  function onCanvasPointerDown(e: PointerEvent): void {
    if (isDraggingResult || e.pointerType !== "mouse" || e.button !== 0 || !scrollEl) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-tree-node-id], button, select, input")) return;
    hasUserInteracted = true;
    panStart = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: scrollEl.scrollLeft,
      scrollTop: scrollEl.scrollTop,
      pointerId: e.pointerId,
    };
    isPanning = true;
  }

  function onCanvasPointerMove(e: PointerEvent): void {
    if (!panStart || !scrollEl || e.pointerId !== panStart.pointerId) return;
    scrollEl.scrollLeft = panStart.scrollLeft - (e.clientX - panStart.x);
    scrollEl.scrollTop = panStart.scrollTop - (e.clientY - panStart.y);
  }

  function onCanvasPointerUp(): void {
    panStart = null;
    isPanning = false;
  }

  const connectors = $derived.by(() => {
    const firstLeaf = 1 << depth;
    const lines: Array<{
      id: number;
      d: string;
      isDrop: boolean;
      isError: boolean;
      isHover: boolean;
    }> = [];
    for (let u = 1; u < firstLeaf; u++) {
      const px = nodeCenterX(u);
      const py = nodeTopY(u) + cardH;
      // Place horizontal fork near the bottom of rowGap so stem-centered score pills sit cleanly above it
      const midY = py + rowGap - 7;
      for (const child of [u * 2, u * 2 + 1]) {
        const cx = nodeCenterX(child);
        const cy = nodeTopY(child);
        lines.push({
          id: child,
          d: `M ${px} ${py} V ${midY} H ${cx} V ${cy}`,
          isDrop: dropPreviewNodes.has(u) && dropPreviewNodes.has(child),
          isError: errorNodes.has(u) && errorNodes.has(child),
          isHover: hoveredLineageNodes.has(u) && hoveredLineageNodes.has(child),
        });
      }
    }
    return lines;
  });

  const nodes = $derived.by(() => {
    const list: Array<{
      id: number;
      depth: number;
      idxInLevel: number;
      x: number;
      y: number;
      isAltPair: boolean;
    }> = [];
    for (let id = 1; id <= nodeCount; id++) {
      const d = getNodeDepth(id);
      const idxInLevel = getNodeIndexInLevel(id);
      list.push({
        id,
        depth: d,
        idxInLevel,
        x: nodeCenterX(id) - cardW / 2,
        y: nodeTopY(id),
        isAltPair: d >= 2 && Math.floor(idxInLevel / 2) % 2 === 1,
      });
    }
    return list;
  });

  const liveSummary = $derived.by(() => {
    let filled = 0;
    let total = 0;
    for (let u = 1; u <= subtreeCount; u++) {
      const s = liveSubtreeScores[u];
      if (s !== undefined) {
        filled++;
        total += s;
      }
    }
    return { filled, total, allFilled: filled === subtreeCount && subtreeCount > 0 };
  });

  const zoomPresets = $derived(
    depth >= 5 ? ([0.35, 0.5, 0.75, 1] as const) : ([0.5, 0.75, 1] as const),
  );
  const isCustomZoom = $derived(
    typeof zoomMode === "number" &&
      !zoomPresets.some((p) => Math.abs(p - (zoomMode as number)) < 0.005),
  );
</script>

<svelte:window
  onpointermove={onCanvasPointerMove}
  onpointerup={onCanvasPointerUp}
  onpointercancel={onCanvasPointerUp}
/>

<section class="relative flex min-w-0 flex-1 flex-col bg-slate-50/70 lg:h-full dark:bg-slate-950">
  <!-- Drag active hint banner (floats below top HUD on desktop, inline top on mobile) -->
  {#if isDraggingResult}
    <div
      class="pointer-events-none z-20 mx-auto mt-2 rounded-full border border-cyan-300 bg-cyan-50/95 px-3.5 py-1 text-center text-xs font-semibold text-cyan-800 shadow-md backdrop-blur-sm lg:absolute lg:left-1/2 lg:mt-0 lg:-translate-x-1/2 dark:border-cyan-800 dark:bg-cyan-950/90 dark:text-cyan-200"
      style={`top:${Math.max(12, overlayTopClearance - 4)}px;`}
    >
      {appBridge.tr("tree.drop_banner")}
    </div>
  {/if}

  <!-- Scrollable Full-Bleed Top-Down Tree Viewport -->
  <div
    bind:this={scrollEl}
    role="region"
    aria-label={appBridge.tr("tree.canvas_title")}
    class={`relative min-h-[340px] max-h-[65dvh] flex-1 overflow-auto ${isPanning ? "cursor-grabbing select-none" : "cursor-grab"} lg:h-full lg:max-h-none`}
    style="touch-action: pan-x pan-y;"
    onpointerdown={onCanvasPointerDown}
  >
    <div
      class="mx-auto box-content px-2 pb-4 pt-3 lg:px-4 lg:pb-0 lg:pt-0"
      style={`width:${scaledW}px;min-height:${scaledH}px;`}
    >
      <!-- Desktop top clearance under floating translucent HUD -->
      <div class="hidden lg:block" style={`height:${Math.max(0, overlayTopClearance - 10)}px;`}></div>

      <div
        bind:this={contentEl}
        class="relative mx-auto"
        style={`width:${scaledW}px;height:${scaledH}px;`}
      >
        <div
          class="relative origin-top-left"
          style={`width:${logicalW}px;height:${logicalH}px;transform:scale(${effectiveZoom});`}
        >
          <!-- Orthogonal SVG Connector Lines & Center Lineage Guide -->
          <svg
            class="pointer-events-none absolute inset-0"
            width={logicalW}
            height={logicalH}
            viewBox={`0 0 ${logicalW} ${logicalH}`}
          >
            {#if depth >= 3}
              <line
                x1={centerLineX + (layout.gap < 0 ? 0.5 : 0)}
                y1={padY + cardH + rowGap}
                x2={centerLineX + (layout.gap < 0 ? 0.5 : 0)}
                y2={logicalH - padY}
                stroke="currentColor"
                stroke-width="1"
                stroke-dasharray="3 4"
                class="text-slate-300/70 dark:text-slate-700/70"
              />
            {/if}
            {#each connectors as c (c.id)}
              <path
                d={c.d}
                fill="none"
                stroke="currentColor"
                class={c.isDrop
                  ? "text-cyan-500 dark:text-cyan-400"
                  : c.isError
                    ? "text-rose-500"
                    : c.isHover
                      ? "text-cyan-500 dark:text-cyan-400"
                      : hoveredNodeId !== null && !isDraggingResult
                        ? "text-slate-200 dark:text-slate-800"
                        : "text-slate-300 dark:text-slate-700"}
                stroke-width={c.isDrop ? 2.5 : c.isHover ? 2 : 1.25}
                stroke-dasharray={c.isDrop ? "5 3" : undefined}
              />
            {/each}
          </svg>

          <!-- Zero-Margin Compressed Portrait Node Cards -->
          {#each nodes as nd (nd.id)}
            {@const fixed = getFixedFor(nd.id)}
            {@const domain = getDomainFor(nd.id)}
            {@const isErr = errorNodes.has(nd.id)}
            {@const isDropRoot = dropTargetNodeId === nd.id}
            {@const isDropSub = dropPreviewNodes.has(nd.id)}
            {@const isSameChara = Boolean(hoveredChara && !domain && fixed === hoveredChara && nd.id !== hoveredNodeId)}
            {@const isHovered = hoveredNodeId === nd.id && !isDraggingResult}
            {@const liveScore = nd.id <= subtreeCount ? liveSubtreeScores[nd.id] : undefined}
            {@const rm = liveScore !== undefined ? rankVisual(liveScore) : null}
            {@const roleLabel = getNodeRoleLabel(nd.id, (k, p) => appBridge.tr(k, p))}
            {@const compactRole = getCompactNodeRoleLabel(nd.id, (k, p) => appBridge.tr(k, p), useVerticalText)}
            {@const displayedRole = layout.useFullRoleLabel ? roleLabel : compactRole}
            {@const dispName = fixed ? appBridge.trChara(fixed) : ""}
            {@const neededDepth = isDropRoot ? nd.depth + draggingResultDepth : depth}
            {@const tooltip = `${roleLabel}${domain ? `: ${formatDomainBadge(domain)}` : fixed ? `: ${dispName}` : ""}${rm && liveScore !== undefined ? ` (${rm.symbol}${liveScore})` : ""}`}
            {@const shapeCls = layout.useFullRoleLabel
              ? "rounded-md px-0.5 py-0.5"
              : layout.gap >= 0
                ? "rounded-[3px] px-0 py-0.5"
                : "rounded-[2px] px-0 py-0.5"}

            <div
              role="group"
              aria-label={tooltip}
              data-tree-node-id={nd.id}
              onpointerenter={() => (hoveredNodeId = nd.id)}
              onpointerleave={() => {
                if (hoveredNodeId === nd.id) hoveredNodeId = null;
              }}
              class={`group absolute flex cursor-default flex-col items-center border text-center transition-colors select-none ${shapeCls} ${
                isDropRoot
                  ? "z-30 border-cyan-500 bg-cyan-100/95 ring-2 ring-cyan-500 shadow-lg dark:bg-cyan-900/80"
                  : isDropSub
                    ? "z-20 border-dashed border-cyan-500 bg-cyan-50/90 dark:bg-cyan-950/60"
                    : isErr
                      ? "z-20 border-rose-500 bg-rose-50 ring-1 ring-rose-400 dark:bg-rose-950/50"
                      : isSameChara
                        ? "z-20 border-amber-500 bg-amber-50/95 ring-2 ring-amber-400/90 dark:border-amber-400 dark:bg-amber-950/60"
                        : isHovered
                          ? "z-20 border-cyan-500 bg-cyan-50/70 shadow-sm dark:border-cyan-400 dark:bg-cyan-950/40"
                          : domain
                            ? "z-10 border-cyan-500/80 bg-cyan-50/85 hover:z-20 hover:border-cyan-600 dark:border-cyan-700 dark:bg-cyan-950/45"
                            : fixed
                              ? nd.depth === 0
                                ? "z-10 border-cyan-600 bg-white shadow-xs hover:z-20 hover:border-cyan-500 dark:border-cyan-600 dark:bg-slate-900"
                                : nd.isAltPair
                                  ? "border-slate-300 bg-slate-100/90 hover:z-20 hover:border-cyan-500 dark:border-slate-700 dark:bg-slate-800/80"
                                  : "border-slate-300 bg-white hover:z-20 hover:border-cyan-500 dark:border-slate-700 dark:bg-slate-900"
                              : nd.depth === 0
                                ? "z-10 border-dashed border-cyan-400 bg-white/95 hover:z-20 hover:border-cyan-600 dark:border-cyan-700 dark:bg-slate-900/95"
                                : nd.isAltPair
                                  ? "border-slate-200 bg-slate-100/70 hover:z-20 hover:border-cyan-400 dark:border-slate-800 dark:bg-slate-800/40"
                                  : "border-slate-200 bg-white/90 hover:z-20 hover:border-cyan-400 dark:border-slate-800 dark:bg-slate-900/75"
              }`}
              style={`left:${nd.x}px;top:${nd.y}px;width:${cardW}px;height:${cardH}px;`}
              title={tooltip}
            >
              <!-- Adaptive Role Strip (full label when cardW >= 34px, compact number otherwise) -->
              <span
                class={`w-full shrink-0 truncate text-center font-bold leading-[1.1] tabular-nums ${
                  layout.useFullRoleLabel
                    ? "text-[9px]"
                    : useVerticalText
                      ? "text-[7.5px] tracking-tighter"
                      : "text-[9px]"
                } ${
                  nd.depth === 0
                    ? "text-cyan-700 dark:text-cyan-400"
                    : "text-slate-500 dark:text-slate-400"
                }`}
              >
                {displayedRole}
              </span>

              <!-- Floating Clear Button (zero interior width cost) -->
              {#if (fixed || domain) && !isDraggingResult}
                <button
                  type="button"
                  class="absolute -right-1.5 -top-1.5 z-30 flex h-3.5 w-3.5 items-center justify-center rounded-full border border-slate-300 bg-white text-[9px] font-bold leading-none text-slate-500 opacity-0 shadow-sm transition hover:border-rose-400 hover:bg-rose-50 hover:text-rose-600 group-focus-within:opacity-100 group-hover:opacity-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-rose-950 dark:hover:text-rose-300"
                  aria-label={appBridge.tr("picker.clear_node")}
                  title={appBridge.tr("picker.clear_node")}
                  onclick={(e) => {
                    e.stopPropagation();
                    onNodeClear(nd.id);
                  }}
                >
                  ×
                </button>
              {/if}

              <!-- Clickable Character Body: Tight Vertical CJK or Multi-line Horizontal -->
              <button
                type="button"
                class="flex min-h-0 w-full flex-1 cursor-pointer items-center justify-center overflow-hidden p-0 focus:outline-none"
                onclick={() => onNodeClick(nd.id)}
              >
                {#if domain}
                  {#if useVerticalText}
                    <span
                      class="max-h-full overflow-hidden whitespace-nowrap text-[9.5px] font-semibold leading-none tracking-tight text-cyan-800 dark:text-cyan-200"
                      style="writing-mode: vertical-rl; text-orientation: mixed;"
                    >
                      {formatDomainBadge(domain)}
                    </span>
                  {:else}
                    <span class="line-clamp-5 w-full break-words text-center text-[9px] font-semibold leading-tight text-cyan-800 dark:text-cyan-200">
                      {formatDomainBadge(domain)}
                    </span>
                  {/if}
                {:else if fixed}
                  {#if useVerticalText}
                    <span
                      class={`max-h-full overflow-hidden whitespace-nowrap font-bold leading-none tracking-tight text-slate-900 dark:text-slate-100 ${
                        layout.useFullRoleLabel ? "text-[12px]" : "text-[11px]"
                      }`}
                      style="writing-mode: vertical-rl; text-orientation: mixed;"
                    >
                      {dispName}
                    </span>
                  {:else}
                    <span class="line-clamp-5 w-full break-words text-center text-[9.5px] font-bold leading-tight text-slate-900 dark:text-slate-100">
                      {dispName}
                    </span>
                  {/if}
                {:else}
                  {@const placeholder =
                    nd.depth === 0
                      ? appBridge.tr("tree.pick_child")
                      : useVerticalText && !layout.useFullRoleLabel
                        ? "未"
                        : appBridge.tr("common.unselected")}
                  {#if useVerticalText}
                    <span
                      class={`max-h-full overflow-hidden whitespace-nowrap leading-none text-slate-300 dark:text-slate-600 ${
                        layout.useFullRoleLabel ? "text-[10.5px]" : "text-[9.5px]"
                      }`}
                      style="writing-mode: vertical-rl; text-orientation: mixed;"
                    >
                      {placeholder}
                    </span>
                  {:else}
                    <span class="line-clamp-3 w-full break-words text-center text-[8.5px] leading-tight text-slate-400 dark:text-slate-500">
                      {placeholder}
                    </span>
                  {/if}
                {/if}
              </button>

              <!-- Stem-Centered Floating Subtree Score Pill (never truncated even on 18px cards) -->
              {#if rm && liveScore !== undefined}
                <button
                  type="button"
                  class={`absolute left-1/2 top-[calc(100%+2px)] z-15 -translate-x-1/2 cursor-pointer whitespace-nowrap rounded border px-1 py-[1px] text-[9px] font-bold leading-none shadow-xs transition hover:z-30 hover:opacity-85 tabular-nums ${rm.badgeCls}`}
                  title={appBridge.tr("tree.live_subtree_tip", {
                    slot: roleLabel,
                    score: liveScore,
                  })}
                  onclick={(e) => {
                    e.stopPropagation();
                    onSubtreeScoreClick(nd.id);
                  }}
                >
                  {rm.symbol}{liveScore}
                </button>
              {/if}

              <!-- Drop indicator badge when hovered as drop root -->
              {#if isDropRoot}
                <div class="pointer-events-none absolute -top-5 left-1/2 -translate-x-1/2 whitespace-nowrap rounded bg-cyan-700 px-1.5 py-0.5 text-[10px] font-bold text-white shadow">
                  {#if neededDepth > depth && neededDepth <= MAX_UI_TREE_DEPTH}
                    {appBridge.tr("tree.drop_expand_hint", { depth: neededDepth })}
                  {:else if neededDepth > MAX_UI_TREE_DEPTH}
                    {appBridge.tr("tree.drop_clip_hint", { max: MAX_UI_TREE_DEPTH })}
                  {:else}
                    {appBridge.tr("tree.drop_here_hint")}
                  {/if}
                </div>
              {/if}
            </div>
          {/each}
        </div>
      </div>

      <!-- Desktop bottom clearance above floating controls & slim footer -->
      <div class="hidden lg:block" style={`height:${overlayBottomClearance}px;`}></div>
    </div>
  </div>

  <!-- Bottom HUD Bar: Mobile = inline strip (Zoom Pill + Mobile-only Reset All); Desktop = single flex-wrap overlay row (Left Zoom Pill + Right Footer Pill, never overlapping) -->
  <div class="pointer-events-none z-20 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200/70 bg-white/80 px-2.5 py-1.5 lg:absolute lg:inset-x-2.5 lg:bottom-2.5 lg:items-end lg:border-t-0 lg:bg-transparent lg:p-0 dark:border-slate-800 dark:bg-slate-900/80 lg:dark:bg-transparent">
    <div class="pointer-events-auto flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white/90 px-2.5 py-1.5 text-[11px] shadow-md backdrop-blur-md dark:border-slate-700/90 dark:bg-slate-900/90">
      <span class="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
        {appBridge.tr("tree.depth_meta", {
          depth,
          nodes: nodeCount,
          subtrees: subtreeCount,
        })}
      </span>

      {#if liveSummary.filled > 0}
        <span class="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 font-semibold text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
          {#if liveSummary.allFilled}
            {appBridge.tr("tree.live_total", { score: liveSummary.total })}
          {:else}
            {appBridge.tr("tree.live_partial", {
              filled: liveSummary.filled,
              total: subtreeCount,
              score: liveSummary.total,
            })}
          {/if}
        </span>
      {/if}

      <div class="flex items-center gap-1 border-l border-slate-200 pl-1.5 dark:border-slate-700">
        <span class="hidden text-slate-500 sm:inline">{appBridge.tr("tree.zoom_label")}</span>
        <button
          type="button"
          class={`rounded border px-1.5 py-0.5 transition ${zoomMode === "auto" ? "border-cyan-600 bg-cyan-50 font-semibold text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300" : "border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"}`}
          onclick={() => selectZoomPreset("auto")}
        >
          {appBridge.tr("tree.zoom_auto")}
        </button>
        {#each zoomPresets as z (z)}
          <button
            type="button"
            class={`rounded border px-1.5 py-0.5 transition ${typeof zoomMode === "number" && Math.abs(zoomMode - z) < 0.005 ? "border-cyan-600 bg-cyan-50 font-semibold text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300" : "border-slate-300 hover:bg-slate-100 dark:border-slate-700 dark:hover:bg-slate-800"}`}
            onclick={() => selectZoomPreset(z)}
          >
            {Math.round(z * 100)}%
          </button>
        {/each}
        {#if isCustomZoom}
          <span
            class="rounded border border-cyan-600 bg-cyan-50 px-1.5 py-0.5 font-semibold tabular-nums text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300"
          >
            {Math.round(effectiveZoom * 100)}%
          </span>
        {/if}
      </div>
    </div>

    {#if onResetAll}
      <button
        type="button"
        class="pointer-events-auto inline-flex shrink-0 items-center rounded-xl border border-slate-300/90 bg-white/90 px-2.5 py-1.5 text-[11px] font-medium text-slate-700 shadow-sm transition hover:bg-slate-100 active:bg-slate-200 lg:hidden dark:border-slate-700/90 dark:bg-slate-900/90 dark:text-slate-200 dark:hover:bg-slate-800"
        onclick={onResetAll}
      >
        {appBridge.tr("search.reset_all")}
      </button>
    {/if}

    {#if desktopFooter}
      <div class="hidden lg:ml-auto lg:flex">
        {@render desktopFooter()}
      </div>
    {/if}
  </div>
</section>
