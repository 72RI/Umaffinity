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
    onSelectSubtree?: (rootNodeId: number) => void;
  }

  let {
    assignment,
    subtreeScores,
    selectedSubtreeRoot = null,
    compact = false,
    maxHeightClass = "",
    onSelectSubtree,
  }: Props = $props();

  let scrollEl: HTMLDivElement | undefined = $state();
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

  // Portrait card geometry: cuts horizontal width nearly in half!
  const leafStep = $derived(compact ? 56 : 70);
  const cardW = $derived(compact ? 50 : 62);
  const cardH = $derived(compact ? 94 : 116);
  const rowGap = $derived(compact ? 16 : 22);
  const rowStep = $derived(cardH + rowGap);
  const padX = $derived(compact ? 8 : 14);
  const padY = $derived(compact ? 8 : 12);

  const totalW = $derived(Math.pow(2, depth) * leafStep + padX * 2);
  const totalH = $derived((depth + 1) * cardH + depth * rowGap + padY * 2);

  function tryCenterScroll(el: HTMLDivElement): boolean {
    if (el.clientWidth <= 0 || el.scrollWidth <= 0) return false;
    el.scrollLeft = Math.max(0, Math.round((el.scrollWidth - el.clientWidth) / 2));
    return true;
  }

  // Center horizontally around the root ("子") whenever assignment or width changes
  $effect(() => {
    const el = scrollEl;
    void totalW;
    void assignment;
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

  // Re-center once the preview transitions from hidden (e.g. lg:hidden sidebar) to visible
  $effect(() => {
    const el = scrollEl;
    if (!el || typeof ResizeObserver === "undefined") return;
    prevClientWidth = el.clientWidth;
    let rafId: number | null = null;
    const ro = new ResizeObserver((entries) => {
      const nextWidth = entries[entries.length - 1]?.contentRect.width ?? el.clientWidth;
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

  function onPreviewPointerDown(e: PointerEvent): void {
    if (e.pointerType !== "mouse" || e.button !== 0 || !scrollEl) return;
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
    return padX + (idx + 0.5) * span;
  }

  function nodeTopY(nodeId: number): number {
    return padY + getNodeDepth(nodeId) * rowStep;
  }

  const connectors = $derived.by(() => {
    const firstLeaf = 1 << depth;
    const lines: Array<{ id: number; d: string; highlight: boolean }> = [];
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
      const midY = py + rowGap / 2;
      for (const child of [u * 2, u * 2 + 1]) {
        const cx = nodeCenterX(child);
        const cy = nodeTopY(child);
        lines.push({
          id: child,
          d: `M ${px} ${py} V ${midY} H ${cx} V ${cy}`,
          highlight: isInSelectedSubtree(u) && isInSelectedSubtree(child),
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
    }> = [];
    for (let id = 1; id <= nodeCount; id++) {
      const subScore =
        id <= subtreeCount && id - 1 < subtreeScores.length
          ? subtreeScores[id - 1]
          : null;
      list.push({
        id,
        depth: getNodeDepth(id),
        x: nodeCenterX(id) - cardW / 2,
        y: nodeTopY(id),
        name: assignment[id - 1] ?? "",
        subScore,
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

<div
  bind:this={scrollEl}
  role="region"
  aria-label={appBridge.tr("tree.canvas_title")}
  class={`w-full overflow-auto rounded-lg border border-slate-200/80 bg-slate-50/70 select-none ${isPanning ? "cursor-grabbing" : "cursor-grab"} ${maxHeightClass} dark:border-slate-800 dark:bg-slate-950/60`}
  onpointerdown={onPreviewPointerDown}
>
  <div class="relative mx-auto" style={`width:${totalW}px;height:${totalH}px;`}>
    <svg
      class="pointer-events-none absolute inset-0"
      width={totalW}
      height={totalH}
      viewBox={`0 0 ${totalW} ${totalH}`}
    >
      {#each connectors as c (c.id)}
        <path
          d={c.d}
          fill="none"
          stroke="currentColor"
          class={c.highlight
            ? "text-cyan-500 dark:text-cyan-400"
            : "text-slate-300 dark:text-slate-700"}
          stroke-width={c.highlight ? 2 : 1.25}
        />
      {/each}
    </svg>

    {#each nodes as nd (nd.id)}
      {@const isSelectedRoot = selectedSubtreeRoot === nd.id}
      {@const isClickable = nd.subScore !== null && Boolean(onSelectSubtree)}
      {@const rm = nd.subScore !== null ? rankVisual(nd.subScore) : null}
      {@const roleLabel = getNodeRoleLabel(nd.id, (k, p) => appBridge.tr(k, p))}
      {@const dispName = appBridge.trChara(nd.name)}
      {@const baseCardCls =
        nd.depth === 0
          ? "border-cyan-400/80 bg-cyan-50/90 dark:border-cyan-700 dark:bg-cyan-950/60"
          : nd.depth === 1
            ? "border-slate-300 bg-white dark:border-slate-700 dark:bg-slate-900"
            : "border-slate-200 bg-white/90 dark:border-slate-800 dark:bg-slate-900/80"}
      {#if isClickable}
        <button
          type="button"
          class={`absolute flex flex-col items-center justify-between overflow-hidden rounded-md border px-1 py-1 text-center transition ${baseCardCls} ${
            isSelectedRoot
              ? "ring-2 ring-cyan-500 dark:ring-cyan-400"
              : "hover:border-cyan-500"
          }`}
          style={`left:${nd.x}px;top:${nd.y}px;width:${cardW}px;height:${cardH}px;`}
          title={`${roleLabel}: ${dispName} (${nd.subScore})`}
          onclick={() => {
            if (suppressNextClick) {
              suppressNextClick = false;
              return;
            }
            onSelectSubtree?.(nd.id);
          }}
        >
          <span class="w-full shrink-0 truncate text-center text-[8px] font-semibold leading-none text-slate-500 dark:text-slate-400">
            {roleLabel}
          </span>
          <div class="flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden py-0.5">
            {#if useVerticalText}
              <span
                class={`max-h-full overflow-hidden font-semibold leading-none tracking-tight ${compact ? "text-[9px]" : "text-[10px]"}`}
                style="writing-mode: vertical-rl; text-orientation: mixed;"
              >
                {dispName}
              </span>
            {:else}
              <span
                class={`line-clamp-4 w-full break-words text-center font-semibold leading-tight ${compact ? "text-[8.5px]" : "text-[9.5px]"}`}
              >
                {dispName}
              </span>
            {/if}
          </div>
          {#if rm && nd.subScore !== null}
            <span class={`w-full shrink-0 truncate text-center text-[8.5px] font-bold leading-none ${rm.cls}`}>
              {rm.symbol}{nd.subScore}
            </span>
          {/if}
        </button>
      {:else}
        <div
          class={`absolute flex flex-col items-center justify-between overflow-hidden rounded-md border px-1 py-1 text-center ${baseCardCls}`}
          style={`left:${nd.x}px;top:${nd.y}px;width:${cardW}px;height:${cardH}px;`}
          title={`${roleLabel}: ${dispName}`}
        >
          <span class="w-full shrink-0 truncate text-center text-[8px] font-semibold leading-none text-slate-500 dark:text-slate-400">
            {roleLabel}
          </span>
          <div class="flex min-h-0 w-full flex-1 items-center justify-center overflow-hidden py-0.5">
            {#if useVerticalText}
              <span
                class={`max-h-full overflow-hidden font-medium leading-none tracking-tight ${compact ? "text-[9px]" : "text-[10px]"}`}
                style="writing-mode: vertical-rl; text-orientation: mixed;"
              >
                {dispName}
              </span>
            {:else}
              <span
                class={`line-clamp-5 w-full break-words text-center font-medium leading-tight ${compact ? "text-[8.5px]" : "text-[9.5px]"}`}
              >
                {dispName}
              </span>
            {/if}
          </div>
          {#if rm && nd.subScore !== null}
            <span class={`w-full shrink-0 truncate text-center text-[8.5px] font-bold leading-none ${rm.cls}`}>
              {rm.symbol}{nd.subScore}
            </span>
          {/if}
        </div>
      {/if}
    {/each}
  </div>
</div>
