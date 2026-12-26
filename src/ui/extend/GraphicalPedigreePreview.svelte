<script lang="ts">
  import {
    getDepthFromNodeCount,
    getNodeCountForDepth,
    getNodeDepth,
    getNodeIndexInLevel,
    getSubtreeCountForDepth,
  } from "../../engine";
  import { appBridge } from "../../lib/appState.svelte";
  import {
    computeTreeLayoutMetrics,
    getCompactNodeRoleLabel,
    getNodeRoleLabel,
    isVerticalWritingLocale,
    rankVisual,
  } from "./treeUiHelpers";

  interface Props {
    assignment: readonly string[];
    subtreeScores: readonly number[];
    selectedSubtreeRoot?: number | null;
    compact?: boolean;
    maxHeightClass?: string;
    onSelectSubtree?: (rootNodeId: number | null) => void;
    onBackgroundDblClick?: () => void;
  }

  let {
    assignment,
    subtreeScores,
    selectedSubtreeRoot = null,
    compact = false,
    maxHeightClass = "",
    onSelectSubtree,
    onBackgroundDblClick,
  }: Props = $props();

  let scrollEl: HTMLDivElement | undefined = $state();
  let containerWidth = $state(0);
  let fitMode = $state<"fit" | "actual">("fit");
  let hoveredNodeId = $state<number | null>(null);
  let isPanning = $state(false);
  let panStart: {
    x: number;
    y: number;
    scrollLeft: number;
    scrollTop: number;
    pointerId: number;
    moved: boolean;
  } | null = null;
  let suppressNextClick = false;
  let needsCenter = true;
  let prevClientWidth = 0;

  const depth = $derived(Math.max(2, getDepthFromNodeCount(assignment.length)));
  const nodeCount = $derived(getNodeCountForDepth(depth));
  const subtreeCount = $derived(getSubtreeCountForDepth(depth));
  const useVerticalText = $derived(isVerticalWritingLocale(appBridge.snap.locale));

  // Hybrid adaptive geometry (Option 3):
  // - Sidebar (`compact = true`): fluid width & gap responding live to sidebar drag-resize.
  // - Detail Modal (`compact = false`): stable depth-based widths matching TreeCanvas.
  const layout = $derived(
    computeTreeLayoutMetrics({
      depth,
      containerWidth: containerWidth || (compact ? 340 : 1200),
      vertical: useVerticalText,
      compact,
    }),
  );
  const cardW = $derived(layout.cardW);
  const leafStep = $derived(layout.leafStep);
  const cardH = $derived(layout.cardH);
  const rowGap = $derived(layout.rowGap);
  const rowStep = $derived(cardH + rowGap);
  const padX = $derived(layout.padX);
  const padY = $derived(layout.padY);
  const totalW = $derived(layout.logicalW);
  const totalH = $derived(layout.logicalH);
  const centerLineX = $derived(layout.centerLineX);

  // Automatically scale to fit sidebar/modal width (zero horizontal scroll by default)
  const needsScale = $derived(containerWidth > 0 && totalW > containerWidth - 4);
  const scale = $derived(
    fitMode === "fit" && needsScale
      ? Math.max(0.28, (containerWidth - 4) / totalW)
      : 1,
  );
  const scaledW = $derived(Math.ceil(totalW * scale));
  const scaledH = $derived(Math.ceil(totalH * scale));

  function tryCenterScroll(el: HTMLDivElement): boolean {
    if (el.clientWidth <= 0 || el.scrollWidth <= 0) return false;
    el.scrollLeft = Math.max(0, Math.round((el.scrollWidth - el.clientWidth) / 2));
    return true;
  }

  // Center horizontally around the root ("子") whenever assignment, width, or fit mode changes
  $effect(() => {
    const el = scrollEl;
    void scaledW;
    void assignment;
    void fitMode;
    if (!el) return;
    needsCenter = true;
    if (tryCenterScroll(el)) {
      needsCenter = false;
    }
    const rafId = requestAnimationFrame(() => {
      if (tryCenterScroll(el)) {
        needsCenter = false;
      }
    });
    return () => cancelAnimationFrame(rafId);
  });

  // Track container width live (sidebar drag-resize & hidden-to-visible transitions)
  $effect(() => {
    const el = scrollEl;
    if (!el || typeof ResizeObserver === "undefined") return;
    const initW = el.clientWidth;
    prevClientWidth = initW;
    if (initW > 0) containerWidth = initW;
    let rafId: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const nextWidth = entries[entries.length - 1]?.contentRect.width ?? el.clientWidth;
      containerWidth = nextWidth;
      if (nextWidth > 0 && (needsCenter || (prevClientWidth === 0 && el.scrollLeft === 0))) {
        if (tryCenterScroll(el)) {
          needsCenter = false;
        }
        if (rafId !== null) cancelAnimationFrame(rafId);
        rafId = requestAnimationFrame(() => {
          if (tryCenterScroll(el)) {
            needsCenter = false;
          }
          rafId = null;
        });
      }
      prevClientWidth = nextWidth;
    });
    ro.observe(el);
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      ro.disconnect();
    };
  });

  // Handle empty-canvas single-click (clear highlight) and double-click (expand details)
  // via DOM listeners on scrollEl so region semantics remain clean without a11y warnings.
  $effect(() => {
    const el = scrollEl;
    if (!el) return;

    const handleCanvasClick = (e: MouseEvent): void => {
      if (suppressNextClick) {
        suppressNextClick = false;
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-preview-node], [data-fit-toggle]")) return;
      if (selectedSubtreeRoot !== null) {
        onSelectSubtree?.(null);
      }
    };

    const handleCanvasDblClick = (e: MouseEvent): void => {
      if (suppressNextClick) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest("[data-preview-node], [data-fit-toggle]")) return;
      onBackgroundDblClick?.();
    };

    el.addEventListener("click", handleCanvasClick);
    el.addEventListener("dblclick", handleCanvasDblClick);
    return () => {
      el.removeEventListener("click", handleCanvasClick);
      el.removeEventListener("dblclick", handleCanvasDblClick);
    };
  });

  function onPreviewPointerDown(e: PointerEvent): void {
    if (e.pointerType !== "mouse" || e.button !== 0 || !scrollEl) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest("[data-fit-toggle]")) return;
    suppressNextClick = false;
    panStart = {
      x: e.clientX,
      y: e.clientY,
      scrollLeft: scrollEl.scrollLeft,
      scrollTop: scrollEl.scrollTop,
      pointerId: e.pointerId,
      moved: false,
    };
  }

  function onWindowPointerMove(e: PointerEvent): void {
    if (!panStart || !scrollEl || e.pointerId !== panStart.pointerId) return;
    const dx = e.clientX - panStart.x;
    const dy = e.clientY - panStart.y;
    if (!panStart.moved) {
      if (dx * dx + dy * dy < 16) return;
      panStart.moved = true;
      needsCenter = false;
      isPanning = true;
      suppressNextClick = true;
    }
    scrollEl.scrollLeft = panStart.scrollLeft - dx;
    scrollEl.scrollTop = panStart.scrollTop - dy;
  }

  function onWindowPointerUp(e: PointerEvent): void {
    if (panStart && e.pointerId === panStart.pointerId) {
      panStart = null;
      isPanning = false;
    }
  }

  function nodeCenterX(nodeId: number): number {
    const d = getNodeDepth(nodeId);
    const idx = getNodeIndexInLevel(nodeId);
    const span = Math.pow(2, depth - d) * leafStep;
    return padX + (idx + 0.5) * span + (layout.gap < 0 ? 0.5 : 0);
  }

  function nodeTopY(nodeId: number): number {
    return padY + getNodeDepth(nodeId) * rowStep;
  }

  const hoveredChara = $derived(
    hoveredNodeId !== null ? (assignment[hoveredNodeId - 1] ?? null) : null,
  );

  const hoveredLineageNodes = $derived.by(() => {
    const set = new Set<number>();
    if (hoveredNodeId === null) return set;
    let cur = hoveredNodeId;
    while (cur >= 1) {
      set.add(cur);
      cur = cur >> 1;
    }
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

  const connectors = $derived.by(() => {
    const firstLeaf = 1 << depth;
    const lines: Array<{ id: number; d: string; highlight: boolean; hover: boolean }> = [];
    const sel = selectedSubtreeRoot;
    const isInSelectedSubtree = (nId: number): boolean => {
      if (sel === null) return false;
      return (
        nId === sel ||
        nId === sel * 2 ||
        nId === sel * 2 + 1 ||
        nId === sel * 4 ||
        nId === sel * 4 + 1 ||
        nId === sel * 4 + 2 ||
        nId === sel * 4 + 3
      );
    };

    for (let u = 1; u < firstLeaf; u++) {
      const px = nodeCenterX(u);
      const py = nodeTopY(u) + cardH;
      // Leave vertical room for the stem-centered floating score pill above the horizontal fork
      const midY = py + rowGap - 5;
      for (const child of [u * 2, u * 2 + 1]) {
        const cx = nodeCenterX(child);
        const cy = nodeTopY(child);
        lines.push({
          id: child,
          d: `M ${px} ${py} V ${midY} H ${cx} V ${cy}`,
          highlight: isInSelectedSubtree(u) && isInSelectedSubtree(child),
          hover: hoveredLineageNodes.has(u) && hoveredLineageNodes.has(child),
        });
      }
    }
    return lines;
  });

  const nodes = $derived.by(() => {
    const list: Array<{
      id: number;
      depth: number;
      x: number;
      y: number;
      name: string;
      subScore: number | null;
      isAltPair: boolean;
    }> = [];
    for (let id = 1; id <= nodeCount; id++) {
      const d = getNodeDepth(id);
      const idxInLevel = getNodeIndexInLevel(id);
      const subScore =
        id <= subtreeCount && id - 1 < subtreeScores.length
          ? subtreeScores[id - 1]
          : null;
      list.push({
        id,
        depth: d,
        x: nodeCenterX(id) - cardW / 2,
        y: nodeTopY(id),
        name: assignment[id - 1] ?? "",
        subScore,
        isAltPair: d >= 2 && Math.floor(idxInLevel / 2) % 2 === 1,
      });
    }
    return list;
  });
</script>

<svelte:window
  onpointermove={onWindowPointerMove}
  onpointerup={onWindowPointerUp}
  onpointercancel={onWindowPointerUp}
/>

<div class="relative w-full">
  {#if needsScale}
    <button
      type="button"
      data-fit-toggle
      class="absolute right-1.5 top-1.5 z-30 rounded border border-slate-300/90 bg-white/90 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 shadow-xs backdrop-blur-xs transition hover:border-cyan-500 hover:text-cyan-700 dark:border-slate-600/90 dark:bg-slate-900/90 dark:text-slate-200 dark:hover:border-cyan-400 dark:hover:text-cyan-300"
      onclick={(e) => {
        e.stopPropagation();
        fitMode = fitMode === "fit" ? "actual" : "fit";
      }}
    >
      {fitMode === "fit" ? appBridge.tr("tree.preview_actual") : appBridge.tr("tree.preview_fit")}
    </button>
  {/if}

  <div
    bind:this={scrollEl}
    role="region"
    aria-label={appBridge.tr("tree.canvas_title")}
    class={`w-full overflow-auto rounded-lg border border-slate-200/80 bg-slate-50/70 select-none ${isPanning ? "cursor-grabbing" : "cursor-grab"} ${maxHeightClass} dark:border-slate-800 dark:bg-slate-950/60`}
    onpointerdown={onPreviewPointerDown}
  >
    <div class="relative mx-auto" style={`width:${scaledW}px;height:${scaledH}px;`}>
      <div
        class="relative origin-top-left"
        style={`width:${totalW}px;height:${totalH}px;transform:scale(${scale});`}
      >
        <svg
          class="pointer-events-none absolute inset-0"
          width={totalW}
          height={totalH}
          viewBox={`0 0 ${totalW} ${totalH}`}
        >
          {#if depth >= 3}
            <line
              x1={centerLineX + (layout.gap < 0 ? 0.5 : 0)}
              y1={padY + cardH + rowGap}
              x2={centerLineX + (layout.gap < 0 ? 0.5 : 0)}
              y2={totalH - padY}
              stroke="currentColor"
              stroke-width="1"
              stroke-dasharray="3 3"
              class="text-slate-300/70 dark:text-slate-700/70"
            />
          {/if}
          {#each connectors as c (c.id)}
            <path
              d={c.d}
              fill="none"
              stroke="currentColor"
              class={c.hover || c.highlight
                ? "text-cyan-500 dark:text-cyan-400"
                : hoveredNodeId !== null
                  ? "text-slate-200 dark:text-slate-800"
                  : "text-slate-300 dark:text-slate-700"}
              stroke-width={c.hover || c.highlight ? 2 : 1.15}
            />
          {/each}
        </svg>

        {#each nodes as nd (nd.id)}
          {@const isSelectedRoot = selectedSubtreeRoot === nd.id}
          {@const isClickable = nd.subScore !== null && Boolean(onSelectSubtree)}
          {@const isSameChara = Boolean(hoveredChara && nd.name === hoveredChara && nd.id !== hoveredNodeId)}
          {@const rm = nd.subScore !== null ? rankVisual(nd.subScore) : null}
          {@const roleLabel = getNodeRoleLabel(nd.id, (k, p) => appBridge.tr(k, p))}
          {@const compactRole = getCompactNodeRoleLabel(nd.id, (k, p) => appBridge.tr(k, p), useVerticalText)}
          {@const displayedRole = layout.useFullRoleLabel ? roleLabel : compactRole}
          {@const dispName = appBridge.trChara(nd.name)}
          {@const baseCardCls = isSameChara
            ? "z-20 border-amber-500 bg-amber-50/95 ring-2 ring-amber-400/90 dark:border-amber-400 dark:bg-amber-950/60"
            : nd.depth === 0
              ? "z-10 border-cyan-500/80 bg-cyan-50/95 dark:border-cyan-600 dark:bg-cyan-950/60"
              : nd.depth === 1
                ? "border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-900"
                : nd.isAltPair
                  ? "border-slate-200 bg-slate-100/90 dark:border-slate-700 dark:bg-slate-800/75"
                  : "border-slate-200 bg-white/95 dark:border-slate-800 dark:bg-slate-900/85"}
          {@const shapeCls = layout.useFullRoleLabel
            ? "rounded-md px-0.5 py-0.5"
            : layout.gap >= 0
              ? "rounded-[3px] px-0 py-0.5"
              : "rounded-[2px] px-0 py-0.5"}

          {#snippet nodeCardInner()}
            <span
              class={`w-full shrink-0 truncate text-center font-semibold leading-none tabular-nums text-slate-500 dark:text-slate-400 ${
                layout.useFullRoleLabel
                  ? compact
                    ? "text-[8px]"
                    : "text-[9px]"
                  : useVerticalText
                    ? compact
                      ? "text-[6.5px] tracking-tighter"
                      : "text-[7.5px] tracking-tighter"
                    : "text-[8px]"
              }`}
            >
              {displayedRole}
            </span>
            <div class="flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden p-0">
              {#if useVerticalText}
                <span
                  class={`max-h-full overflow-hidden whitespace-nowrap font-semibold tracking-tight text-slate-900 dark:text-slate-100 ${
                    compact
                      ? layout.useFullRoleLabel
                        ? "text-[10.5px] leading-[1.02]"
                        : "text-[9px] leading-[0.98]"
                      : layout.useFullRoleLabel
                        ? "text-[12px] leading-[1.05]"
                        : "text-[11px] leading-none"
                  }`}
                  style="writing-mode: vertical-rl; text-orientation: mixed;"
                >
                  {dispName}
                </span>
              {:else}
                <span
                  class={`line-clamp-5 w-full break-words text-center font-medium leading-tight text-slate-900 dark:text-slate-100 ${
                    compact ? "text-[8.5px]" : "text-[9.5px]"
                  }`}
                >
                  {dispName}
                </span>
              {/if}
            </div>

            {#if rm && nd.subScore !== null}
              <span
                class={`pointer-events-none absolute left-1/2 top-[calc(100%+1px)] z-15 -translate-x-1/2 whitespace-nowrap rounded border px-0.5 py-[0.5px] font-bold leading-none tabular-nums shadow-xs ${
                  compact ? "text-[8px]" : "text-[9px]"
                } ${rm.badgeCls}`}
              >
                {rm.symbol}{nd.subScore}
              </span>
            {/if}
          {/snippet}

          {#if isClickable}
            <button
              type="button"
              data-preview-node
              class={`absolute flex cursor-pointer flex-col items-center border text-center transition-colors ${shapeCls} ${baseCardCls} ${
                isSelectedRoot
                  ? "z-20 ring-2 ring-cyan-500 dark:ring-cyan-400"
                  : "hover:z-25 hover:border-cyan-500"
              }`}
              style={`left:${nd.x}px;top:${nd.y}px;width:${cardW}px;height:${cardH}px;`}
              title={`${roleLabel}: ${dispName}${rm && nd.subScore !== null ? ` (${rm.symbol}${nd.subScore})` : ""}`}
              onpointerenter={() => (hoveredNodeId = nd.id)}
              onpointerleave={() => {
                if (hoveredNodeId === nd.id) hoveredNodeId = null;
              }}
              onclick={() => {
                if (suppressNextClick) {
                  suppressNextClick = false;
                  return;
                }
                onSelectSubtree?.(selectedSubtreeRoot === nd.id ? null : nd.id);
              }}
            >
              {@render nodeCardInner()}
            </button>
          {:else}
            <div
              role="group"
              aria-label={`${roleLabel}: ${dispName}`}
              data-preview-node
              class={`absolute flex flex-col items-center border text-center transition-colors ${shapeCls} ${baseCardCls} ${
                isSelectedRoot
                  ? "z-20 ring-2 ring-cyan-500 dark:ring-cyan-400"
                  : "hover:z-25 hover:border-cyan-500"
              }`}
              style={`left:${nd.x}px;top:${nd.y}px;width:${cardW}px;height:${cardH}px;`}
              title={`${roleLabel}: ${dispName}${rm && nd.subScore !== null ? ` (${rm.symbol}${nd.subScore})` : ""}`}
              onpointerenter={() => (hoveredNodeId = nd.id)}
              onpointerleave={() => {
                if (hoveredNodeId === nd.id) hoveredNodeId = null;
              }}
            >
              {@render nodeCardInner()}
            </div>
          {/if}
        {/each}
      </div>
    </div>
  </div>
</div>
