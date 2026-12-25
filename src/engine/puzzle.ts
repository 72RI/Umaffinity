/** Inheritance tree board coordinates, arbitrary-depth topology helpers, duplicate validation, and score ranks. */

import type {
  AssignmentTuple,
  CellKey,
  NodeId,
  RankSummary,
  ScoreRank,
  SlotNodeId,
  TreeNodeId,
} from "./types";

export const MIN_TREE_DEPTH = 2;
export const MAX_UI_TREE_DEPTH = 6;

export const TARGET_CELLS: ReadonlySet<CellKey> = new Set<CellKey>([
  "0,0",
  "0,1",
  "0,2",
  "1,2",
  "2,1",
  "2,2",
  "3,2",
]);

/**
 * Board groups where duplicate fixed single characters are structurally invalid
 * (regardless of the parent/grandparent duplicate toggle).
 * Mirrors core/puzzle.py PuzzleStructure.CHECK_GROUPS.
 */
export const CHECK_GROUPS: readonly (readonly CellKey[])[] = [
  ["0,0", "0,1", "0,2"],
  ["0,0", "0,1", "1,2"],
  ["0,0", "2,1", "2,2"],
  ["0,0", "2,1", "3,2"],
  ["0,1", "2,1"],
  ["0,2", "1,2"],
  ["2,2", "3,2"],
];

export const NODE_MAPPING: Readonly<Record<Exclude<CellKey, "0,0">, SlotNodeId>> = {
  "0,1": 2,
  "0,2": 4,
  "1,2": 5,
  "2,1": 3,
  "2,2": 6,
  "3,2": 7,
};

export const CELL_BY_NODE: Readonly<Record<NodeId, CellKey>> = {
  1: "0,0",
  2: "0,1",
  3: "2,1",
  4: "0,2",
  5: "1,2",
  6: "2,2",
  7: "3,2",
};

export const SLOT_NODE_IDS: readonly SlotNodeId[] = [2, 3, 4, 5, 6, 7];

export const SLOT_NAME_I18N_KEYS: Readonly<Record<SlotNodeId, string>> = {
  2: "search.slot_name_p1",
  3: "search.slot_name_p2",
  4: "search.slot_name_g1",
  5: "search.slot_name_g2",
  6: "search.slot_name_g3",
  7: "search.slot_name_g4",
};

export interface BoardValidationResult {
  isValid: boolean;
  hasRoot: boolean;
  errorCells: Set<CellKey>;
}

export interface TreeValidationResult {
  isValid: boolean;
  hasRoot: boolean;
  errorNodes: Set<TreeNodeId>;
}

/**
 * Normalize a tree depth value to a safe integer >= MIN_TREE_DEPTH.
 * Optionally clamps to maxDepth (e.g. MAX_UI_TREE_DEPTH for UI selectors).
 */
export function normalizeTreeDepth(
  depth: number | undefined | null,
  maxDepth?: number,
): number {
  if (typeof depth !== "number" || !Number.isFinite(depth)) {
    return MIN_TREE_DEPTH;
  }
  const floored = Math.max(MIN_TREE_DEPTH, Math.floor(depth));
  return maxDepth !== undefined ? Math.min(maxDepth, floored) : floored;
}

/** Total nodes in a complete binary tree of the given depth: 2^(depth+1) - 1. */
export function getNodeCountForDepth(depth: number): number {
  return Math.pow(2, depth + 1) - 1;
}

/** Total depth-2 subtrees embedded in a complete binary tree of the given depth: 2^(depth-1) - 1. */
export function getSubtreeCountForDepth(depth: number): number {
  return Math.pow(2, depth - 1) - 1;
}

/** Infer tree depth from an assignment length (7 -> 2, 15 -> 3, 31 -> 4, ...). Returns -1 if invalid. */
export function getDepthFromNodeCount(nodeCount: number): number {
  if (nodeCount < 7) return -1;
  const plusOne = nodeCount + 1;
  if ((plusOne & (plusOne - 1)) !== 0) return -1;
  const exp = Math.round(Math.log2(plusOne));
  return exp - 1 >= MIN_TREE_DEPTH ? exp - 1 : -1;
}

/** 0-based generation depth of a 1-based heap node ID (1 -> 0, 2..3 -> 1, 4..7 -> 2, ...). */
export function getNodeDepth(nodeId: TreeNodeId): number {
  if (nodeId <= 1) return 0;
  return 31 - Math.clz32(nodeId >>> 0);
}

/** 0-based horizontal index of nodeId within its generation (0 .. 2^d - 1). */
export function getNodeIndexInLevel(nodeId: TreeNodeId): number {
  const d = getNodeDepth(nodeId);
  return nodeId - (1 << d);
}

/**
 * Map a source node ID (1-based) from a grafted result tree onto a destination node ID
 * when the result root (1) is dropped onto targetRoot.
 */
export function mapGraftNode(targetRoot: TreeNodeId, srcNode: TreeNodeId): TreeNodeId {
  const d = getNodeDepth(srcNode);
  const offset = srcNode - (1 << d);
  return targetRoot * Math.pow(2, d) + offset;
}

/**
 * Compute all destination node IDs within maxDepth that will be populated
 * if a result tree of depth srcDepth is dropped onto targetRoot.
 */
