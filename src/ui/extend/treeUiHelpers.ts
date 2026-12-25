/** Shared UI helpers for arbitrary-depth inheritance tree display, labels, ranks, and copy formatting. */

import {
  extractSubtreeAssignment,
  getDepthFromNodeCount,
  getNodeDepth,
  getNodeIndexInLevel,
  getScoreRank,
  getSubtreeCountForDepth,
  summarizeSubtreeRanks,
  type ScoreRank,
  type TreeNodeId,
} from "../../engine";
import type { LocaleCode } from "../../i18n";

export type TranslateFn = (key: string, params?: Record<string, string | number>) => string;
export type TranslateCharaFn = (chara: string) => string;

/** CJK locales (ja / zh-TW / zh-CN) render character names vertically inside portrait node cards. */
export function isVerticalWritingLocale(locale: LocaleCode): boolean {
  return locale === "ja" || locale === "zh-TW" || locale === "zh-CN";
}

export interface RankVisualMeta {
  symbol: string;
  cls: string;
  badgeCls: string;
}

export function rankVisualFromRank(rank: ScoreRank): RankVisualMeta {
  if (rank === "triangle") {
    return {
      symbol: "▲",
      cls: "text-rose-500 dark:text-rose-400",
      badgeCls:
        "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-300",
    };
  }
  if (rank === "circle-dot") {
    return {
      symbol: "◉",
      cls: "text-amber-500 dark:text-amber-400",
      badgeCls:
        "border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
    };
  }
  return {
    symbol: "◎",
    cls: "text-emerald-600 dark:text-emerald-400",
    badgeCls:
      "border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300",
  };
}

export function rankVisual(score: number): RankVisualMeta {
  return rankVisualFromRank(getScoreRank(score));
}

/**
 * Human-readable role label for any 1-indexed binary heap node ID (1..127+).
 */
export function getNodeRoleLabel(nodeId: TreeNodeId, tr: TranslateFn): string {
  if (nodeId <= 1) return tr("tree.node_child");
  const d = getNodeDepth(nodeId);
  const num = getNodeIndexInLevel(nodeId) + 1;
  if (d === 1) return tr("tree.node_parent", { num });
  if (d === 2) return tr("tree.node_grand", { num });
  if (d === 3) return tr("tree.node_great_grand", { num });
  if (d === 4) return tr("tree.node_gen4", { num });
  return tr("tree.node_gen_n", { gen: d, num });
}

export interface RankSummaryToken {
  symbol: string;
  cls: string;
  count?: number;
}

/**
 * Compact rank symbol tokens for collapsed sidebar result rows:
 * - Depth 2 (1 subtree): [◎]
 * - Depth 3 (3 subtrees): [◎, ◎, ◉] (ordered by subtree root 1, 2, 3)
 * - Depth 4+ (7..31 subtrees): grouped counts [◎×6, ◉×1] (only non-zero ranks shown)
 */
export function buildRankSummaryTokens(subtreeScores: readonly number[]): RankSummaryToken[] {
  if (subtreeScores.length === 0) return [];
  const summary = summarizeSubtreeRanks(subtreeScores);
  if (subtreeScores.length <= 3) {
    return summary.ranks.map((r) => {
      const meta = rankVisualFromRank(r);
      return { symbol: meta.symbol, cls: meta.cls };
    });
  }
  const tokens: RankSummaryToken[] = [];
  if (summary.doubleCircle > 0) {
    const m = rankVisualFromRank("double-circle");
    tokens.push({ symbol: m.symbol, cls: m.cls, count: summary.doubleCircle });
  }
  if (summary.circleDot > 0) {
    const m = rankVisualFromRank("circle-dot");
    tokens.push({ symbol: m.symbol, cls: m.cls, count: summary.circleDot });
  }
  if (summary.triangle > 0) {
    const m = rankVisualFromRank("triangle");
    tokens.push({ symbol: m.symbol, cls: m.cls, count: summary.triangle });
  }
  return tokens;
}

/**
 * Format a depth-2 or arbitrary-depth result assignment into clean clipboard text.
 */
export function formatResultCopyText(
  score: number,
  assignment: readonly string[],
  subtreeScores: readonly number[],
  tr: TranslateFn,
  trChara: TranslateCharaFn,
): string {
  const depth = getDepthFromNodeCount(assignment.length);
  if (depth <= 2) {
    const [v1, v2, v3, v4, v5, v6, v7] = assignment.map(trChara);
    return tr("search.copy_tree_format", { score, v1, v2, v3, v4, v5, v6, v7 });
  }

  const subtreeCount = getSubtreeCountForDepth(depth);
  const lines: string[] = [
    tr("tree.copy_deep_header", {
      score,
      depth,
      subtrees: subtreeCount,
    }),
  ];
  for (let u = 1; u <= subtreeCount; u++) {
    const tuple = extractSubtreeAssignment(assignment, u).map(trChara);
    const subScore = subtreeScores[u - 1] ?? 0;
    const role = getNodeRoleLabel(u, tr);
    const sym = rankVisual(subScore).symbol;
    lines.push(
      `[${role}] ${sym}${subScore} | ${tr("search.copy_tree_format", {
        score: subScore,
        v1: tuple[0],
        v2: tuple[1],
        v3: tuple[2],
        v4: tuple[3],
        v5: tuple[4],
        v6: tuple[5],
        v7: tuple[6],
      })}`,
    );
  }
  return lines.join("\n");
}
