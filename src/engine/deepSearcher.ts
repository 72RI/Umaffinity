/**
 * Arbitrary-depth Exact Best-First Inheritance Tree Search Engine
 * (Exact Bottom-Up Subtree-Unique DP + Recursive Lazy K-Best Subtree Streams).
 *
 * For any depth D >= 2 (complete binary tree with 2^(D+1) - 1 nodes and 2^(D-1) - 1
 * embedded depth-2 subtrees):
 *   1. Enforces hard Uma Musume depth-2 bloodline constraints on every subtree u in [1 .. 2^(D-1)-1].
 *   2. When allowDuplicates === false, enforces subtree-local 7-node uniqueness on EVERY embedded
 *      depth-2 subtree bottom-up (zero cumulative heuristic gap across arbitrary depths!), while
 *      still permitting 3+ generation loop reuse (e.g. child === great-grandparent).
 *   3. Exploits 2-pass exact upper-bound pruning, flat top-5 leaf tables, and best-(yL,yR)
 *      zero-collision fast paths so depths 2..6 solve exactly in milliseconds.
 *   4. Memoizes DP tables and lazy K-best derivation streams by structural subtree signature so
 *      unconstrained subtrees at the same height share tables and streams (O(D) distinct levels).
 */

import { compareCodePoint } from "./bitset";
import { MinHeap, TripletMinHeap } from "./heap";
import {
  getNodeCountForDepth,
  getNodeDepth,
  getSubtreeCountForDepth,
  normalizeTreeDepth,
} from "./puzzle";
import type { SearchObjective, SearchResult, SolveTreeOptions } from "./types";

export interface DeepSolverContext {
  readonly characters: readonly string[];
  readonly charToIndex: ReadonlyMap<string, number>;
  readonly charRanks: Int32Array;
  readonly excludedChars: ReadonlySet<string>;
  readonly score2dTable: Uint16Array;
  readonly raceBonusTable: Uint16Array | null;
  get3dTableSlice(pId: number): Uint16Array;
  getFull3dTable(): Uint16Array;
}

interface SubtreeDeriv {
  readonly score: number;
  readonly yL: number;
  readonly yR: number;
  readonly leftChild: SubtreeDeriv | null;
  readonly rightChild: SubtreeDeriv | null;
  /** Contribution of (yL, yR) to parent's depth-2 subtree score (c3 + rb). */
  readonly topScore?: number;
  /** Optional lazy stream of lower-scoring deeper variants sharing the EXACT same (yL, yR). */
  readonly variantEdgeBase?: number;
  readonly variantCombine?: SubtreeCombineStream;
  readonly variantIdx?: number;
}

interface SubtreeStream {
  get(idx: number): SubtreeDeriv | undefined;
}

interface SubtreeCombineStream {
  get(idx: number): CombinedChildPair | undefined;
}

type ScoreArray = Int32Array | Float64Array;

interface RankedSearchResult {
  readonly sortKey: number;
  readonly score: number;
  readonly assignment: string[];
}

interface CombinedChildPair {
  readonly score: number;
  readonly dL: SubtreeDeriv;
  readonly dR: SubtreeDeriv;
}

interface SingleItem {
  readonly id: number;
  readonly score: number;
}

interface InternalLeftItem {
  readonly id: number;
  readonly score: number;
  readonly ub: number;
  readonly maxBonus?: number;
}

interface Mode3ParetoEntry {
  readonly score: number;
  readonly topScore: number;
  readonly yL: number;
  readonly yR: number;
  readonly edgeBase: number;
}

interface Mode3DpFastHit {
  readonly score: number;
  readonly l1: number;
  readonly l2: number;
  readonly r1: number;
  readonly r2: number;
}

/** Flat per-table DP result storing exact scores + winning (yL, yR) + optional top-5 leaf table (height=1). */
interface DpLevelData {
  readonly scores: ScoreArray;
  readonly bestYL: Int16Array;
  readonly bestYR: Int16Array;
  /** Only populated at height === 1 when lDom === rDom: 5 entries per (p, x) sorted descending. */
  readonly top5Ids: Int16Array | null;
  readonly top5Scores: Int16Array | null;
  readonly top5Len: Uint8Array | null;
}

const LEAF_TOP_K = 5;
const THRESHOLD_151 = 151;

class LeafSameDomainStream implements SubtreeStream {
  private readonly items: readonly SingleItem[];
  private readonly n: number;
  private readonly ranks: Int32Array;
  private readonly cache: SubtreeDeriv[] = [];
  private readonly heap = new TripletMinHeap();

  constructor(items: readonly SingleItem[], ranks: Int32Array) {
    this.items = items;
    this.n = items.length;
    this.ranks = ranks;
    if (this.n >= 2) {
      this.heap.push(-(items[0].score + items[1].score), 0, 1);
    }
  }

  get(idx: number): SubtreeDeriv | undefined {
    const cache = this.cache;
    if (idx < cache.length) return cache[idx];
    const heap = this.heap;
    const items = this.items;
    const n = this.n;
    const ranks = this.ranks;

    while (cache.length <= idx) {
      if (!heap.pop()) return undefined;
      const score = -heap.outKey;
      const i = heap.outA;
      const j = heap.outB;
      const a = items[i].id;
      const b = items[j].id;
      const yL = ranks[a] <= ranks[b] ? a : b;
      const yR = ranks[a] <= ranks[b] ? b : a;
      cache.push({ score, topScore: score, yL, yR, leftChild: null, rightChild: null });

      const nj = j + 1;
      if (nj < n) {
        heap.push(-(items[i].score + items[nj].score), i, nj);
      }
      if (j === i + 1) {
        const ni = i + 1;
        const ni2 = ni + 1;
        if (ni2 < n) {
          heap.push(-(items[ni].score + items[ni2].score), ni, ni2);
        }
      }
    }
    return cache[idx];
  }
}

class LeafDiffDomainStream implements SubtreeStream {
  private readonly s1: readonly SingleItem[];
  private readonly s2: readonly SingleItem[];
  private readonly n1: number;
  private readonly n2: number;
  private readonly ranks: Int32Array;
  private readonly dedupUnordered: boolean;
  private readonly cache: SubtreeDeriv[] = [];
  private readonly heap = new TripletMinHeap();
  private readonly seen = new Set<number>();

  constructor(
    s1: readonly SingleItem[],
    s2: readonly SingleItem[],
    ranks: Int32Array,
    dedupUnordered: boolean,
  ) {
    this.s1 = s1;
    this.s2 = s2;
    this.n1 = s1.length;
    this.n2 = s2.length;
    this.ranks = ranks;
    this.dedupUnordered = dedupUnordered;
    if (this.n1 > 0 && this.n2 > 0) {
      this.heap.push(-(s1[0].score + s2[0].score), 0, 0);
    }
  }

  get(idx: number): SubtreeDeriv | undefined {
    const cache = this.cache;
    if (idx < cache.length) return cache[idx];
    const heap = this.heap;
    const s1 = this.s1;
    const s2 = this.s2;
    const n1 = this.n1;
    const n2 = this.n2;
    const ranks = this.ranks;
    const seen = this.seen;

    while (cache.length <= idx) {
      if (!heap.pop()) return undefined;
      const score = -heap.outKey;
      const i = heap.outA;
      const j = heap.outB;

      const nj = j + 1;
      if (nj < n2) {
        heap.push(-(s1[i].score + s2[nj].score), i, nj);
      }
      if (j === 0) {
        const ni = i + 1;
        if (ni < n1) {
          heap.push(-(s1[ni].score + s2[0].score), ni, 0);
        }
      }

      const yL = s1[i].id;
      const yR = s2[j].id;
      if (yL === yR) continue;
      if (this.dedupUnordered) {
        const lo = ranks[yL] <= ranks[yR] ? yL : yR;
        const hi = ranks[yL] <= ranks[yR] ? yR : yL;
        const pairKey = (lo << 16) | hi;
        if (seen.has(pairKey)) continue;
        seen.add(pairKey);
      }
      cache.push({ score, topScore: score, yL, yR, leftChild: null, rightChild: null });
    }
    return cache[idx];
  }
}

class PairCombineStream implements SubtreeCombineStream {
  private readonly streamL: SubtreeStream;
  private readonly streamR: SubtreeStream;
  private readonly yL: number;
  private readonly yR: number;
  private readonly allowDuplicates: boolean;
  private readonly baseScore: number;
  private readonly bonusFn: ((s: number) => number) | null;
  private readonly r0Score: number;
  private readonly cache: CombinedChildPair[] = [];
  private readonly heap = new TripletMinHeap();
  private exhausted = false;

  constructor(
    streamL: SubtreeStream,
    streamR: SubtreeStream,
    yL: number,
    yR: number,
    allowDuplicates: boolean,
    baseScore = 0,
    bonusFn: ((s: number) => number) | null = null,
  ) {
    this.streamL = streamL;
    this.streamR = streamR;
    this.yL = yL;
    this.yR = yR;
    this.allowDuplicates = allowDuplicates;
    this.baseScore = baseScore;
    this.bonusFn = bonusFn;
    const l0 = streamL.get(0);
    const r0 = streamR.get(0);
    if (l0 && r0) {
      this.r0Score = r0.score;
      this.heap.push(-(l0.score + r0.score), 0, 0);
    } else {
      this.r0Score = 0;
      this.exhausted = true;
    }
  }

  get(idx: number): CombinedChildPair | undefined {
    const cache = this.cache;
    if (idx < cache.length) return cache[idx];
    if (this.exhausted) return undefined;

    const heap = this.heap;
    const streamL = this.streamL;
    const streamR = this.streamR;
    const yL = this.yL;
    const yR = this.yR;
    const allowDup = this.allowDuplicates;
    const r0Score = this.r0Score;
    const bonusFn = this.bonusFn;
    const baseScore = this.baseScore;

    while (cache.length <= idx) {
      if (!heap.pop()) {
        this.exhausted = true;
        return undefined;
      }
      const total = -heap.outKey;
      const a = heap.outA;
      const b = heap.outB;

      const dL = streamL.get(a)!;
      const dR = streamR.get(b)!;

      if (b === 0) {
        const lNext = streamL.get(a + 1);
        if (lNext !== undefined) {
          heap.push(-(lNext.score + r0Score), a + 1, 0);
        }
      }

      if (!allowDup && (dL.yL === yR || dL.yR === yR)) {
        continue;
      }

      const rNext = streamR.get(b + 1);
      if (rNext !== undefined) {
        heap.push(-(dL.score + rNext.score), a, b + 1);
      }

      if (
        !allowDup &&
        (dR.yL === yL ||
          dR.yR === yL ||
          dR.yL === dL.yL ||
          dR.yL === dL.yR ||
          dR.yR === dL.yL ||
          dR.yR === dL.yR)
      ) {
        continue;
      }

      const finalScore = bonusFn !== null ? total + bonusFn(baseScore + total) : total;
      cache.push({ score: finalScore, dL, dR });
    }
    return cache[idx];
  }
}

interface ConcreteDerivEntry {
  readonly score: number;
  readonly a: number;
  readonly j: number;
  readonly topScore: number;
  readonly edgeBase: number;
  readonly combine: SubtreeCombineStream;
  readonly combined: CombinedChildPair;
}

/**
 * Exact 3-stage lazy descending derivation stream for an internal node u (height >= 2)
 * given (p, x). Emits ONLY the single best (pairIdx = 0) derivation per distinct (yL, yR) pair
 * so parent-level 7-node uniqueness checks NEVER waste work enumerating millions of deeper
 * variants under an already-colliding (yL, yR) pair.
 * Deeper variants sharing the same (yL, yR) are attached lazily via variantCombine for
 * root-level maxPerParent > 1 enumeration after (yL, yR) is proven valid.
 */
class InternalSubtreeStream implements SubtreeStream {
  private readonly lItems: readonly InternalLeftItem[];
  private readonly rItems: readonly SingleItem[];
  private readonly nL: number;
  private readonly nR: number;
  private readonly wTable: Uint16Array;
  private readonly n: number;
  private readonly ranks: Int32Array;
  private readonly symmetric: boolean;
  private readonly xRow: number;
  private readonly dpL: ScoreArray;
  private readonly dpR: ScoreArray;
  private readonly getCombine: (yL: number, yR: number) => SubtreeCombineStream;
  private readonly c3Arr: Uint16Array | null;
  private readonly c3Off: number;
  private readonly rbTable: Uint16Array | null;
  private readonly maxTopBonus: number;
  private readonly getPairMaxBonus: ((yL: number, yR: number) => number) | null;
  private readonly cache: SubtreeDeriv[] = [];
  /** Allocation-free heap for unexpanded rows (b === -1) and uninitialized pairs (b >= 0) */
  private readonly ubHeap = new TripletMinHeap();
  /** Heap for concrete derivations emitted from SubtreeCombineStream */
  private readonly derivHeap = new MinHeap<ConcreteDerivEntry>((a, b) =>
    a.score !== b.score ? b.score - a.score : a.a - b.a,
  );