export function getGraftTargetNodes(
  targetRoot: TreeNodeId,
  srcDepth: number,
  maxDepth: number,
): TreeNodeId[] {
  const maxNodeId = getNodeCountForDepth(maxDepth);
  const srcCount = getNodeCountForDepth(srcDepth);
  const out: TreeNodeId[] = [];
  for (let src = 1; src <= srcCount; src++) {
    const dst = mapGraftNode(targetRoot, src);
    if (dst <= maxNodeId) {
      out.push(dst);
    }
  }
  return out;
}

/** Extract the 7-character depth-2 subtree tuple rooted at rootNodeId from a full assignment. */
export function extractSubtreeAssignment(
  assignment: readonly string[],
  rootNodeId: TreeNodeId,
): AssignmentTuple {
  const p1 = rootNodeId * 2;
  const p2 = p1 + 1;
  const g1 = p1 * 2;
  const g2 = g1 + 1;
  const g3 = p2 * 2;
  const g4 = g3 + 1;
  return [
    assignment[rootNodeId - 1],
    assignment[p1 - 1],
    assignment[p2 - 1],
    assignment[g1 - 1],
    assignment[g2 - 1],
    assignment[g3 - 1],
    assignment[g4 - 1],
  ];
}

/**
 * Validate fixed single-character assignments on an arbitrary-depth inheritance tree.
 * Enforces the hard Uma Musume bloodline rule on every embedded depth-2 subtree u in [1 .. 2^(D-1)-1]:
 *   - No character may reappear within its own depth-2 ancestry ({u, 2u, 4u}, {u, 2u, 4u+1}, {u, 2u+1, 4u+2}, {u, 2u+1, 4u+3})
 *   - Sibling parents must be distinct ({2u, 2u+1}, {4u, 4u+1}, {4u+2, 4u+3})
 */
export function validateTreeSelection(
  depth: number,
  fixedByNode: Partial<Record<TreeNodeId, string | null | undefined>>,
): TreeValidationResult {
  const safeDepth = normalizeTreeDepth(depth);
  const subtreeCount = getSubtreeCountForDepth(safeDepth);
  const errorNodes = new Set<TreeNodeId>();

  const checkPair = (a: number, b: number): void => {
    const va = fixedByNode[a];
    const vb = fixedByNode[b];
    if (va && vb && va === vb) {
      errorNodes.add(a);
      errorNodes.add(b);
    }
  };

  for (let u = 1; u <= subtreeCount; u++) {
    const p1 = u * 2;
    const p2 = p1 + 1;
    const g1 = p1 * 2;
    const g2 = g1 + 1;
    const g3 = p2 * 2;
    const g4 = g3 + 1;

    // Self vs parents & grandparents
    checkPair(u, p1);
    checkPair(u, p2);
    checkPair(u, g1);
    checkPair(u, g2);
    checkPair(u, g3);
    checkPair(u, g4);

    // Parents vs their own parents (grandparents of u)
    checkPair(p1, g1);
    checkPair(p1, g2);
    checkPair(p2, g3);
    checkPair(p2, g4);

    // Sibling pairs
    checkPair(p1, p2);
    checkPair(g1, g2);
    checkPair(g3, g4);
  }

  const hasRoot = Boolean(fixedByNode[1]);
  return {
    isValid: hasRoot && errorNodes.size === 0,
    hasRoot,
    errorNodes,
  };
}

/**
 * Validate fixed single-character assignments on the 7-node inheritance board.
 * Multi-candidate domain slots are excluded from duplicate-fixed errors, matching MainWindow.
 */
export function validateBoardSelection(
  fixedByCell: Partial<Record<CellKey, string | null | undefined>>,
): BoardValidationResult {
  const errorCells = new Set<CellKey>();

  for (const group of CHECK_GROUPS) {
    const counts = new Map<string, CellKey[]>();
    for (const cell of group) {
      const charName = fixedByCell[cell];
      if (!charName) continue;
      let list = counts.get(charName);
      if (!list) {
        list = [];
        counts.set(charName, list);
      }
      list.push(cell);
    }
    for (const cells of counts.values()) {
      if (cells.length > 1) {
        for (const cell of cells) {
          errorCells.add(cell);
        }
      }
    }
  }

  const hasRoot = Boolean(fixedByCell["0,0"]);
  return {
    isValid: hasRoot && errorCells.size === 0,
    hasRoot,
    errorCells,
  };
}

export function getScoreRank(score: number): ScoreRank {
  if (score <= 50) return "triangle";
  if (score <= 150) return "circle-dot";
  return "double-circle";
}

export function summarizeSubtreeRanks(subtreeScores: readonly number[]): RankSummary {
  let doubleCircle = 0;
  let circleDot = 0;
  let triangle = 0;
  const ranks: ScoreRank[] = new Array(subtreeScores.length);
  for (let i = 0; i < subtreeScores.length; i++) {
    const r = getScoreRank(subtreeScores[i]);
    ranks[i] = r;
    if (r === "double-circle") doubleCircle++;
    else if (r === "circle-dot") circleDot++;
    else triangle++;
  }
  return { doubleCircle, circleDot, triangle, ranks };
}
