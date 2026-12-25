/** Core domain types for the Umaffinity compatibility engine. */

/** Legacy depth-2 node IDs (preserved for backward compatibility). */
export type NodeId = 1 | 2 | 3 | 4 | 5 | 6 | 7;
export type SlotNodeId = 2 | 3 | 4 | 5 | 6 | 7;

/** Arbitrary-depth 1-indexed binary heap node ID (1 = root child, 2u / 2u+1 = parents of u). */
export type TreeNodeId = number;
export type TreeSlotNodeId = number;

export type CellKey = "0,0" | "0,1" | "0,2" | "1,2" | "2,1" | "2,2" | "3,2";

export type AssignmentTuple = [
  child: string,
  parent1: string,
  parent2: string,
  grand1: string,
  grand2: string,
  grand3: string,
  grand4: string,
];

/** Complete binary tree assignment of length 2^(depth+1) - 1 (index u-1 = character at node u). */
export type TreeAssignment = string[];

export interface SearchResult {
  score: number;
  assignment: TreeAssignment;
}

export interface RacePairDetail {
  pair: [string, string];
  label: "p1-p2" | "p1-g1" | "p1-g2" | "p2-g3" | "p2-g4";
  bonus: number;
  commonRaces: string[];
}

export interface ScoreBreakdown {
  total: number;
  baseCompat: number;
  raceBonusTotal: number;
  childParent1: number;
  childParent2: number;
  parent1Parent2: number;
  leftGrand1: number;
  leftGrand2: number;
  rightGrand3: number;
  rightGrand4: number;
  racePairs: RacePairDetail[];
}

export interface SubtreeBreakdownEntry {
  rootNodeId: TreeNodeId;
  rootDepth: number;
  assignment: AssignmentTuple;
  breakdown: ScoreBreakdown;
}

export interface DeepScoreBreakdown {
  depth: number;
  total: number;
  baseCompatTotal: number;
  raceBonusTotal: number;
  subtrees: SubtreeBreakdownEntry[];
}

export interface ParsedSourceData {
  characterData: Map<string, Set<string>>;
  elementScores: Map<string, number>;
  characters: string[];
}

export interface SourceDiff {
  addedCharacters: string[];
  updatedCharacters: string[];
}

/** Search priority objective for depth >= 3 inheritance tree optimization. */
export type SearchObjective = "total" | "child-first" | "min-151";

export interface SolveTreeOptions {
  /** Tree depth >= 2 (default: 2). Depth D has 2^(D+1)-1 nodes and 2^(D-1)-1 depth-2 subtrees. */
  depth?: number;
  fixedNodes: Partial<Record<TreeNodeId, string>>;
  allowDuplicates: boolean;
  maxResults?: number;
  timeLimitSec?: number;
  maxPerParent?: number | null;
  domainNodes?: Partial<Record<TreeSlotNodeId, readonly string[]>>;
  useRaceBonus?: boolean;
  /** Optimization objective for depth >= 3 trees (default: "total"). */
  objective?: SearchObjective;
  /** Internal/test flag to force the general arbitrary-depth Tree DP solver even for depth === 2. */
  forceDeepSolver?: boolean;
}

export interface SearchPuzzlePathOptions {
  /** Tree depth >= 2 (default: 2). */
  depth?: number;
  rootCharacter: string;
  partialNodes?: Partial<Record<TreeSlotNodeId, string>>;
  allowDuplicates: boolean;
  maxResults?: number;
  timeLimitSec?: number;
  maxPerParent?: number | null;
  domainNodes?: Partial<Record<TreeSlotNodeId, readonly string[]>>;
  useRaceBonus?: boolean;
  /** Optimization objective for depth >= 3 trees (default: "total"). */
  objective?: SearchObjective;
  forceDeepSolver?: boolean;
}

export type ScoreRank = "triangle" | "circle-dot" | "double-circle";

export interface RankSummary {
  doubleCircle: number;
  circleDot: number;
  triangle: number;
  ranks: ScoreRank[];
}

export type G1RaceMap = Record<string, readonly string[]>;
export type RaceSchedule = Record<string, Record<string, readonly string[]>>;