  constructor(
    lItems: readonly InternalLeftItem[],
    rItems: readonly SingleItem[],
    x: number,
    n: number,
    wTable: Uint16Array,
    dpL: ScoreArray,
    dpR: ScoreArray,
    ranks: Int32Array,
    symmetric: boolean,
    getCombine: (yL: number, yR: number) => SubtreeCombineStream,
    c3Arr: Uint16Array | null = null,
    c3Off = 0,
    rbTable: Uint16Array | null = null,
    maxTopBonus = 0,
    getPairMaxBonus: ((yL: number, yR: number) => number) | null = null,
  ) {
    this.lItems = lItems;
    this.rItems = rItems;
    this.nL = lItems.length;
    this.nR = rItems.length;
    this.wTable = wTable;
    this.n = n;
    this.ranks = ranks;
    this.symmetric = symmetric;
    this.xRow = x * n;
    this.dpL = dpL;
    this.dpR = dpR;
    this.getCombine = getCombine;
    this.c3Arr = c3Arr;
    this.c3Off = c3Off;
    this.rbTable = rbTable;
    this.maxTopBonus = maxTopBonus;
    this.getPairMaxBonus = getPairMaxBonus;
    if (this.nL > 0 && this.nR > 0) {
      this.ubHeap.push(-(lItems[0].ub + rItems[0].score + maxTopBonus), 0, -1);
    }
  }

  get(idx: number): SubtreeDeriv | undefined {
    const cache = this.cache;
    if (idx < cache.length) return cache[idx];
    const ubHeap = this.ubHeap;
    const derivHeap = this.derivHeap;
    const lItems = this.lItems;
    const rItems = this.rItems;
    const nL = this.nL;
    const nR = this.nR;
    const n = this.n;
    const wTable = this.wTable;
    const ranks = this.ranks;
    const symmetric = this.symmetric;
    const dpL = this.dpL;
    const dpR = this.dpR;
    const xRow = this.xRow;
    const maxTopBonus = this.maxTopBonus;
    const getPairMaxBonus = this.getPairMaxBonus;
    const c3Arr = this.c3Arr;
    const c3Off = this.c3Off;
    const rbTable = this.rbTable;

    while (cache.length <= idx) {
      const topDeriv = derivHeap.peek();
      const hasUb = ubHeap.size > 0;

      if (!topDeriv && !hasUb) return undefined;

      // Expand UB heap whenever its top score strictly exceeds top concrete derivation (or no concrete yet)
      if (hasUb && (!topDeriv || -this.peekUbKey() > topDeriv.score)) {
        ubHeap.pop();
        const ubScore = -ubHeap.outKey;
        const a = ubHeap.outA;
        const b = ubHeap.outB;

        if (b === -1) {
          const nextA = a + 1;
          if (nextA < nL) {
            ubHeap.push(-(lItems[nextA].ub + rItems[0].score + maxTopBonus), nextA, -1);
          }
          const la = lItems[a];
          const yL = la.id;
          const lScore = la.score;
          const wRow = yL * n;
          const rankL = ranks[yL];

          for (let j = 0; j < nR; j++) {
            const rj = rItems[j];
            const yR = rj.id;
            if (yL === yR) continue;
            if (symmetric && rankL >= ranks[yR]) continue;
            const bonusUb = getPairMaxBonus !== null ? getPairMaxBonus(yL, yR) : 0;
            ubHeap.push(-(lScore + rj.score + wTable[wRow + yR] + bonusUb), a, j);
          }
        } else {
          const yL = lItems[a].id;
          const yR = rItems[b].id;
          const bonusUb = getPairMaxBonus !== null ? getPairMaxBonus(yL, yR) : 0;
          const edgeBase = ubScore - bonusUb - dpL[xRow + yL] - dpR[xRow + yR];
          const topScore =
            c3Arr !== null
              ? c3Arr[c3Off + yL] +
                c3Arr[c3Off + yR] +
                (rbTable !== null ? rbTable[xRow + yL] + rbTable[xRow + yR] : 0)
              : 0;
          const combine = this.getCombine(yL, yR);
          const c0 = combine.get(0);
          if (c0 !== undefined) {
            derivHeap.push({
              score: edgeBase + c0.score,
              a,
              j: b,
              topScore,
              edgeBase,
              combine,
              combined: c0,
            });
          }
        }
        continue;
      }

      // Emit exact highest-scoring derivation for this distinct (yL, yR) pair
      const top = derivHeap.pop()!;
      cache.push({
        score: top.score,
        topScore: top.topScore,
        yL: lItems[top.a].id,
        yR: rItems[top.j].id,
        leftChild: top.combined.dL,
        rightChild: top.combined.dR,
        variantEdgeBase: top.edgeBase,
        variantCombine: top.combine,
        variantIdx: 0,
      });
    }
    return cache[idx];
  }

  private peekUbKey(): number {
    return this.ubHeap.peekKey();
  }
}

interface BucketPairEntry {
  readonly y1: number;
  readonly y2: number;
  readonly edgeBase: number;
  readonly ub: number;
}

/**
 * Lazy exact descending stream over (y1, y2) pairs that share one exact topScore.
 * Used exclusively by Mode 3 (min-151) when maxPerParent !== 1 requires idx >= 1 enumeration.
 */
class Mode3BucketSubtreeStream implements SubtreeStream {
  private readonly entries: readonly BucketPairEntry[];
  private readonly topScore: number;
  private readonly getCombine: (y1: number, y2: number) => SubtreeCombineStream;
  private readonly cache: SubtreeDeriv[] = [];
  private readonly derivHeap = new MinHeap<{
    score: number;
    idx: number;
    edgeBase: number;
    combine: SubtreeCombineStream;
    combined: CombinedChildPair;
  }>((a, b) => (a.score !== b.score ? b.score - a.score : a.idx - b.idx));
  private nextEntry = 0;

  constructor(
    entries: readonly BucketPairEntry[],
    topScore: number,
    getCombine: (y1: number, y2: number) => SubtreeCombineStream,
  ) {
    this.entries = entries;
    this.topScore = topScore;
    this.getCombine = getCombine;
  }

  get(idx: number): SubtreeDeriv | undefined {
    const cache = this.cache;
    if (idx < cache.length) return cache[idx];
    const entries = this.entries;
    const heap = this.derivHeap;

    while (cache.length <= idx) {
      while (
        this.nextEntry < entries.length &&
        (heap.size === 0 || entries[this.nextEntry].ub > heap.peek()!.score)
      ) {
        const ei = this.nextEntry++;
        const e = entries[ei];
        const combine = this.getCombine(e.y1, e.y2);
        const c0 = combine.get(0);
        if (c0 !== undefined) {
          heap.push({
            score: e.edgeBase + c0.score,
            idx: ei,
            edgeBase: e.edgeBase,
            combine,
            combined: c0,
          });
        }
      }
      if (heap.size === 0) return undefined;
      const top = heap.pop()!;
      const e = entries[top.idx];
      cache.push({
        score: top.score,
        topScore: this.topScore,
        yL: e.y1,
        yR: e.y2,
        leftChild: top.combined.dL,
        rightChild: top.combined.dR,
        variantEdgeBase: top.edgeBase,
        variantCombine: top.combine,
        variantIdx: 0,
      });
    }
    return cache[idx];
  }
}

interface Mode3TopBucket {
  readonly topScore: number;
  readonly stream: Mode3BucketSubtreeStream;
  readonly bestScore: number;
}

/**
 * Exact SubtreeCombineStream for Mode 3 (min-151) at height >= 3.
 * - idx === 0: Uses scalar DP fast path or scalar Pareto frontier cross-product and
 *   materializes ONLY the single winning (dL, dR) pair (zero stream cascade!).
 * - idx >= 1 (maxPerParent !== 1): Exact bucketed topScore stream enumeration.
 */
class Mode3PairCombineStream implements SubtreeCombineStream {
  private readonly yL: number;
  private readonly yR: number;
  private readonly allowDuplicates: boolean;
  private readonly baseScore: number;
  private readonly bonusFn: (s: number) => number;
  private readonly tryDpFastPath: () => Mode3DpFastHit | null;
  private readonly getFrontierL: () => readonly Mode3ParetoEntry[];
  private readonly getFrontierR: () => readonly Mode3ParetoEntry[];
  private readonly materializeL: (y1: number, y2: number) => SubtreeDeriv;
  private readonly materializeR: (y1: number, y2: number) => SubtreeDeriv;
  private readonly getBucketsL: () => readonly Mode3TopBucket[];
  private readonly getBucketsR: () => readonly Mode3TopBucket[];

  private cache: CombinedChildPair[] = [];
  private init0Done = false;
  private exhausted = false;
  private top0Key: string | null = null;
  private bucketHeapInited = false;
  private bucketHeap: MinHeap<{
    score: number;
    bi: number;
    bj: number;
    a: number;
    b: number;
    dL: SubtreeDeriv;
    dR: SubtreeDeriv;
    bonus: number;
  }> | null = null;

  constructor(
    yL: number,
    yR: number,
    allowDuplicates: boolean,
    baseScore: number,
    bonusFn: (s: number) => number,
    tryDpFastPath: () => Mode3DpFastHit | null,
    getFrontierL: () => readonly Mode3ParetoEntry[],
    getFrontierR: () => readonly Mode3ParetoEntry[],
    materializeL: (y1: number, y2: number) => SubtreeDeriv,
    materializeR: (y1: number, y2: number) => SubtreeDeriv,
    getBucketsL: () => readonly Mode3TopBucket[],
    getBucketsR: () => readonly Mode3TopBucket[],
  ) {
    this.yL = yL;
    this.yR = yR;
    this.allowDuplicates = allowDuplicates;
    this.baseScore = baseScore;
    this.bonusFn = bonusFn;
    this.tryDpFastPath = tryDpFastPath;
    this.getFrontierL = getFrontierL;
    this.getFrontierR = getFrontierR;
    this.materializeL = materializeL;
    this.materializeR = materializeR;
    this.getBucketsL = getBucketsL;
    this.getBucketsR = getBucketsR;
  }

  private ensureTop0(): void {
    if (this.init0Done) return;
    this.init0Done = true;

    const fast = this.tryDpFastPath();
    if (fast !== null) {
      const dL = this.materializeL(fast.l1, fast.l2);
      const dR = this.materializeR(fast.r1, fast.r2);
      this.top0Key = `${dL.yL},${dL.yR}|${dR.yL},${dR.yR}`;
      this.cache.push({ score: fast.score, dL, dR });
      return;
    }

    const fL = this.getFrontierL();
    const fR = this.getFrontierR();
    const allowDup = this.allowDuplicates;
    const yL = this.yL;
    const yR = this.yR;
    const baseScore = this.baseScore;
    const bonusFn = this.bonusFn;

    let bestScore = -1;
    let bestEL: Mode3ParetoEntry | null = null;
    let bestER: Mode3ParetoEntry | null = null;

    for (let i = 0; i < fL.length; i++) {
      const eL = fL[i];
      if (!allowDup && (eL.yL === yR || eL.yR === yR)) continue;
      const lS = eL.score;
      const lTop = eL.topScore;

      for (let j = 0; j < fR.length; j++) {
        const eR = fR[j];
        if (
          !allowDup &&
          (eR.yL === yL ||
            eR.yR === yL ||
            eR.yL === eL.yL ||
            eR.yL === eL.yR ||
            eR.yR === eL.yL ||
            eR.yR === eL.yR)
        ) {
          continue;
        }
        const cand = lS + eR.score + bonusFn(baseScore + lTop + eR.topScore);
        if (cand > bestScore) {
          bestScore = cand;
          bestEL = eL;
          bestER = eR;
        }
      }
    }

    if (bestEL === null || bestER === null) {
      this.exhausted = true;
      return;
    }

    const dL = this.materializeL(bestEL.yL, bestEL.yR);
    const dR = this.materializeR(bestER.yL, bestER.yR);
    this.top0Key = `${dL.yL},${dL.yR}|${dR.yL},${dR.yR}`;
    this.cache.push({ score: bestScore, dL, dR });
  }

  private ensureBucketHeap(): void {
    if (this.bucketHeapInited) return;
    this.bucketHeapInited = true;

    const bL = this.getBucketsL();
    const bR = this.getBucketsR();
    const heap = new MinHeap<{
      score: number;
      bi: number;
      bj: number;
      a: number;
      b: number;
      dL: SubtreeDeriv;
      dR: SubtreeDeriv;
      bonus: number;
    }>((x, y) =>
      x.score !== y.score ? y.score - x.score : x.bi !== y.bi ? x.bi - y.bi : x.bj - y.bj,
    );

    const baseScore = this.baseScore;
    const bonusFn = this.bonusFn;
    for (let bi = 0; bi < bL.length; bi++) {
      const bl = bL[bi];
      const dL0 = bl.stream.get(0);
      if (!dL0) continue;
      for (let bj = 0; bj < bR.length; bj++) {
        const br = bR[bj];
        const dR0 = br.stream.get(0);
        if (!dR0) continue;
        const bonus = bonusFn(baseScore + bl.topScore + br.topScore);
        heap.push({
          score: dL0.score + dR0.score + bonus,
          bi,
          bj,
          a: 0,
          b: 0,
          dL: dL0,
          dR: dR0,
          bonus,
        });
      }
    }
    this.bucketHeap = heap;
  }

  get(idx: number): CombinedChildPair | undefined {
    this.ensureTop0();
    if (idx < this.cache.length) return this.cache[idx];
    if (this.exhausted) return undefined;

    this.ensureBucketHeap();
    const heap = this.bucketHeap!;
    const bL = this.getBucketsL();
    const bR = this.getBucketsR();
    const yL = this.yL;
    const yR = this.yR;
    const allowDup = this.allowDuplicates;
    const top0Key = this.top0Key;

    while (this.cache.length <= idx) {
      if (heap.size === 0) {
        this.exhausted = true;
        return undefined;
      }
      const top = heap.pop()!;
      const sL = bL[top.bi].stream;
      const sR = bR[top.bj].stream;

      if (top.b === 0) {
        const nextL = sL.get(top.a + 1);
        const r0 = sR.get(0);
        if (nextL !== undefined && r0 !== undefined) {
          heap.push({
            score: nextL.score + r0.score + top.bonus,
            bi: top.bi,
            bj: top.bj,
            a: top.a + 1,
            b: 0,
            dL: nextL,
            dR: r0,
            bonus: top.bonus,
          });
        }
      }

      if (!allowDup && (top.dL.yL === yR || top.dL.yR === yR)) {
        continue;
      }

      const nextR = sR.get(top.b + 1);
      if (nextR !== undefined) {
        heap.push({
          score: top.dL.score + nextR.score + top.bonus,
          bi: top.bi,
          bj: top.bj,
          a: top.a,
          b: top.b + 1,
          dL: top.dL,
          dR: nextR,
          bonus: top.bonus,
        });
      }

      if (
        !allowDup &&
        (top.dR.yL === yL ||
          top.dR.yR === yL ||
          top.dR.yL === top.dL.yL ||
          top.dR.yL === top.dL.yR ||
          top.dR.yR === top.dL.yL ||
          top.dR.yR === top.dL.yR)
      ) {
        continue;
      }

      const key = `${top.dL.yL},${top.dL.yR}|${top.dR.yL},${top.dR.yR}`;
      if (key === top0Key) continue;

      this.cache.push({ score: top.score, dL: top.dL, dR: top.dR });
    }
    return this.cache[idx];
  }
}

/**
 * Exact O(1) (<= 30 integer ops) 4-distinct leaf solver using precomputed top-5 leaf tables
 * for height-1 symmetric-domain nodes. Mathematically 100% exact because at most 3 sibling
 * characters ({yR, r1, r2}) can be excluded from each side, so the optimal pair on each side
 * is guaranteed to lie within its top 5 candidates.
 */
function exactLeaf4CombineFast(
  lData: DpLevelData,
  rData: DpLevelData,
  x: number,
  yL: number,
  yR: number,
  n: number,
): number {
  const lIdx = x * n + yL;
  const rIdx = x * n + yR;
  const lLen = lData.top5Len![lIdx];
  const rLen = rData.top5Len![rIdx];
  if (lLen < 2 || rLen < 2) return -1;

  const lIds = lData.top5Ids!;
  const lSc = lData.top5Scores!;
  const rIds = rData.top5Ids!;
  const rSc = rData.top5Scores!;
  const lOff = lIdx * LEAF_TOP_K;
  const rOff = rIdx * LEAF_TOP_K;

  // Quick zero-collision check on top-2 vs top-2
  const l0 = lIds[lOff];
  const l1 = lIds[lOff + 1];
  const r0 = rIds[rOff];
  const r1 = rIds[rOff + 1];
  if (
    l0 !== yR &&
    l1 !== yR &&
    r0 !== yL &&
    r1 !== yL &&
    l0 !== r0 &&
    l0 !== r1 &&
    l1 !== r0 &&
    l1 !== r1
  ) {
    return lSc[lOff] + lSc[lOff + 1] + rSc[rOff] + rSc[rOff + 1];
  }

  let best = -1;
  for (let i = 0; i < lLen; i++) {
    const a = lIds[lOff + i];
    if (a === yR) continue;
    const sa = lSc[lOff + i];
    for (let j = i + 1; j < lLen; j++) {
      const b = lIds[lOff + j];
      if (b === yR) continue;
      const sab = sa + lSc[lOff + j];

      // Find top-2 valid right leaves avoiding {yL, a, b}
      let rb1 = -1;
      let rb2 = -1;
      for (let k = 0; k < rLen; k++) {
        const c = rIds[rOff + k];
        if (c === yL || c === a || c === b) continue;
        const sc = rSc[rOff + k];
        if (rb1 < 0) {
          rb1 = sc;
        } else {
          rb2 = sc;
          break; // rIds is already sorted descending!
        }
      }
      if (rb2 >= 0) {
        const total = sab + rb1 + rb2;
        if (total > best) best = total;
      }
    }
  }
  return best;
}

/**
 * Generate the immediate next-best deeper variants of a SubtreeDeriv that keep (d.yL, d.yR)
 * unchanged (preserving all parent-level 7-node uniqueness constraints). Used at root when
 * maxPerParent !== 1 so deeper leaf/ancestor variations are also enumerated in exact order.
 */
function getSameTopSuccessors(d: SubtreeDeriv): SubtreeDeriv[] {
  const out: SubtreeDeriv[] = [];
  if (d.variantCombine !== undefined && d.variantEdgeBase !== undefined && d.variantIdx !== undefined) {
    const nextIdx = d.variantIdx + 1;
    const cNext = d.variantCombine.get(nextIdx);
    if (cNext !== undefined) {
      out.push({
        score: d.variantEdgeBase + cNext.score,
        topScore: d.topScore,
        yL: d.yL,
        yR: d.yR,
        leftChild: cNext.dL,
        rightChild: cNext.dR,
        variantEdgeBase: d.variantEdgeBase,
        variantCombine: d.variantCombine,
        variantIdx: nextIdx,
      });
    }
  }
  if (d.leftChild !== null) {
    for (const nextL of getSameTopSuccessors(d.leftChild)) {
      out.push({
        score: d.score - d.leftChild.score + nextL.score,
        topScore: d.topScore,
        yL: d.yL,
        yR: d.yR,
        leftChild: nextL,
        rightChild: d.rightChild,
      });
    }
  }
  if (d.rightChild !== null) {
    for (const nextR of getSameTopSuccessors(d.rightChild)) {
      out.push({
        score: d.score - d.rightChild.score + nextR.score,
        topScore: d.topScore,
        yL: d.yL,
        yR: d.yR,
        leftChild: d.leftChild,
        rightChild: nextR,
      });
    }
  }
  return out;
}

function compareRankedResultsAsc(a: RankedSearchResult, b: RankedSearchResult): number {
  if (a.sortKey !== b.sortKey) {
    return a.sortKey - b.sortKey;
  }
  if (a.score !== b.score) {
    return a.score - b.score;
  }
  const aa = a.assignment;
  const ba = b.assignment;
  const len = Math.min(aa.length, ba.length);
  for (let i = 0; i < len; i++) {
    const cmp = compareCodePoint(aa[i], ba[i]);
    if (cmp !== 0) return cmp;
  }
  return aa.length - ba.length;
}

function fillAssignmentFromDeriv(
  out: Int16Array,
  u: number,
  deriv: SubtreeDeriv,
): void {
  const lNode = u * 2;
  const rNode = lNode + 1;
  out[lNode] = deriv.yL;
  out[rNode] = deriv.yR;
  if (deriv.leftChild !== null) {
    fillAssignmentFromDeriv(out, lNode, deriv.leftChild);
  }
  if (deriv.rightChild !== null) {
    fillAssignmentFromDeriv(out, rNode, deriv.rightChild);
  }
}

function canonicalTreeKey(
  assign: Int16Array,
  u: number,
  firstLeaf: number,
  ranks: Int32Array,
): string {
  if (u >= firstLeaf) {
    return String(assign[u]);
  }
  const lNode = u * 2;
  const rNode = lNode + 1;
  const lKey = canonicalTreeKey(assign, lNode, firstLeaf, ranks);
  const rKey = canonicalTreeKey(assign, rNode, firstLeaf, ranks);
  if (ranks[assign[lNode]] <= ranks[assign[rNode]]) {
    return `${assign[u]}(${lKey},${rKey})`;
  }
  return `${assign[u]}(${rKey},${lKey})`;
}

export function solveDeepTreePuzzle(
  ctx: DeepSolverContext,
  options: SolveTreeOptions,
): SearchResult[] {
  const depth = normalizeTreeDepth(options.depth);
  const {
    fixedNodes,
    allowDuplicates,
    maxResults = 10,
    timeLimitSec = 120,
    maxPerParent = null,
    domainNodes = {},
    objective: rawObjective = "total",
  } = options;
  const objective: SearchObjective =
    depth >= 3 && (rawObjective === "child-first" || rawObjective === "min-151")
      ? rawObjective
      : "total";
  const isChildFirst = objective === "child-first";
  const isMin151 = objective === "min-151";

  const safeMaxResults =
    typeof maxResults === "number" && Number.isFinite(maxResults)
      ? Math.max(1, Math.floor(maxResults))
      : 10;
  const safeMaxPerParent =
    maxPerParent === null || maxPerParent === undefined
      ? null
      : typeof maxPerParent === "number" && Number.isFinite(maxPerParent)
        ? Math.max(1, Math.floor(maxPerParent))
        : 1;

  const startTime = performance.now();
  const timeLimitMs = timeLimitSec * 1000;

  const chars = ctx.characters;
  const c2i = ctx.charToIndex;
  const n = chars.length;
  const nn = n * n;
  const ranks = ctx.charRanks;
  const s2d = ctx.score2dTable;
  const rb = ctx.raceBonusTable;

  const v1Name = fixedNodes[1];
  if (!v1Name) {
    throw new Error("The root node (1) is required.");
  }
  const v1Id = c2i.get(v1Name);
  if (v1Id === undefined) {
    return [];
  }

  const nodeCount = getNodeCountForDepth(depth);
  const subtreeCount = getSubtreeCountForDepth(depth);
  const firstLeaf = 1 << depth;

  const availIds: number[] = [];
  if (ctx.excludedChars.size === 0) {
    for (let i = 0; i < n; i++) availIds.push(i);
  } else {
    for (let i = 0; i < n; i++) {
      if (!ctx.excludedChars.has(chars[i])) availIds.push(i);
    }
  }

  const fixedId = new Int32Array(nodeCount + 1).fill(-1);
  const domIds: Int32Array[] = new Array(nodeCount + 1);
  const domId = new Int32Array(nodeCount + 1);
  const domainIntern = new Map<string, number>();
  const availInt32 = Int32Array.from(availIds);
  domainIntern.set(availIds.join(","), 0);

  const internDom = (ids: Int32Array): number => {
    const key = ids.join(",");
    let id = domainIntern.get(key);
    if (id === undefined) {
      id = domainIntern.size;
      domainIntern.set(key, id);
    }
    return id;
  };

  fixedId[1] = v1Id;
  domIds[1] = Int32Array.of(v1Id);
  domId[1] = internDom(domIds[1]);

  for (let u = 2; u <= nodeCount; u++) {
    const hasFixed =
      Object.prototype.hasOwnProperty.call(fixedNodes, u) &&
      fixedNodes[u] !== undefined;
    if (hasFixed) {
      const id = c2i.get(fixedNodes[u]!);
      if (id === undefined) return [];
      fixedId[u] = id;
      domIds[u] = Int32Array.of(id);
      domId[u] = internDom(domIds[u]);
      continue;
    }
    const rawDom = domainNodes[u];
    if (rawDom === undefined) {
      domIds[u] = availInt32;
      domId[u] = 0;
    } else {
      const seen = new Set<number>();
      const list: number[] = [];
      for (let k = 0; k < rawDom.length; k++) {
        const id = c2i.get(rawDom[k]);
        if (id !== undefined && !seen.has(id)) {
          seen.add(id);
          list.push(id);
        }
      }
      if (list.length === 0) return [];
      list.sort((a, b) => a - b);
      domIds[u] = Int32Array.from(list);
      domId[u] = internDom(domIds[u]);
    }
  }

  // Fast pre-check for fixed-node constraint violations across all embedded depth-2 subtrees
  for (let u = 1; u <= subtreeCount; u++) {
    const p1 = u * 2;
    const p2 = p1 + 1;
    const g1 = p1 * 2;
    const g2 = g1 + 1;
    const g3 = p2 * 2;
    const g4 = g3 + 1;
    const members = [u, p1, p2, g1, g2, g3, g4];

    if (!allowDuplicates) {
      for (let i = 0; i < 7; i++) {
        const fi = fixedId[members[i]];
        if (fi < 0) continue;
        for (let j = i + 1; j < 7; j++) {
          if (fixedId[members[j]] === fi) return [];
        }
      }
    } else {
      const checkHard = (a: number, b: number): boolean =>
        fixedId[a] >= 0 && fixedId[a] === fixedId[b];
      if (
        checkHard(u, p1) ||
        checkHard(u, p2) ||
        checkHard(u, g1) ||
        checkHard(u, g2) ||
        checkHard(u, g3) ||
        checkHard(u, g4) ||
        checkHard(p1, g1) ||
        checkHard(p1, g2) ||
        checkHard(p2, g3) ||
        checkHard(p2, g4) ||
        checkHard(p1, p2) ||
        checkHard(g1, g2) ||
        checkHard(g3, g4)
      ) {
        return [];
      }
    }
  }

  const sigId = new Int32Array(nodeCount + 1);
  const sigIntern = new Map<string, number>();
  for (let u = nodeCount; u >= 1; u--) {
    const selfTag = fixedId[u] >= 0 ? `F${fixedId[u]}` : `D${domId[u]}`;
    const key =
      u >= firstLeaf
        ? selfTag
        : `${selfTag}(${sigId[u * 2]},${sigId[u * 2 + 1]})`;
    let id = sigIntern.get(key);
    if (id === undefined) {
      id = sigIntern.size;
      sigIntern.set(key, id);
    }
    sigId[u] = id;
  }

  const isNodeSymmetric = new Uint8Array(firstLeaf);
  let allNodesSymmetric = true;
  for (let u = 1; u < firstLeaf; u++) {
    const sym = sigId[u * 2] === sigId[u * 2 + 1] ? 1 : 0;
    isNodeSymmetric[u] = sym;
    if (sym === 0) allNodesSymmetric = false;
  }

  const wTable = new Uint16Array(nn);
  const maxW = new Uint16Array(n);
  let maxWVal = 0;
  if (rb === null) {
    wTable.set(s2d);
  } else {
    for (let i = 0; i < nn; i++) {
      wTable[i] = s2d[i] + rb[i];
    }
  }
  for (let a = 0; a < n; a++) {
    const row = a * n;
    let m = 0;
    for (let b = 0; b < n; b++) {
      if (a === b) continue;
      const v = wTable[row + b];
      if (v > m) m = v;
    }
    maxW[a] = m;
    if (m > maxWVal) maxWVal = m;
  }

  // Exact lexicographic scalarization weights for Mode 2 (child-first) & Mode 3 (min-151)
  const maxTotalBound = subtreeCount * (7 * maxWVal + 100) + 1000;
  const M_CHILD = Math.max(100_000, maxTotalBound + 1);
  const W_TOP = isChildFirst ? M_CHILD + 1 : 1;
  const M2_151 = Math.max(65_536, maxTotalBound + 1);
  const M1_151 = (subtreeCount * THRESHOLD_151 + 2) * M2_151;
  const G_MAX_151 = M1_151 + THRESHOLD_151 * M2_151;
  const mode3Bonus = (s: number): number => (s >= THRESHOLD_151 ? G_MAX_151 : s * M2_151);

  const full3d = depth >= 3 ? ctx.getFull3dTable() : null;
  const v13dSlice = depth === 2 ? ctx.get3dTableSlice(v1Id) : null;
  const get3dRowOffset = (p: number, x: number): { arr: Uint16Array; off: number } => {
    if (full3d !== null) {
      return { arr: full3d, off: (p * n + x) * n };
    }
    return { arr: v13dSlice!, off: x * n };
  };

  const computeRealTreeTotal = (assign: Int16Array): number => {
    let total = 0;
    for (let u = 1; u <= subtreeCount; u++) {
      const a = assign[u];
      const p1 = assign[u * 2];
      const p2 = assign[u * 2 + 1];
      const g1 = assign[u * 4];
      const g2 = assign[u * 4 + 1];
      const g3 = assign[u * 4 + 2];
      const g4 = assign[u * 4 + 3];
      const aRow = a * n;
      const p1Row = p1 * n;
      const p2Row = p2 * n;
      const { arr: c1Arr, off: c1Off } = get3dRowOffset(a, p1);
      const { arr: c2Arr, off: c2Off } = get3dRowOffset(a, p2);
      total +=
        s2d[aRow + p1] +
        s2d[aRow + p2] +
        wTable[p1Row + p2] +
        c1Arr[c1Off + g1] +
        c1Arr[c1Off + g2] +
        c2Arr[c2Off + g3] +
        c2Arr[c2Off + g4] +
        (rb !== null ? rb[p1Row + g1] + rb[p1Row + g2] + rb[p2Row + g3] + rb[p2Row + g4] : 0);
    }
    return total;
  };

  // Mode 3 (min-151): precompute exact max topScore (c3 + rb) contributed by each node u to its parent
  const maxTopByNode: Array<Int32Array | null> = new Array(firstLeaf).fill(null);
  if (isMin151) {
    const maxTopMemo = new Map<string, Int32Array>();
    for (let u = firstLeaf - 1; u >= 2; u--) {
      const pNode = u >>> 1;
      const lNode = u * 2;
      const rNode = lNode + 1;
      const key = `${domId[lNode]}|${domId[rNode]}|${domId[pNode]}|${domId[u]}`;
      const cached = maxTopMemo.get(key);
      if (cached !== undefined) {
        maxTopByNode[u] = cached;
        continue;
      }
      const tbl = new Int32Array(nn).fill(-1);
      const pDom = domIds[pNode];
      const xDom = domIds[u];
      const lDom = domIds[lNode];
      const rDom = domIds[rNode];
      const sameLR = domId[lNode] === domId[rNode];

      for (let pi = 0; pi < pDom.length; pi++) {
        const p = pDom[pi];
        const pRow = p * n;
        for (let xi = 0; xi < xDom.length; xi++) {
          const x = xDom[xi];
          if (x === p) continue;
          const { arr: c3Arr, off: c3Off } = get3dRowOffset(p, x);
          const rbRow = rb !== null ? x * n : -1;
          if (sameLR) {
            let b1 = -1;
            let b2 = -1;
            for (let k = 0; k < lDom.length; k++) {
              const y = lDom[k];
              if (y === p || y === x) continue;
              const s = c3Arr[c3Off + y] + (rb !== null ? rb[rbRow + y] : 0);
              if (s >= b1) {
                b2 = b1;
                b1 = s;
              } else if (s > b2) {
                b2 = s;
              }
            }
            if (b2 >= 0) tbl[pRow + x] = b1 + b2;
          } else {
            let l1s = -1;
            let l1id = -1;
            let l2s = -1;
            for (let k = 0; k < lDom.length; k++) {
              const y = lDom[k];
              if (y === p || y === x) continue;
              const s = c3Arr[c3Off + y] + (rb !== null ? rb[rbRow + y] : 0);
              if (s > l1s) {
                l2s = l1s;
                l1s = s;
                l1id = y;
              } else if (s > l2s) {
                l2s = s;
              }
            }
            if (l1s < 0) continue;
            let r1s = -1;
            let r1id = -1;
            let r2s = -1;
            for (let k = 0; k < rDom.length; k++) {
              const y = rDom[k];
              if (y === p || y === x) continue;
              const s = c3Arr[c3Off + y] + (rb !== null ? rb[rbRow + y] : 0);
              if (s > r1s) {
                r2s = r1s;
                r1s = s;
                r1id = y;
              } else if (s > r2s) {
                r2s = s;
              }
            }
            if (r1s < 0) continue;
            if (l1id !== r1id) {
              tbl[pRow + x] = l1s + r1s;
            } else {
              let best = -1;
              if (r2s >= 0) best = l1s + r2s;
              if (l2s >= 0 && l2s + r1s > best) best = l2s + r1s;
              tbl[pRow + x] = best;
            }
          }
        }
      }
      maxTopMemo.set(key, tbl);
      maxTopByNode[u] = tbl;
    }
  }

  const dpByNode: Array<DpLevelData | null> = new Array(firstLeaf).fill(null);
  const dpMemo = new Map<string, DpLevelData>();

  // Integer-keyed per-signature stream caches (avoids string allocation in hot paths)
  const subtreeStreamBySig = new Map<number, Map<number, SubtreeStream>>();
  const combineStreamByPairSig = new Map<string, Map<number, SubtreeCombineStream>>();
  const basePairCombineByPairSig = new Map<string, Map<number, PairCombineStream>>();
  const combineTop0ByPairSig = new Map<string, Map<number, number>>();
  const mode3FrontierBySig = new Map<number, Map<number, Mode3ParetoEntry[]>>();
  const mode3BucketsBySig = new Map<number, Map<number, Mode3TopBucket[]>>();
  const domDegScratch = new Uint8Array(n);
  const domTouched: number[] = [];

  const getBasePairCombineStream = (
    u: number,
    x: number,
    yL: number,
    yR: number,
  ): PairCombineStream => {
    const lNode = u * 2;
    const rNode = lNode + 1;
    const pairSigKey = `${sigId[lNode]}|${sigId[rNode]}`;
    let map = basePairCombineByPairSig.get(pairSigKey);
    if (!map) {
      map = new Map();
      basePairCombineByPairSig.set(pairSigKey, map);
    }
    const tripleKey = (x * n + yL) * n + yR;
    const cached = map.get(tripleKey);
    if (cached !== undefined) return cached;

    const uDepth = getNodeDepth(u);
    const height = depth - uDepth;
    let baseScore = 0;
    let bonusFn: ((s: number) => number) | null = null;
    if (isMin151 && height === 2) {
      baseScore = s2d[x * n + yL] + s2d[x * n + yR] + wTable[yL * n + yR];
      bonusFn = mode3Bonus;
    }

    const stream = new PairCombineStream(
      getSubtreeStream(lNode, x, yL),
      getSubtreeStream(rNode, x, yR),
      yL,
      yR,
      allowDuplicates,
      baseScore,
      bonusFn,
    );
    map.set(tripleKey, stream);
    return stream;
  };

  /**
   * Exact combinatorial domination filter for Mode 3 (min-151) Pareto frontier.
   * Returns true iff candidate (y1, y2) with upper bound `scoreBound` is provably dominated
   * by already-accepted frontier entries (all of which already have topScore >= candidate.topScore).
   */
  const isMode3Dominated = (
    frontier: readonly Mode3ParetoEntry[],
    scoreBound: number,
    y1: number,
    y2: number,
    sym: boolean,
  ): boolean => {
    if (frontier.length === 0) return false;
    if (allowDuplicates) {
      for (let k = 0; k < frontier.length; k++) {
        if (frontier[k].score >= scoreBound) return true;
      }
      return false;
    }

    let partnerCount1 = 0;
    let partnerCount2 = 0;
    let p1Seen0 = -1;
    let p1Seen1 = -1;
    let p1Seen2 = -1;
    let p2Seen0 = -1;
    let p2Seen1 = -1;
    let p2Seen2 = -1;
    let subCount = 0;
    const seenPairs = sym ? null : new Set<number>();

    for (let k = 0; k < frontier.length; k++) {
      const e = frontier[k];
      if (e.score < scoreBound) continue;
      const a = e.yL;
      const b = e.yR;
      if (seenPairs !== null) {
        const lo = a < b ? a : b;
        const hi = a < b ? b : a;
        const pk = (lo << 16) | hi;
        if (seenPairs.has(pk)) continue;
        seenPairs.add(pk);
      }

      // Count distinct partners != y2 for y1, and distinct partners != y1 for y2
      if ((a === y1 && b !== y2) || (b === y1 && a !== y2)) {
        const other = a === y1 ? b : a;
        if (other !== p1Seen0 && other !== p1Seen1 && other !== p1Seen2) {
          if (partnerCount1 === 0) p1Seen0 = other;
          else if (partnerCount1 === 1) p1Seen1 = other;
          else if (partnerCount1 === 2) p1Seen2 = other;
          partnerCount1++;
          if (partnerCount1 >= 4) {
            for (let t = 0; t < domTouched.length; t++) domDegScratch[domTouched[t]] = 0;
            domTouched.length = 0;
            return true;
          }
        }
      }
      if ((a === y2 && b !== y1) || (b === y2 && a !== y1)) {
        const other = a === y2 ? b : a;
        if (other !== p2Seen0 && other !== p2Seen1 && other !== p2Seen2) {
          if (partnerCount2 === 0) p2Seen0 = other;
          else if (partnerCount2 === 1) p2Seen1 = other;
          else if (partnerCount2 === 2) p2Seen2 = other;
          partnerCount2++;
          if (partnerCount2 >= 4) {
            for (let t = 0; t < domTouched.length; t++) domDegScratch[domTouched[t]] = 0;
            domTouched.length = 0;
            return true;
          }
        }
      }
      // Build a 4-degree-bounded edge subset; |F| >= 13 cannot be hit by any 3 forbidden vertices
      if (domDegScratch[a] < 4 && domDegScratch[b] < 4) {
        if (domDegScratch[a] === 0) domTouched.push(a);
        if (domDegScratch[b] === 0) domTouched.push(b);
        domDegScratch[a]++;
        domDegScratch[b]++;
        subCount++;
        if (subCount >= 13) {
          for (let t = 0; t < domTouched.length; t++) domDegScratch[domTouched[t]] = 0;
          domTouched.length = 0;
          return true;
        }
      }
    }
    for (let t = 0; t < domTouched.length; t++) domDegScratch[domTouched[t]] = 0;
    domTouched.length = 0;
    return false;
  };

  /**
   * Build exact scalar topScore-vs-score Pareto frontier for node v (height >= 2) under Mode 3.
   * Zero SubtreeDeriv or InternalSubtreeStream objects are created here!
   */
  const getMode3ParetoFrontier = (v: number, p: number, x: number): readonly Mode3ParetoEntry[] => {
    const sId = sigId[v];
    let sigMap = mode3FrontierBySig.get(sId);
    if (!sigMap) {
      sigMap = new Map();
      mode3FrontierBySig.set(sId, sigMap);
    }
    const pxKey = p * n + x;
    const cached = sigMap.get(pxKey);
    if (cached !== undefined) return cached;

    const lNode = v * 2;
    const rNode = lNode + 1;
    const lDom = domIds[lNode];
    const rDom = domIds[rNode];
    const lData = dpByNode[lNode]!;
    const rData = dpByNode[rNode]!;
    const dpL = lData.scores;
    const dpR = rData.scores;
    const mtL = maxTopByNode[lNode]!;
    const mtR = maxTopByNode[rNode]!;
    const { arr: c3Arr, off: c3Off } = get3dRowOffset(p, x);
    const xRow = x * n;
    const sym = isNodeSymmetric[v] === 1;
    const rbRow = rb !== null ? xRow : -1;

    // Pre-extract valid left & right candidates into compact flat arrays
    const lY: number[] = [];
    const lT: number[] = [];
    const lS2: number[] = [];
    const lDp: number[] = [];
    const lMt: number[] = [];
    let maxTL = -1;
    for (let i = 0; i < lDom.length; i++) {
      const y1 = lDom[i];
      if (y1 === p || y1 === x) continue;
      const dL = dpL[xRow + y1];
      if (dL < 0) continue;
      const t1 = c3Arr[c3Off + y1] + (rb !== null ? rb[rbRow + y1] : 0);
      lY.push(y1);
      lT.push(t1);
      lS2.push(s2d[xRow + y1]);
      lDp.push(dL);
      lMt.push(mtL[xRow + y1]);
      if (t1 > maxTL) maxTL = t1;
    }

    const rY: number[] = [];
    const rT: number[] = [];
    const rS2: number[] = [];
    const rDp: number[] = [];
    const rMt: number[] = [];
    let maxTR = -1;
    for (let j = 0; j < rDom.length; j++) {
      const y2 = rDom[j];
      if (y2 === p || y2 === x) continue;
      const dR = dpR[xRow + y2];
      if (dR < 0) continue;
      const t2 = c3Arr[c3Off + y2] + (rb !== null ? rb[rbRow + y2] : 0);
      rY.push(y2);
      rT.push(t2);
      rS2.push(s2d[xRow + y2]);
      rDp.push(dR);
      rMt.push(mtR[xRow + y2]);
      if (t2 > maxTR) maxTR = t2;
    }

    const frontier: Mode3ParetoEntry[] = [];
    if (lY.length === 0 || rY.length === 0 || maxTL < 0 || maxTR < 0) {
      sigMap.set(pxKey, frontier);
      return frontier;
    }

    const maxT = maxTL + maxTR;
    const buckets: Array<number[] | undefined> = new Array(maxT + 1);
    const lShift = rY.length <= 1024 ? 10 : Math.ceil(Math.log2(rY.length + 1));
    const rMask = (1 << lShift) - 1;

    for (let i = 0; i < lY.length; i++) {
      const y1 = lY[i];
      const t1 = lT[i];
      const r1 = ranks[y1];
      const iShifted = i << lShift;
      for (let j = 0; j < rY.length; j++) {
        const y2 = rY[j];
        if (y1 === y2) continue;
        if (sym && r1 >= ranks[y2]) continue;
        const ts = t1 + rT[j];
        let b = buckets[ts];
        if (b === undefined) {
          b = [];
          buckets[ts] = b;
        }
        b.push(iShifted | j);
      }
    }

    let maxFrontierScore = -1;
    let skipThreshold = -1;
    const candPool: BucketPairEntry[] = [];

    // Helper: update skipThreshold when !allowDuplicates using a 4-degree-bounded subset of size 13
    const updateSkipThreshold = (): void => {
      if (allowDuplicates) {
        skipThreshold = maxFrontierScore;
        return;
      }
      if (frontier.length < 13) return;
      // Sort frontier indices descending by score only when adding makes a 13-edge cover possible
      const sorted = frontier.slice().sort((a, b) => b.score - a.score);
      let subCount = 0;
      let kthScore = -1;
      for (let k = 0; k < sorted.length; k++) {
        const e = sorted[k];
        if (domDegScratch[e.yL] < 4 && domDegScratch[e.yR] < 4) {
          if (domDegScratch[e.yL] === 0) domTouched.push(e.yL);
          if (domDegScratch[e.yR] === 0) domTouched.push(e.yR);
          domDegScratch[e.yL]++;
          domDegScratch[e.yR]++;
          subCount++;
          if (subCount === 13) {
            kthScore = e.score;
            break;
          }
        }
      }
      for (let t = 0; t < domTouched.length; t++) domDegScratch[domTouched[t]] = 0;
      domTouched.length = 0;
      if (kthScore > skipThreshold) skipThreshold = kthScore;
    };

    for (let topScore = maxT; topScore >= 0; topScore--) {
      const b = buckets[topScore];
      if (b === undefined) continue;

      candPool.length = 0;
      for (let k = 0; k < b.length; k++) {
        const packed = b[k];
        const i = packed >>> lShift;
        const j = packed & rMask;
        const y1 = lY[i];
        const y2 = rY[j];
        const B_v = lS2[i] + rS2[j] + wTable[y1 * n + y2];
        const edgeBase = B_v + topScore;
        const ub = edgeBase + lDp[i] + rDp[j] + mode3Bonus(B_v + lMt[i] + rMt[j]);
        if (ub <= skipThreshold) continue;
        candPool.push({ y1, y2, edgeBase, ub });
      }
      if (candPool.length === 0) continue;

      candPool.sort((a, b) => b.ub - a.ub);

      for (let k = 0; k < candPool.length; k++) {
        const entry = candPool[k];
        if (entry.ub <= skipThreshold) break;
        if (isMode3Dominated(frontier, entry.ub, entry.y1, entry.y2, sym)) {
          continue;
        }
        const c0Score = getCombineTop0Score(v, lData, rData, x, entry.y1, entry.y2);
        if (c0Score < 0) continue;
        const exactScore = entry.edgeBase + c0Score;
        if (exactScore <= skipThreshold) continue;
        if (isMode3Dominated(frontier, exactScore, entry.y1, entry.y2, sym)) {
          continue;
        }
        frontier.push({
          score: exactScore,
          topScore,
          yL: entry.y1,
          yR: entry.y2,
          edgeBase: entry.edgeBase,
        });
        if (exactScore > maxFrontierScore) {
          maxFrontierScore = exactScore;
        }
        if (allowDuplicates || frontier.length >= 13) {
          updateSkipThreshold();
        }
      }
    }

    sigMap.set(pxKey, frontier);
    return frontier;
  };

  /**
   * Lazily materialize a single concrete SubtreeDeriv for node v (height >= 2) given winning (y1, y2).
   */
  const materializeMode3Deriv = (
    v: number,
    p: number,
    x: number,
    y1: number,
    y2: number,
  ): SubtreeDeriv => {
    const xRow = x * n;
    const { arr: c3Arr, off: c3Off } = get3dRowOffset(p, x);
    const rbRow = rb !== null ? xRow : -1;
    const topScore =
      c3Arr[c3Off + y1] +
      c3Arr[c3Off + y2] +
      (rb !== null ? rb[rbRow + y1] + rb[rbRow + y2] : 0);
    const edgeBase = s2d[xRow + y1] + s2d[xRow + y2] + wTable[y1 * n + y2] + topScore;
    const combine = getPairCombineStream(v, x, y1, y2);
    const c0 = combine.get(0)!;
    return {
      score: edgeBase + c0.score,
      topScore,
      yL: y1,
      yR: y2,
      leftChild: c0.dL,
      rightChild: c0.dR,
      variantEdgeBase: edgeBase,
      variantCombine: combine,
      variantIdx: 0,
    };
  };

  /**
   * Build lazy bucketed topScore streams for node v (height >= 2) under Mode 3.
   * Only invoked when maxPerParent !== 1 needs idx >= 1 enumeration at height >= 3.
   */
  const getMode3TopBuckets = (v: number, p: number, x: number): readonly Mode3TopBucket[] => {
    const sId = sigId[v];
    let sigMap = mode3BucketsBySig.get(sId);
    if (!sigMap) {
      sigMap = new Map();
      mode3BucketsBySig.set(sId, sigMap);
    }
    const pxKey = p * n + x;
    const cached = sigMap.get(pxKey);
    if (cached !== undefined) return cached;

    const lNode = v * 2;
    const rNode = lNode + 1;
    const lDom = domIds[lNode];
    const rDom = domIds[rNode];
    const dpL = dpByNode[lNode]!.scores;
    const dpR = dpByNode[rNode]!.scores;
    const mtL = maxTopByNode[lNode]!;
    const mtR = maxTopByNode[rNode]!;
    const { arr: c3Arr, off: c3Off } = get3dRowOffset(p, x);
    const xRow = x * n;
    const sym = isNodeSymmetric[v] === 1;
    const rbRow = rb !== null ? xRow : -1;

    const grouped = new Map<number, BucketPairEntry[]>();
    for (let i = 0; i < lDom.length; i++) {
      const y1 = lDom[i];
      if (y1 === p || y1 === x) continue;
      const dL = dpL[xRow + y1];
      if (dL < 0) continue;
      const t1 = c3Arr[c3Off + y1] + (rb !== null ? rb[rbRow + y1] : 0);
      const s1 = s2d[xRow + y1];
      const mt1 = mtL[xRow + y1];
      const r1 = ranks[y1];
      const wRow = y1 * n;

      for (let j = 0; j < rDom.length; j++) {
        const y2 = rDom[j];
        if (y2 === p || y2 === x || y1 === y2) continue;
        if (sym && r1 >= ranks[y2]) continue;
        const dR = dpR[xRow + y2];
        if (dR < 0) continue;
        const t2 = c3Arr[c3Off + y2] + (rb !== null ? rb[rbRow + y2] : 0);
        const topScore = t1 + t2;
        const B_v = s1 + s2d[xRow + y2] + wTable[wRow + y2];
        const edgeBase = B_v + topScore;
        const maxS_v = B_v + mt1 + mtR[xRow + y2];
        const ub = edgeBase + dL + dR + mode3Bonus(maxS_v);
        let list = grouped.get(topScore);
        if (!list) {
          list = [];
          grouped.set(topScore, list);
        }
        list.push({ y1, y2, edgeBase, ub });
      }
    }

    const out: Mode3TopBucket[] = [];
    for (const [topScore, list] of grouped) {
      list.sort((a, b) => b.ub - a.ub);
      const stream = new Mode3BucketSubtreeStream(list, topScore, (y1, y2) =>
        getPairCombineStream(v, x, y1, y2),
      );
      const d0 = stream.get(0);
      if (d0 !== undefined) {
        out.push({ topScore, stream, bestScore: d0.score });
      }
    }
    out.sort((a, b) => b.bestScore - a.bestScore);
    sigMap.set(pxKey, out);
    return out;
  };

  const getSubtreeStream = (u: number, p: number, x: number): SubtreeStream => {
    const sId = sigId[u];
    let sigMap = subtreeStreamBySig.get(sId);
    if (!sigMap) {
      sigMap = new Map();
      subtreeStreamBySig.set(sId, sigMap);
    }
    const pxKey = p * n + x;
    const cached = sigMap.get(pxKey);
    if (cached !== undefined) return cached;

    const uDepth = getNodeDepth(u);
    const height = depth - uDepth;
    const lNode = u * 2;
    const rNode = lNode + 1;
    const lDom = domIds[lNode];
    const rDom = domIds[rNode];
    const { arr: c3Arr, off: c3Off } = get3dRowOffset(p, x);
    const xRow = x * n;

    let stream: SubtreeStream;
    if (height === 1) {
      const sameLR = domId[lNode] === domId[rNode];
      if (sameLR) {
        const items: SingleItem[] = [];
        for (let k = 0; k < lDom.length; k++) {
          const y = lDom[k];
          if (y === p || y === x) continue;
          const score = c3Arr[c3Off + y] + (rb !== null ? rb[xRow + y] : 0);
          items.push({ id: y, score });
        }
        items.sort((a, b) =>
          b.score !== a.score ? b.score - a.score : ranks[a.id] - ranks[b.id],
        );
        stream = new LeafSameDomainStream(items, ranks);
      } else {
        const s1: SingleItem[] = [];
        const s2: SingleItem[] = [];
        for (let k = 0; k < lDom.length; k++) {
          const y = lDom[k];
          if (y === p || y === x) continue;
          const score = c3Arr[c3Off + y] + (rb !== null ? rb[xRow + y] : 0);
          s1.push({ id: y, score });
        }
        for (let k = 0; k < rDom.length; k++) {
          const y = rDom[k];
          if (y === p || y === x) continue;
          const score = c3Arr[c3Off + y] + (rb !== null ? rb[xRow + y] : 0);
          s2.push({ id: y, score });
        }
        s1.sort((a, b) =>
          b.score !== a.score ? b.score - a.score : ranks[a.id] - ranks[b.id],
        );
        s2.sort((a, b) =>
          b.score !== a.score ? b.score - a.score : ranks[a.id] - ranks[b.id],
        );
        const dedupUnordered = fixedId[lNode] < 0 && fixedId[rNode] < 0;
        stream = new LeafDiffDomainStream(s1, s2, ranks, dedupUnordered);
      }
    } else {
      const dpL = dpByNode[lNode]!.scores;
      const dpR = dpByNode[rNode]!.scores;
      const lItems: InternalLeftItem[] = [];
      const rItems: SingleItem[] = [];
      const weightTopHere = isChildFirst && u <= 3;

      for (let k = 0; k < lDom.length; k++) {
        const y = lDom[k];
        if (y === p || y === x) continue;
        const sub = dpL[xRow + y];
        if (sub < 0) continue;
        const score = weightTopHere
          ? W_TOP * (c3Arr[c3Off + y] + (rb !== null ? rb[xRow + y] : 0)) + s2d[xRow + y] + sub
          : wTable[xRow + y] + c3Arr[c3Off + y] + sub;
        lItems.push({ id: y, score, ub: score + maxW[y] });
      }
      for (let k = 0; k < rDom.length; k++) {
        const y = rDom[k];
        if (y === p || y === x) continue;
        const sub = dpR[xRow + y];
        if (sub < 0) continue;
        const score = weightTopHere
          ? W_TOP * (c3Arr[c3Off + y] + (rb !== null ? rb[xRow + y] : 0)) + s2d[xRow + y] + sub
          : wTable[xRow + y] + c3Arr[c3Off + y] + sub;
        rItems.push({ id: y, score });
      }

      lItems.sort((a, b) =>
        b.ub !== a.ub ? b.ub - a.ub : ranks[a.id] - ranks[b.id],
      );
      rItems.sort((a, b) =>
        b.score !== a.score ? b.score - a.score : ranks[a.id] - ranks[b.id],
      );

      let maxTopBonus = 0;
      let getPairMaxBonus: ((yL: number, yR: number) => number) | null = null;
      if (isMin151 && height >= 2) {
        maxTopBonus = G_MAX_151;
        const mtL = maxTopByNode[lNode];
        const mtR = maxTopByNode[rNode];
        getPairMaxBonus = (yL: number, yR: number): number => {
          const B_u = s2d[xRow + yL] + s2d[xRow + yR] + wTable[yL * n + yR];
          const tL = mtL !== null ? mtL[xRow + yL] : dpL[xRow + yL];
          const tR = mtR !== null ? mtR[xRow + yR] : dpR[xRow + yR];
          return mode3Bonus(B_u + tL + tR);
        };
      }

      stream = new InternalSubtreeStream(
        lItems,
        rItems,
        x,
        n,
        wTable,
        dpL,
        dpR,
        ranks,
        isNodeSymmetric[u] === 1,
        (yL, yR) => getPairCombineStream(u, x, yL, yR),
        isMin151 ? c3Arr : null,
        c3Off,
        rb,
        maxTopBonus,
        getPairMaxBonus,
      );
    }

    sigMap.set(pxKey, stream);
    return stream;
  };

  const getPairCombineStream = (
    u: number,
    x: number,
    yL: number,
    yR: number,
  ): SubtreeCombineStream => {
    const uDepth = getNodeDepth(u);
    const height = depth - uDepth;
    if (!isMin151 || height <= 2) {
      return getBasePairCombineStream(u, x, yL, yR);
    }

    const lNode = u * 2;
    const rNode = lNode + 1;
    const pairSigKey = `${sigId[lNode]}|${sigId[rNode]}`;
    let map = combineStreamByPairSig.get(pairSigKey);
    if (!map) {
      map = new Map();
      combineStreamByPairSig.set(pairSigKey, map);
    }
    const tripleKey = (x * n + yL) * n + yR;
    const cached = map.get(tripleKey);
    if (cached !== undefined) return cached;

    const xRow = x * n;
    const baseScore = s2d[xRow + yL] + s2d[xRow + yR] + wTable[yL * n + yR];
    const lData = dpByNode[lNode]!;
    const rData = dpByNode[rNode]!;

    const tryDpFastPath = (): Mode3DpFastHit | null => {
      const lIdx = xRow + yL;
      const rIdx = xRow + yR;
      const l1 = lData.bestYL[lIdx];
      const l2 = lData.bestYR[lIdx];
      const r1 = rData.bestYL[rIdx];
      const r2 = rData.bestYR[rIdx];
      if (
        l1 >= 0 &&
        r1 >= 0 &&
        (allowDuplicates ||
          (l1 !== yR &&
            l2 !== yR &&
            r1 !== yL &&
            r2 !== yL &&
            l1 !== r1 &&
            l1 !== r2 &&
            l2 !== r1 &&
            l2 !== r2))
      ) {
        const { arr: c1Arr, off: c1Off } = get3dRowOffset(x, yL);
        const { arr: c2Arr, off: c2Off } = get3dRowOffset(x, yR);
        const topL =
          c1Arr[c1Off + l1] +
          c1Arr[c1Off + l2] +
          (rb !== null ? rb[yL * n + l1] + rb[yL * n + l2] : 0);
        const topR =
          c2Arr[c2Off + r1] +
          c2Arr[c2Off + r2] +
          (rb !== null ? rb[yR * n + r1] + rb[yR * n + r2] : 0);
        if (baseScore + topL + topR >= THRESHOLD_151) {
          return {
            score: lData.scores[lIdx] + rData.scores[rIdx] + G_MAX_151,
            l1,
            l2,
            r1,
            r2,
          };
        }
      }
      return null;
    };

    const stream = new Mode3PairCombineStream(
      yL,
      yR,
      allowDuplicates,
      baseScore,
      mode3Bonus,
      tryDpFastPath,
      () => getMode3ParetoFrontier(lNode, x, yL),
      () => getMode3ParetoFrontier(rNode, x, yR),
      (a, b) => materializeMode3Deriv(lNode, x, yL, a, b),
      (a, b) => materializeMode3Deriv(rNode, x, yR, a, b),
      () => getMode3TopBuckets(lNode, x, yL),
      () => getMode3TopBuckets(rNode, x, yR),
    );
    map.set(tripleKey, stream);
    return stream;
  };

  const getCombineTop0Score = (
    u: number,
    lData: DpLevelData,
    rData: DpLevelData,
    x: number,
    yL: number,
    yR: number,
  ): number => {
    const xRow = x * n;
    const lIdx = xRow + yL;
    const rIdx = xRow + yR;

    if (isMin151) {
      const uDepth = getNodeDepth(u);
      const height = depth - uDepth;
      const baseScore = s2d[lIdx] + s2d[rIdx] + wTable[yL * n + yR];

      if (height === 2) {
        const l1 = lData.bestYL[lIdx];
        const l2 = lData.bestYR[lIdx];
        const r1 = rData.bestYL[rIdx];
        const r2 = rData.bestYR[rIdx];
        let rawH = -1;
        if (allowDuplicates) {
          rawH = lData.scores[lIdx] + rData.scores[rIdx];
        } else if (
          l1 >= 0 &&
          r1 >= 0 &&
          l1 !== yR &&
          l2 !== yR &&
          r1 !== yL &&
          r2 !== yL &&
          l1 !== r1 &&
          l1 !== r2 &&
          l2 !== r1 &&
          l2 !== r2
        ) {
          rawH = lData.scores[lIdx] + rData.scores[rIdx];
        } else if (lData.top5Ids !== null && rData.top5Ids !== null) {
          rawH = exactLeaf4CombineFast(lData, rData, x, yL, yR, n);
        } else {
          const top0 = getBasePairCombineStream(u, x, yL, yR).get(0);
          return top0 !== undefined ? top0.score : -1;
        }
        return rawH >= 0 ? rawH + mode3Bonus(baseScore + rawH) : -1;
      }

      // height >= 3: Fast path if winning (bestYL, bestYR) achieves zero collision AND S(u) >= 151
      const l1 = lData.bestYL[lIdx];
      const l2 = lData.bestYR[lIdx];
      const r1 = rData.bestYL[rIdx];
      const r2 = rData.bestYR[rIdx];
      if (
        l1 >= 0 &&
        r1 >= 0 &&
        (allowDuplicates ||
          (l1 !== yR &&
            l2 !== yR &&
            r1 !== yL &&
            r2 !== yL &&
            l1 !== r1 &&
            l1 !== r2 &&
            l2 !== r1 &&
            l2 !== r2))
      ) {
        const { arr: c1Arr, off: c1Off } = get3dRowOffset(x, yL);
        const { arr: c2Arr, off: c2Off } = get3dRowOffset(x, yR);
        const topL =
          c1Arr[c1Off + l1] +
          c1Arr[c1Off + l2] +
          (rb !== null ? rb[yL * n + l1] + rb[yL * n + l2] : 0);
        const topR =
          c2Arr[c2Off + r1] +
          c2Arr[c2Off + r2] +
          (rb !== null ? rb[yR * n + r1] + rb[yR * n + r2] : 0);
        if (baseScore + topL + topR >= THRESHOLD_151) {
          return lData.scores[lIdx] + rData.scores[rIdx] + G_MAX_151;
        }
      }

      const lNode = u * 2;
      const rNode = lNode + 1;
      const sym = sigId[lNode] === sigId[rNode];
      const pairSigKey = `${sigId[lNode]}|${sigId[rNode]}`;
      let map = combineTop0ByPairSig.get(pairSigKey);
      if (!map) {
        map = new Map();
        combineTop0ByPairSig.set(pairSigKey, map);
      }
      const a = sym && yL > yR ? yR : yL;
      const b = sym && yL > yR ? yL : yR;
      const tripleKey = (x * n + a) * n + b;
      const cached = map.get(tripleKey);
      if (cached !== undefined) return cached;

      // Purely scalar exact cross-product over Mode 3 Pareto frontiers (ZERO stream allocation!)
      const fL = getMode3ParetoFrontier(lNode, x, yL);
      const fR = getMode3ParetoFrontier(rNode, x, yR);
      let best = -1;
      for (let i = 0; i < fL.length; i++) {
        const eL = fL[i];
        if (!allowDuplicates && (eL.yL === yR || eL.yR === yR)) continue;
        const lS = eL.score;
        const lTop = eL.topScore;
        for (let j = 0; j < fR.length; j++) {
          const eR = fR[j];
          if (
            !allowDuplicates &&
            (eR.yL === yL ||
              eR.yR === yL ||
              eR.yL === eL.yL ||
              eR.yL === eL.yR ||
              eR.yR === eL.yL ||
              eR.yR === eL.yR)
          ) {
            continue;
          }
          const cand = lS + eR.score + mode3Bonus(baseScore + lTop + eR.topScore);
          if (cand > best) best = cand;
        }
      }
      map.set(tripleKey, best);
      return best;
    }

    // Fast path 1: Zero-collision check using winning (bestYL, bestYR) from child DP tables (~2ns!)
    const l1 = lData.bestYL[lIdx];
    const l2 = lData.bestYR[lIdx];
    const r1 = rData.bestYL[rIdx];
    const r2 = rData.bestYR[rIdx];
    if (
      l1 >= 0 &&
      r1 >= 0 &&
      l1 !== yR &&
      l2 !== yR &&
      r1 !== yL &&
      r2 !== yL &&
      l1 !== r1 &&
      l1 !== r2 &&
      l2 !== r1 &&
      l2 !== r2
    ) {
      return lData.scores[lIdx] + rData.scores[rIdx];
    }

    // Fast path 2: Exact O(1) top-5 leaf combination for height === 2 symmetric leaf tables (~20ns!)
    if (lData.top5Ids !== null && rData.top5Ids !== null) {
      return exactLeaf4CombineFast(lData, rData, x, yL, yR, n);
    }

    // General cached exact PairCombineStream fallback (only reached on actual collisions at height >= 3)
    const lNode = u * 2;
    const rNode = lNode + 1;
    const sym = sigId[lNode] === sigId[rNode];
    const pairSigKey = `${sigId[lNode]}|${sigId[rNode]}`;
    let map = combineTop0ByPairSig.get(pairSigKey);
    if (!map) {
      map = new Map();
      combineTop0ByPairSig.set(pairSigKey, map);
    }
    const a = sym && yL > yR ? yR : yL;
    const b = sym && yL > yR ? yL : yR;
    const tripleKey = (x * n + a) * n + b;
    const cached = map.get(tripleKey);
    if (cached !== undefined) return cached;

    const top0 = getPairCombineStream(u, x, yL, yR).get(0);
    const score = top0 !== undefined ? top0.score : -1;
    map.set(tripleKey, score);
    return score;
  };

  const scratchBaseL = new Float64Array(n);
  const scratchBaseR = new Float64Array(n);
  const scratchMaxBonusL = new Float64Array(n);
  const scratchLY = new Int32Array(n);
  const scratchRY = new Int32Array(n);

  let timedOut = false;

  // Bottom-up exact DP construction: u = firstLeaf - 1 down to 2
  for (let u = firstLeaf - 1; u >= 2; u--) {
    if (timedOut) break;
    const uDepth = getNodeDepth(u);
    const height = depth - uDepth;
    const pNode = u >>> 1;
    const weightTopHere = isChildFirst && u <= 3;
    const memoKey = weightTopHere
      ? `TOP|${height}|${sigId[u]}|${domId[pNode]}`
      : `${height}|${sigId[u]}|${domId[pNode]}`;
    const cached = dpMemo.get(memoKey);
    if (cached !== undefined) {
      dpByNode[u] = cached;
      continue;
    }

    const useFloat64 = weightTopHere || (isMin151 && height >= 2);
    const scores: ScoreArray = useFloat64
      ? new Float64Array(nn).fill(-1)
      : new Int32Array(nn).fill(-1);
    const bestYL = new Int16Array(nn).fill(-1);
    const bestYR = new Int16Array(nn).fill(-1);
    const pDom = domIds[pNode];
    const xDom = domIds[u];
    const lNode = u * 2;
    const rNode = lNode + 1;
    const lDom = domIds[lNode];
    const rDom = domIds[rNode];

    let top5Ids: Int16Array | null = null;
    let top5Scores: Int16Array | null = null;
    let top5Len: Uint8Array | null = null;

    if (height === 1) {
      const sameLR = domId[lNode] === domId[rNode];
      if (sameLR) {
        if (!allowDuplicates && depth >= 3) {
          top5Ids = new Int16Array(nn * LEAF_TOP_K).fill(-1);
          top5Scores = new Int16Array(nn * LEAF_TOP_K);
          top5Len = new Uint8Array(nn);
        }
        const lLen = lDom.length;
        // Tiny fixed-size insertion buffer for top 5
        const tIds = new Int32Array(LEAF_TOP_K);
        const tSc = new Int32Array(LEAF_TOP_K);

        for (let pi = 0; pi < pDom.length; pi++) {
          const p = pDom[pi];
          const pRow = p * n;
          for (let xi = 0; xi < xDom.length; xi++) {
            const x = xDom[xi];
            if (x === p) continue;
            const { arr: c3Arr, off: c3Off } = get3dRowOffset(p, x);
            const rbRow = rb !== null ? x * n : -1;

            if (top5Ids !== null) {
              let kCount = 0;
              for (let k = 0; k < lLen; k++) {
                const y = lDom[k];
                if (y === p || y === x) continue;
                const s = c3Arr[c3Off + y] + (rb !== null ? rb[rbRow + y] : 0);
                if (kCount < LEAF_TOP_K) {
                  let pos = kCount++;
                  while (pos > 0 && tSc[pos - 1] < s) {
                    tSc[pos] = tSc[pos - 1];
                    tIds[pos] = tIds[pos - 1];
                    pos--;
                  }
                  tSc[pos] = s;
                  tIds[pos] = y;
                } else if (s > tSc[LEAF_TOP_K - 1]) {
                  let pos = LEAF_TOP_K - 1;
                  while (pos > 0 && tSc[pos - 1] < s) {
                    tSc[pos] = tSc[pos - 1];
                    tIds[pos] = tIds[pos - 1];
                    pos--;
                  }
                  tSc[pos] = s;
                  tIds[pos] = y;
                }
              }
              const cellIdx = pRow + x;
              top5Len![cellIdx] = kCount;
              const baseOff = cellIdx * LEAF_TOP_K;
              for (let m = 0; m < kCount; m++) {
                top5Ids[baseOff + m] = tIds[m];
                top5Scores![baseOff + m] = tSc[m];
              }
              if (kCount >= 2) {
                scores[cellIdx] = tSc[0] + tSc[1];
                bestYL[cellIdx] = tIds[0];
                bestYR[cellIdx] = tIds[1];
              }
            } else {
              let best1 = -1;
              let best1Id = -1;
              let best2 = -1;
              let best2Id = -1;
              for (let k = 0; k < lLen; k++) {
                const y = lDom[k];
                if (y === p || y === x) continue;
                const s = c3Arr[c3Off + y] + (rb !== null ? rb[rbRow + y] : 0);
                if (s >= best1) {
                  best2 = best1;
                  best2Id = best1Id;
                  best1 = s;
                  best1Id = y;
                } else if (s > best2) {
                  best2 = s;
                  best2Id = y;
                }
              }
              if (best2 >= 0) {
                const cellIdx = pRow + x;
                scores[cellIdx] = best1 + best2;
                bestYL[cellIdx] = best1Id;
                bestYR[cellIdx] = best2Id;
              }
            }
          }
        }
      } else {
        const lLen = lDom.length;
        const rLen = rDom.length;
        for (let pi = 0; pi < pDom.length; pi++) {
          const p = pDom[pi];
          const pRow = p * n;
          for (let xi = 0; xi < xDom.length; xi++) {
            const x = xDom[xi];
            if (x === p) continue;
            const { arr: c3Arr, off: c3Off } = get3dRowOffset(p, x);
            const rbRow = rb !== null ? x * n : -1;

            let l1s = -1;
            let l1id = -1;
            let l2s = -1;
            let l2id = -1;
            for (let k = 0; k < lLen; k++) {
              const y = lDom[k];
              if (y === p || y === x) continue;
              const s = c3Arr[c3Off + y] + (rb !== null ? rb[rbRow + y] : 0);
              if (s > l1s) {
                l2s = l1s;
                l2id = l1id;
                l1s = s;
                l1id = y;
              } else if (s > l2s) {
                l2s = s;
                l2id = y;
              }
            }
            if (l1s < 0) continue;

            let r1s = -1;
            let r1id = -1;
            let r2s = -1;
            let r2id = -1;
            for (let k = 0; k < rLen; k++) {
              const y = rDom[k];
              if (y === p || y === x) continue;
              const s = c3Arr[c3Off + y] + (rb !== null ? rb[rbRow + y] : 0);
              if (s > r1s) {
                r2s = r1s;
                r2id = r1id;
                r1s = s;
                r1id = y;
              } else if (s > r2s) {
                r2s = s;
                r2id = y;
              }
            }
            if (r1s < 0) continue;

            const cellIdx = pRow + x;
            if (l1id !== r1id) {
              scores[cellIdx] = l1s + r1s;
              bestYL[cellIdx] = l1id;
              bestYR[cellIdx] = r1id;
            } else {
              let best = -1;
              let byL = -1;
              let byR = -1;
              if (r2s >= 0) {
                best = l1s + r2s;
                byL = l1id;
                byR = r2id;
              }
              if (l2s >= 0 && l2s + r1s > best) {
                best = l2s + r1s;
                byL = l2id;
                byR = r1id;
              }
              scores[cellIdx] = best;
              bestYL[cellIdx] = byL;
              bestYR[cellIdx] = byR;
            }
          }
        }
      }
    } else {
      // Inductive step (height >= 2): 2-pass exact branch-and-bound with 7-node uniqueness
      const lData = dpByNode[lNode]!;
      const rData = dpByNode[rNode]!;
      const dpL = lData.scores;
      const dpR = rData.scores;
      const mtL = isMin151 ? maxTopByNode[lNode] : null;
      const mtR = isMin151 ? maxTopByNode[rNode] : null;
      const lArr: InternalLeftItem[] = [];
      const rArr: SingleItem[] = [];

      for (let xi = 0; xi < xDom.length; xi++) {
        if ((xi & 7) === 0 && performance.now() - startTime > timeLimitMs) {
          timedOut = true;
          break;
        }
        const x = xDom[xi];
        const xRow = x * n;

        let validLCount = 0;
        for (let k = 0; k < lDom.length; k++) {
          const y = lDom[k];
          if (y === x) continue;
          const sub = dpL[xRow + y];
          if (sub < 0) continue;
          scratchLY[validLCount] = y;
          scratchBaseL[validLCount] = weightTopHere
            ? s2d[xRow + y] + sub
            : wTable[xRow + y] + sub;
          validLCount++;
        }
        if (validLCount === 0) continue;

        let validRCount = 0;
        let maxRContrib = 0;
        for (let k = 0; k < rDom.length; k++) {
          const y = rDom[k];
          if (y === x) continue;
          const sub = dpR[xRow + y];
          if (sub < 0) continue;
          scratchRY[validRCount] = y;
          scratchBaseR[validRCount] = weightTopHere
            ? s2d[xRow + y] + sub
            : wTable[xRow + y] + sub;
          if (isMin151) {
            const rc = s2d[xRow + y] + (mtR !== null ? mtR[xRow + y] : sub);
            if (rc > maxRContrib) maxRContrib = rc;
          }
          validRCount++;
        }
        if (validRCount === 0) continue;

        if (isMin151) {
          for (let k = 0; k < validLCount; k++) {
            const y = scratchLY[k];
            const lc = s2d[xRow + y] + (mtL !== null ? mtL[xRow + y] : dpL[xRow + y]);
            scratchMaxBonusL[k] = mode3Bonus(lc + maxW[y] + maxRContrib);
          }
        }

        for (let pi = 0; pi < pDom.length; pi++) {
          const p = pDom[pi];
          if (p === x) continue;
          const { arr: c3Arr, off: c3Off } = get3dRowOffset(p, x);

          lArr.length = 0;
          for (let k = 0; k < validLCount; k++) {
            const y = scratchLY[k];
            if (y === p) continue;
            const score = weightTopHere
              ? scratchBaseL[k] + W_TOP * (c3Arr[c3Off + y] + (rb !== null ? rb[xRow + y] : 0))
              : scratchBaseL[k] + c3Arr[c3Off + y];
            const maxB = isMin151 ? scratchMaxBonusL[k] : 0;
            lArr.push({
              id: y,
              score,
              ub: score + maxW[y] + maxB,
              maxBonus: maxB,
            });
          }
          if (lArr.length === 0) continue;

          rArr.length = 0;
          for (let k = 0; k < validRCount; k++) {
            const y = scratchRY[k];
            if (y === p) continue;
            const score = weightTopHere
              ? scratchBaseR[k] + W_TOP * (c3Arr[c3Off + y] + (rb !== null ? rb[xRow + y] : 0))
              : scratchBaseR[k] + c3Arr[c3Off + y];
            rArr.push({ id: y, score });
          }
          if (rArr.length === 0) continue;

          lArr.sort((a, b) => b.ub - a.ub);
          rArr.sort((a, b) => b.score - a.score);

          const rTop = rArr[0].score;

          // Pass 1: Pure arithmetic exact max upper bound (zero combine calls)
          let maxUB = -1;
          let ubYL = -1;
          let ubYR = -1;
          let ubBonus = 0;
          for (let i = 0; i < lArr.length; i++) {
            const li = lArr[i];
            if (li.ub + rTop <= maxUB) break;
            const yL = li.id;
            const lScore = li.score;
            const lMaxW = maxW[yL];
            const lMaxBonus = li.maxBonus ?? 0;
            const wRow = yL * n;
            const s2L = isMin151 ? s2d[xRow + yL] : 0;
            const tL = isMin151 ? (mtL !== null ? mtL[xRow + yL] : dpL[xRow + yL]) : 0;
            for (let j = 0; j < rArr.length; j++) {
              const rj = rArr[j];
              if (lScore + rj.score + lMaxW + lMaxBonus <= maxUB) break;
              const yR = rj.id;
              if (yL === yR) continue;
              const bUb = isMin151
                ? mode3Bonus(s2L + s2d[xRow + yR] + wTable[wRow + yR] + tL + (mtR !== null ? mtR[xRow + yR] : dpR[xRow + yR]))
                : 0;
              const cand = lScore + rj.score + wTable[wRow + yR] + bUb;
              if (cand > maxUB) {
                maxUB = cand;
                ubYL = yL;
                ubYR = yR;
                ubBonus = bUb;
              }
            }
          }
          if (maxUB < 0) continue;

          const cellIdx = p * n + x;
          if (allowDuplicates && (!isMin151 || height <= 2)) {
            scores[cellIdx] = maxUB;
            bestYL[cellIdx] = ubYL;
            bestYR[cellIdx] = ubYR;
            continue;
          }

          // Seed exact best from the UB-maximizing pair (ubYL, ubYR)
          let best = -1;
          let winYL = -1;
          let winYR = -1;
          const seedH = getCombineTop0Score(u, lData, rData, x, ubYL, ubYR);
          if (seedH >= 0) {
            best = maxUB - ubBonus - dpL[xRow + ubYL] - dpR[xRow + ubYR] + seedH;
            winYL = ubYL;
            winYR = ubYR;
          }

          // If zero collision & max bonus at the UB maximum, it is IMMEDIATELY proven globally optimal!
          if (best === maxUB) {
            scores[cellIdx] = best;
            bestYL[cellIdx] = winYL;
            bestYR[cellIdx] = winYR;
            continue;
          }

          // Pass 2: Verify only the tiny set of pairs whose UB strictly beats `best`
          for (let i = 0; i < lArr.length; i++) {
            const li = lArr[i];
            if (li.ub + rTop <= best) break;
            const yL = li.id;
            const lScore = li.score;
            const lMaxW = maxW[yL];
            const lMaxBonus = li.maxBonus ?? 0;
            const wRow = yL * n;
            const subL = dpL[xRow + yL];
            const s2L = isMin151 ? s2d[xRow + yL] : 0;
            const tL = isMin151 ? (mtL !== null ? mtL[xRow + yL] : subL) : 0;

            for (let j = 0; j < rArr.length; j++) {
              const rj = rArr[j];
              if (lScore + rj.score + lMaxW + lMaxBonus <= best) break;
              const yR = rj.id;
              if (yL === yR || (yL === ubYL && yR === ubYR)) continue;
              const bUb = isMin151
                ? mode3Bonus(s2L + s2d[xRow + yR] + wTable[wRow + yR] + tL + (mtR !== null ? mtR[xRow + yR] : dpR[xRow + yR]))
                : 0;
              const ub = lScore + rj.score + wTable[wRow + yR] + bUb;
              if (ub <= best) continue;

              const exactH = getCombineTop0Score(u, lData, rData, x, yL, yR);
              if (exactH >= 0) {
                const exactCand = ub - bUb - subL - dpR[xRow + yR] + exactH;
                if (exactCand > best) {
                  best = exactCand;
                  winYL = yL;
                  winYR = yR;
                }
              }
            }
          }
          scores[cellIdx] = best;
          bestYL[cellIdx] = winYL;
          bestYR[cellIdx] = winYR;
        }
      }
    }

    const levelData: DpLevelData = {
      scores,
      bestYL,
      bestYR,
      top5Ids,
      top5Scores,
      top5Len,
    };
    dpMemo.set(memoKey, levelData);
    dpByNode[u] = levelData;
  }

  if (timedOut) {
    return [];
  }

  // Root level (node 1 = v1Id)
  const dp2 = dpByNode[2]!.scores;
  const dp3 = dpByNode[3]!.scores;
  const v2Dom = domIds[2];
  const v3Dom = domIds[3];
  const rootSymmetric = isNodeSymmetric[1] === 1;
  const v1Row = v1Id * n;

  interface RootOrientation {
    readonly i2: number;
    readonly i3: number;
    readonly base: number;
    readonly ub: number;
  }
  interface RootPairGroup {
    ub: number;
    o0: RootOrientation;
    o1: RootOrientation | null;
  }

  const groups: RootPairGroup[] = [];
  const rootMt2 = isMin151 ? maxTopByNode[2] : null;
  const rootMt3 = isMin151 ? maxTopByNode[3] : null;
  if (rootSymmetric) {
    for (let idx2 = 0; idx2 < v2Dom.length; idx2++) {
      const i2 = v2Dom[idx2];
      if (i2 === v1Id) continue;
      const d2 = dp2[v1Row + i2];
      if (d2 < 0) continue;
      const r2 = ranks[i2];
      const b2 = s2d[v1Row + i2];
      const t2 = isMin151 ? (rootMt2 !== null ? rootMt2[v1Row + i2] : d2) : 0;
      const i2Row = i2 * n;

      for (let idx3 = 0; idx3 < v3Dom.length; idx3++) {
        const i3 = v3Dom[idx3];
        if (i3 === v1Id || r2 >= ranks[i3]) continue;
        const d3 = dp3[v1Row + i3];
        if (d3 < 0) continue;
        const rawBase = b2 + s2d[v1Row + i3] + wTable[i2Row + i3];
        const base = isChildFirst ? W_TOP * rawBase : rawBase;
        const bonusUb = isMin151
          ? mode3Bonus(rawBase + t2 + (rootMt3 !== null ? rootMt3[v1Row + i3] : d3))
          : 0;
        const ub = base + d2 + d3 + bonusUb;
        groups.push({ ub, o0: { i2, i3, base, ub }, o1: null });
      }
    }
  } else {
    const groupByPair = new Map<number, RootPairGroup>();
    for (let idx2 = 0; idx2 < v2Dom.length; idx2++) {
      const i2 = v2Dom[idx2];
      if (i2 === v1Id) continue;
      const d2 = dp2[v1Row + i2];
      if (d2 < 0) continue;
      const b2 = s2d[v1Row + i2];
      const t2 = isMin151 ? (rootMt2 !== null ? rootMt2[v1Row + i2] : d2) : 0;
      const i2Row = i2 * n;

      for (let idx3 = 0; idx3 < v3Dom.length; idx3++) {
        const i3 = v3Dom[idx3];
        if (i3 === v1Id || i2 === i3) continue;
        const d3 = dp3[v1Row + i3];
        if (d3 < 0) continue;
        const rawBase = b2 + s2d[v1Row + i3] + wTable[i2Row + i3];
        const base = isChildFirst ? W_TOP * rawBase : rawBase;
        const bonusUb = isMin151
          ? mode3Bonus(rawBase + t2 + (rootMt3 !== null ? rootMt3[v1Row + i3] : d3))
          : 0;
        const ub = base + d2 + d3 + bonusUb;
        const orient: RootOrientation = { i2, i3, base, ub };

        const loP = i2 < i3 ? i2 : i3;
        const hiP = i2 < i3 ? i3 : i2;
        const pairKey = (loP << 16) | hiP;
        const existing = groupByPair.get(pairKey);
        if (!existing) {
          const grp: RootPairGroup = { ub, o0: orient, o1: null };
          groupByPair.set(pairKey, grp);
          groups.push(grp);
        } else {
          if (ub > existing.ub) existing.ub = ub;
          if (ranks[orient.i2] < ranks[existing.o0.i2]) {
            existing.o1 = existing.o0;
            existing.o0 = orient;
          } else {
            existing.o1 = orient;
          }
        }
      }
    }
  }

  groups.sort((a, b) => b.ub - a.ub);

  const results = new MinHeap<RankedSearchResult>(compareRankedResultsAsc);
  let minScoreInK = -1;
  const scratchAssign = new Int16Array(nodeCount + 1);

  interface RootHeapItem {
    readonly score: number;
    readonly orientIdx: number;
    readonly orient: RootOrientation;
    readonly combine: SubtreeCombineStream | null;
    readonly idx: number;
    readonly dL: SubtreeDeriv;
    readonly dR: SubtreeDeriv;
  }

  const expandDeeperVariants = safeMaxPerParent !== 1 && depth >= 3;

  for (let gIdx = 0; gIdx < groups.length; gIdx++) {
    const grp = groups[gIdx];
    if (results.size >= safeMaxResults && grp.ub <= minScoreInK) {
      break;
    }
    if ((gIdx & 63) === 0 && performance.now() - startTime > timeLimitMs) {
      break;
    }

    const rHeap = new MinHeap<RootHeapItem>((a, b) =>
      a.score !== b.score ? b.score - a.score : a.orientIdx - b.orientIdx,
    );

    const pushOrient = (orient: RootOrientation, orientIdx: number): void => {
      if (results.size >= safeMaxResults && orient.ub <= minScoreInK) return;
      const combine = getPairCombineStream(1, v1Id, orient.i2, orient.i3);
      const c0 = combine.get(0);
      if (c0 !== undefined) {
        const total = orient.base + c0.score;
        if (results.size < safeMaxResults || total > minScoreInK) {
          rHeap.push({
            score: total,
            orientIdx,
            orient,
            combine,
            idx: 0,
            dL: c0.dL,
            dR: c0.dR,
          });
        }
      }
    };

    pushOrient(grp.o0, 0);
    if (grp.o1 !== null) {
      pushOrient(grp.o1, 1);
    }

    let pairCount = 0;
    const needDedup = !allNodesSymmetric || grp.o1 !== null || expandDeeperVariants;
    const seenTrees = needDedup ? new Set<string>() : null;

    while (rHeap.size > 0) {
      const top = rHeap.pop()!;
      if (results.size >= safeMaxResults && top.score <= minScoreInK) {
        break;
      }

      if (top.combine !== null) {
        const nextIdx = top.idx + 1;
        const cNext = top.combine.get(nextIdx);
        if (cNext !== undefined) {
          const nextTotal = top.orient.base + cNext.score;
          if (results.size < safeMaxResults || nextTotal > minScoreInK) {
            rHeap.push({
              score: nextTotal,
              orientIdx: top.orientIdx,
              orient: top.orient,
              combine: top.combine,
              idx: nextIdx,
              dL: cNext.dL,
              dR: cNext.dR,
            });
          }
        }
      }

      if (expandDeeperVariants) {
        for (const nextDL of getSameTopSuccessors(top.dL)) {
          const nextTotal = top.score - top.dL.score + nextDL.score;
          if (results.size < safeMaxResults || nextTotal > minScoreInK) {
            rHeap.push({
              score: nextTotal,
              orientIdx: top.orientIdx,
              orient: top.orient,
              combine: null,
              idx: -1,
              dL: nextDL,
              dR: top.dR,
            });
          }
        }
        for (const nextDR of getSameTopSuccessors(top.dR)) {
          const nextTotal = top.score - top.dR.score + nextDR.score;
          if (results.size < safeMaxResults || nextTotal > minScoreInK) {
            rHeap.push({
              score: nextTotal,
              orientIdx: top.orientIdx,
              orient: top.orient,
              combine: null,
              idx: -1,
              dL: top.dL,
              dR: nextDR,
            });
          }
        }
      }

      scratchAssign[1] = v1Id;
      scratchAssign[2] = top.orient.i2;
      scratchAssign[3] = top.orient.i3;
      fillAssignmentFromDeriv(scratchAssign, 2, top.dL);
      fillAssignmentFromDeriv(scratchAssign, 3, top.dR);

      if (seenTrees !== null) {
        const key = canonicalTreeKey(scratchAssign, 1, firstLeaf, ranks);
        if (seenTrees.has(key)) continue;
        seenTrees.add(key);
      }

      const assignment = new Array<string>(nodeCount);
      for (let k = 1; k <= nodeCount; k++) {
        assignment[k - 1] = chars[scratchAssign[k]];
      }
      const realScore =
        objective === "total" ? top.score : computeRealTreeTotal(scratchAssign);

      let isAdded = false;
      if (results.size < safeMaxResults) {
        results.push({ sortKey: top.score, score: realScore, assignment });
        isAdded = true;
      } else if (top.score > minScoreInK) {
        results.replace({ sortKey: top.score, score: realScore, assignment });
        minScoreInK = results.peek()!.sortKey;
        isAdded = true;
      }
      if (results.size >= safeMaxResults) {
        minScoreInK = results.peek()!.sortKey;
      }
      if (isAdded) {
        pairCount++;
        if (safeMaxPerParent !== null && pairCount >= safeMaxPerParent) {
          break;
        }
      }
    }
  }

  const finalList = results.toArray();
  finalList.sort((a, b) => compareRankedResultsAsc(b, a));
  return finalList.map((item) => ({ score: item.score, assignment: item.assignment }));
}
