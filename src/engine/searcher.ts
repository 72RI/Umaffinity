/**
 * Umaffinity Compatibility Calculation & Exact Best-First Tree Puzzle Search Engine.
 * Faithful, high-speed TypeScript port of Python 3.15 core/searcher.py.
 */

import {
  buildCompactBitMasks,
  compareCodePoint,
  popcnt32,
  scoreIntersectionPair,
  scoreMaskWords,
  type CompactBitMaskSet,
  type WeightDeltaMask,
} from "./bitset";
import { solveDeepTreePuzzle } from "./deepSearcher";
import { MinHeap, TripletMinHeap } from "./heap";
import { parseSourceKt } from "./parser";
import {
  extractSubtreeAssignment,
  getDepthFromNodeCount,
  getNodeDepth,
  getSubtreeCountForDepth,
  normalizeTreeDepth,
} from "./puzzle";
import type {
  AssignmentTuple,
  DeepScoreBreakdown,
  G1RaceMap,
  RacePairDetail,
  ScoreBreakdown,
  SearchPuzzlePathOptions,
  SearchResult,
  SlotNodeId,
  SolveTreeOptions,
  SubtreeBreakdownEntry,
  TreeNodeId,
} from "./types";

interface BranchCandidate {
  readonly g1: number;
  readonly g2: number;
  readonly score: number;
}

interface CandidateBranch {
  readonly maxScore: number;
  get(idx: number): BranchCandidate | undefined;
}

interface SingleScore {
  readonly score: number;
  readonly id: number;
}

class LazySameDomainBranch implements CandidateBranch {
  readonly maxScore: number;
  private readonly singleScores: readonly SingleScore[];
  private readonly n: number;
  private readonly ranks: Int32Array;
  private readonly cache: BranchCandidate[] = [];
  private readonly heap = new TripletMinHeap();

  constructor(singleScores: readonly SingleScore[], ranks: Int32Array) {
    this.singleScores = singleScores;
    this.n = singleScores.length;
    this.ranks = ranks;
    if (this.n >= 2) {
      const sum = singleScores[0].score + singleScores[1].score;
      this.maxScore = sum;
      this.heap.push(-sum, 0, 1);
    } else {
      this.maxScore = 0;
    }
  }

  get(idx: number): BranchCandidate | undefined {
    const cache = this.cache;
    if (idx < cache.length) {
      return cache[idx];
    }
    const heap = this.heap;
    const ss = this.singleScores;
    const n = this.n;
    const ranks = this.ranks;

    while (cache.length <= idx) {
      if (!heap.pop()) {
        return undefined;
      }
      const score = -heap.outKey;
      const i = heap.outA;
      const j = heap.outB;
      const g1 = ss[i].id;
      const g2 = ss[j].id;

      if (ranks[g1] <= ranks[g2]) {
        cache.push({ g1, g2, score });
      } else {
        cache.push({ g1: g2, g2: g1, score });
      }

      const nj = j + 1;
      if (nj < n) {
        heap.push(-(ss[i].score + ss[nj].score), i, nj);
      }
      if (j === i + 1) {
        const ni = i + 1;
        const ni2 = ni + 1;
        if (ni2 < n) {
          heap.push(-(ss[ni].score + ss[ni2].score), ni, ni2);
        }
      }
    }
    return cache[idx];
  }
}

class LazyDiffDomainBranch implements CandidateBranch {
  readonly maxScore: number;
  private readonly s1: readonly SingleScore[];
  private readonly s2: readonly SingleScore[];
  private readonly n1: number;
  private readonly n2: number;
  private readonly ranks: Int32Array;
  private readonly cache: BranchCandidate[] = [];
  private readonly heap = new TripletMinHeap();
  private readonly seen = new Set<number>();

  constructor(
    s1: readonly SingleScore[],
    s2: readonly SingleScore[],
    ranks: Int32Array,
  ) {
    this.s1 = s1;
    this.s2 = s2;
    this.n1 = s1.length;
    this.n2 = s2.length;
    this.ranks = ranks;

    if (this.n1 > 0 && this.n2 > 0) {
      this.heap.push(-(s1[0].score + s2[0].score), 0, 0);
      const first = this.get(0);
      this.maxScore = first ? first.score : 0;
    } else {
      this.maxScore = 0;
    }
  }

  get(idx: number): BranchCandidate | undefined {
    const cache = this.cache;
    if (idx < cache.length) {
      return cache[idx];
    }
    const heap = this.heap;
    const s1 = this.s1;
    const s2 = this.s2;
    const n1 = this.n1;
    const n2 = this.n2;
    const seen = this.seen;
    const ranks = this.ranks;

    while (cache.length <= idx) {
      if (!heap.pop()) {
        return undefined;
      }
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

      const g1 = s1[i].id;
      const g2 = s2[j].id;
      if (g1 === g2) {
        continue;
      }
      const lo = ranks[g1] <= ranks[g2] ? g1 : g2;
      const hi = ranks[g1] <= ranks[g2] ? g2 : g1;
      const pairKey = (lo << 16) | hi;
      if (seen.has(pairKey)) {
        continue;
      }
      seen.add(pairKey);
      // Preserve slot orientation (g1 from dom1, g2 from dom2) while deduplicating unordered pairs
      cache.push({ g1, g2, score });
    }
    return cache[idx];
  }
}

class StaticBranch implements CandidateBranch {
  readonly maxScore: number;
  private readonly cache: readonly BranchCandidate[];

  constructor(items: readonly BranchCandidate[]) {
    this.cache = items;
    this.maxScore = items.length > 0 ? items[0].score : 0;
  }

  get(idx: number): BranchCandidate | undefined {
    return idx < this.cache.length ? this.cache[idx] : undefined;
  }
}

function compareResultsAsc(a: SearchResult, b: SearchResult): number {
  if (a.score !== b.score) {
    return a.score - b.score;
  }
  const aa = a.assignment;
  const ba = b.assignment;
  for (let i = 0; i < 7; i++) {
    const cmp = compareCodePoint(aa[i], ba[i]);
    if (cmp !== 0) return cmp;
  }
  return 0;
}

function arraysEqual(a: readonly number[], b: readonly number[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function stringArraysEqual(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const MAX_3D_LRU_ENTRIES = 8;

const G1_GRADE_SUFFIX_PATTERN = /（(?:クラシック|シニア)級）$/;

/**
 * Normalize a G1 race name for bonus calculation by stripping Classic/Senior grade suffixes.
 * In Uma Musume, Classic & Senior editions of the same G1 race count as one shared race (no double counting,
 * and cross-grade wins of the same race match for +3 bonus).
 */
export function normalizeG1RaceName(raceName: string): string {
  return raceName.trim().replace(G1_GRADE_SUFFIX_PATTERN, "");
}

export class CompatibilitySearcher {
  characterData: Map<string, Set<string>> = new Map();
  elementScores: Map<string, number> = new Map();
  characters: string[] = [];
  charToIndex: Map<string, number> = new Map();
  excludedChars: Set<string> = new Set();
  activeExcludeProfile: string | null = null;
  useRaceBonus = false;

  private charRanks: Int32Array = new Int32Array(0);
  private singleCharScores: Map<string, number> = new Map();
  private masks2!: CompactBitMaskSet;
  private masks3!: CompactBitMaskSet;
  /** Flat n*n Uint16Array for 2-character compatibility scores */
  private score2dTable: Uint16Array = new Uint16Array(0);
  /** Small LRU cache of v1Id -> flat n*n Uint16Array 3-character compatibility scores */
  private v13dCache: Map<number, Uint16Array> = new Map();
  /** Lazy flat n*n*n Uint16Array for full 3-character scores (built on-demand for depth >= 3) */
  private full3dTable: Uint16Array | null = null;
  /** Effective G1 race map (character -> set of G1 race names) */
  private g1RaceMap: Map<string, Set<string>> = new Map();
  /** Flat n*n Uint16Array for common G1 race bonus (+3 per common race) */
  private raceBonusTable: Uint16Array = new Uint16Array(0);
  private raceTableBuilt = false;

  constructor(sourceContent: string, g1Races?: G1RaceMap) {
    if (g1Races) {
      this.setG1RaceMap(g1Races);
    }
    this.loadFromSource(sourceContent);
  }

  /**
   * Reload engine from new Source.kt text.
   * Preserves valid excluded characters and invalidates computed caches.
   */
  loadFromSource(sourceContent: string): void {
    const parsed = parseSourceKt(sourceContent);
    this.characterData = parsed.characterData;
    this.elementScores = parsed.elementScores;
    this.characters = parsed.characters;

    this.charToIndex = new Map();
    for (let i = 0; i < this.characters.length; i++) {
      this.charToIndex.set(this.characters[i], i);
    }

    // Unicode code-point rank matching Python's sorted(self.characters)
    const sortedNames = this.characters.slice().sort(compareCodePoint);
    const rankMap = new Map<string, number>();
    for (let r = 0; r < sortedNames.length; r++) {
      rankMap.set(sortedNames[r], r);
    }
    this.charRanks = new Int32Array(this.characters.length);
    for (let i = 0; i < this.characters.length; i++) {
      this.charRanks[i] = rankMap.get(this.characters[i])!;
    }

    // Single-character total element score
    this.singleCharScores = new Map();
    for (const [name, elems] of this.characterData) {
      let sum = 0;
      for (const e of elems) {
        sum += this.elementScores.get(e) ?? 1;
      }
      this.singleCharScores.set(name, sum);
    }

    // Element frequency map
    const freq = new Map<string, number>();
    for (const elems of this.characterData.values()) {
      for (const e of elems) {
        freq.set(e, (freq.get(e) ?? 0) + 1);
      }
    }

    this.masks2 = buildCompactBitMasks(
      this.characters,
      this.characterData,
      this.elementScores,
      freq,
      2,
    );
    this.masks3 = buildCompactBitMasks(
      this.characters,
      this.characterData,
      this.elementScores,
      freq,
      3,
    );

    this.build2dScoreTable();
    this.v13dCache.clear();
    this.full3dTable = null;
    this.raceTableBuilt = false;

    // Re-filter excluded chars against updated roster
    if (this.excludedChars.size > 0) {
      const nextExcluded = new Set<string>();
      for (const c of this.excludedChars) {
        if (this.charToIndex.has(c)) {
          nextExcluded.add(c);
        }
      }
      this.excludedChars = nextExcluded;
    }
  }

  setUseRaceBonus(enabled: boolean): void {
    this.useRaceBonus = enabled;
  }

  setG1RaceMap(g1Races: G1RaceMap): void {
    this.g1RaceMap = new Map();
    for (const [chara, races] of Object.entries(g1Races)) {
      const normalized = new Set<string>();
      for (const r of races) {
        const clean = normalizeG1RaceName(r);
        if (clean) normalized.add(clean);
      }
      this.g1RaceMap.set(chara, normalized);
    }
    this.raceTableBuilt = false;
  }

  setExcludedCharacters(
    excluded: Iterable<string>,
    profileName: string | null = null,
  ): void {
    const next = new Set<string>();
    for (const raw of excluded) {
      const s = raw.trim();
      if (this.charToIndex.has(s)) {
        next.add(s);
      }
    }
    this.excludedChars = next;
    this.activeExcludeProfile = profileName;
  }

  clearExcludedCharacters(): void {
    this.excludedChars.clear();
    this.activeExcludeProfile = null;
  }

  getAvailableCharacters(): string[] {
    if (this.excludedChars.size === 0) {
      return this.characters.slice();
    }
    return this.characters.filter((c) => !this.excludedChars.has(c));
  }

  private build2dScoreTable(): void {
    const n = this.characters.length;
    const table = new Uint16Array(n * n);
    const { masks, nonZero, wordsPerMask, deltas } = this.masks2;

    for (let i = 0; i < n; i++) {
      if (nonZero[i] === 0) continue;
      const offI = i * wordsPerMask;
      const rowI = i * n;
      for (let j = i + 1; j < n; j++) {
        if (nonZero[j] === 0) continue;
        const s = scoreIntersectionPair(
          masks,
          offI,
          j * wordsPerMask,
          wordsPerMask,
          deltas,
        );
        if (s > 0) {
          table[rowI + j] = s;
          table[j * n + i] = s;
        }
      }
    }
    this.score2dTable = table;
  }

  private ensureRaceBonusTable(): void {
    if (this.raceTableBuilt) return;
    const n = this.characters.length;
    const table = new Uint16Array(n * n);

    // Assign compact bit index to each unique G1 race
    const raceToBit = new Map<string, number>();
    for (let i = 0; i < n; i++) {
      const races = this.g1RaceMap.get(this.characters[i]);
      if (!races) continue;
      for (const r of races) {
        if (!raceToBit.has(r)) {
          raceToBit.set(r, raceToBit.size);
        }
      }
    }

    const totalRaces = raceToBit.size;
    if (totalRaces === 0) {
      this.raceBonusTable = table;
      this.raceTableBuilt = true;
      return;
    }

    if (totalRaces <= 32) {
      // Ultra-fast single 32-bit word path (normalized Uma Musume G1 count is 30)
      const masks = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        const races = this.g1RaceMap.get(this.characters[i]);
        if (!races) continue;
        let m = 0;
        for (const r of races) {
          m |= 1 << raceToBit.get(r)!;
        }
        masks[i] = m >>> 0;
      }

      for (let i = 0; i < n; i++) {
        const mi = masks[i];
        if (mi === 0) continue;
        const rowI = i * n;
        for (let j = i + 1; j < n; j++) {
          const common = mi & masks[j];
          if (common !== 0) {
            const bonus = popcnt32(common) * 3;
            table[rowI + j] = bonus;
            table[j * n + i] = bonus;
          }
        }
      }
    } else if (totalRaces <= 64) {
      // Fast 2-word path for 33..64 races
      const lo = new Uint32Array(n);
      const hi = new Uint32Array(n);
      for (let i = 0; i < n; i++) {
        const races = this.g1RaceMap.get(this.characters[i]);
        if (!races) continue;
        let mLo = 0;
        let mHi = 0;
        for (const r of races) {
          const bit = raceToBit.get(r)!;
          if (bit < 32) {
            mLo |= 1 << bit;
          } else {
            mHi |= 1 << (bit - 32);
          }
        }
        lo[i] = mLo >>> 0;
        hi[i] = mHi >>> 0;
      }

      for (let i = 0; i < n; i++) {
        const li = lo[i];
        const hiI = hi[i];
        if (li === 0 && hiI === 0) continue;
        const rowI = i * n;
        for (let j = i + 1; j < n; j++) {
          const cLo = li & lo[j];
          const cHi = hiI & hi[j];
          if (cLo !== 0 || cHi !== 0) {
            const bonus = (popcnt32(cLo) + popcnt32(cHi)) * 3;
            table[rowI + j] = bonus;
            table[j * n + i] = bonus;
          }
        }
      }
    } else {
      // General path if custom G1 races ever exceed 64
      const wpm = Math.ceil(totalRaces / 32);
      const rmasks = new Uint32Array(n * wpm);
      const hasRace = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        const races = this.g1RaceMap.get(this.characters[i]);
        if (!races || races.size === 0) continue;
        const off = i * wpm;
        hasRace[i] = 1;
        for (const r of races) {
          const bit = raceToBit.get(r)!;
          rmasks[off + (bit >>> 5)] |= 1 << (bit & 31);
        }
      }

      for (let i = 0; i < n; i++) {
        if (hasRace[i] === 0) continue;
        const offI = i * wpm;
        const rowI = i * n;
        for (let j = i + 1; j < n; j++) {
          if (hasRace[j] === 0) continue;
          const offJ = j * wpm;
          let count = 0;
          for (let w = 0; w < wpm; w++) {
            const c = rmasks[offI + w] & rmasks[offJ + w];
            if (c !== 0) count += popcnt32(c);
          }
          if (count > 0) {
            const bonus = count * 3;
            table[rowI + j] = bonus;
            table[j * n + i] = bonus;
          }
        }
      }
    }

    this.raceBonusTable = table;
    this.raceTableBuilt = true;
  }

  getRaceBonus(c1: string, c2: string): number {
    if (!this.useRaceBonus) return 0;
    this.ensureRaceBonusTable();
    const i1 = this.charToIndex.get(c1);
    const i2 = this.charToIndex.get(c2);
    if (i1 !== undefined && i2 !== undefined) {
      return this.raceBonusTable[i1 * this.characters.length + i2];
    }
    return this.getCommonRaces(c1, c2).length * 3;
  }

  getCommonRaces(c1: string, c2: string): string[] {
    if (c1 === c2) return [];
    const r1 = this.g1RaceMap.get(c1);
    const r2 = this.g1RaceMap.get(c2);
    if (!r1 || !r2) return [];
    const common: string[] = [];
    for (const r of r1) {
      if (r2.has(r)) common.push(r);
    }
    common.sort(compareCodePoint);
    return common;
  }

  private getV13dTable(v1Id: number): Uint16Array {
    const cached = this.v13dCache.get(v1Id);
    if (cached !== undefined) {
      // Refresh LRU recency
      this.v13dCache.delete(v1Id);
      this.v13dCache.set(v1Id, cached);
      return cached;
    }

    const n = this.characters.length;
    const table = new Uint16Array(n * n);
    const { masks, nonZero, wordsPerMask, deltas } = this.masks3;

    if (nonZero[v1Id] === 0) {
      this.storeV13dCache(v1Id, table);
      return table;
    }

    const v1Off = v1Id * wordsPerMask;

    // Collect only non-zero words of v1's 3D mask (typically 2-6 words out of 6!)
    const activeWordIdx: number[] = [];
    const activeV1Word: number[] = [];
    for (let w = 0; w < wordsPerMask; w++) {
      const vw = masks[v1Off + w];
      if (vw !== 0) {
        activeWordIdx.push(w);
        activeV1Word.push(vw);
      }
    }

    const awLen = activeWordIdx.length;
    if (awLen === 0) {
      this.storeV13dCache(v1Id, table);
      return table;
    }

    // Build compact per-character masks intersected with v1 (only active words)
    const v1Masks = new Uint32Array(n * awLen);
    const v1Has = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (i === v1Id || nonZero[i] === 0) continue;
      const srcOff = i * wordsPerMask;
      const dstOff = i * awLen;
      let any = 0;
      for (let k = 0; k < awLen; k++) {
        const m = masks[srcOff + activeWordIdx[k]] & activeV1Word[k];
        v1Masks[dstOff + k] = m;
        any |= m;
      }
      if (any !== 0) v1Has[i] = 1;
    }

    // Build active deltas compacted to active words
    const activeDeltas: WeightDeltaMask[] = [];
    for (const d of deltas) {
      const compact = new Uint32Array(awLen);
      let any = 0;
      for (let k = 0; k < awLen; k++) {
        const mw = d.words[activeWordIdx[k]] & activeV1Word[k];
        compact[k] = mw;
        any |= mw;
      }
      if (any !== 0) {
        activeDeltas.push({ delta: d.delta, words: compact });
      }
    }

    const nD = activeDeltas.length;
    if (nD === 0) {
      for (let i = 0; i < n - 1; i++) {
        if (v1Has[i] === 0) continue;
        const offI = i * awLen;
        const rowI = i * n;
        for (let j = i + 1; j < n; j++) {
          if (v1Has[j] === 0) continue;
          const offJ = j * awLen;
          let s = 0;
          for (let k = 0; k < awLen; k++) {
            const m = v1Masks[offI + k] & v1Masks[offJ + k];
            if (m !== 0) s += popcnt32(m);
          }
          if (s > 0) {
            table[rowI + j] = s;
            table[j * n + i] = s;
          }
        }
      }
    } else if (nD === 1) {
      const d0 = activeDeltas[0].delta;
      const w0 = activeDeltas[0].words;
      for (let i = 0; i < n - 1; i++) {
        if (v1Has[i] === 0) continue;
        const offI = i * awLen;
        const rowI = i * n;
        for (let j = i + 1; j < n; j++) {
          if (v1Has[j] === 0) continue;
          const offJ = j * awLen;
          let s = 0;
          for (let k = 0; k < awLen; k++) {
            const m = v1Masks[offI + k] & v1Masks[offJ + k];
            if (m !== 0) {
              s += popcnt32(m);
              const sub = m & w0[k];
              if (sub !== 0) s += d0 * popcnt32(sub);
            }
          }
          if (s > 0) {
            table[rowI + j] = s;
            table[j * n + i] = s;
          }
        }
      }
    } else {
      for (let i = 0; i < n - 1; i++) {
        if (v1Has[i] === 0) continue;
        const offI = i * awLen;
        const rowI = i * n;
        for (let j = i + 1; j < n; j++) {
          if (v1Has[j] === 0) continue;
          const offJ = j * awLen;
          let s = 0;
          for (let k = 0; k < awLen; k++) {
            const m = v1Masks[offI + k] & v1Masks[offJ + k];
            if (m !== 0) {
              s += popcnt32(m);
              for (let d = 0; d < nD; d++) {
                const sub = m & activeDeltas[d].words[k];
                if (sub !== 0) {
                  s += activeDeltas[d].delta * popcnt32(sub);
                }
              }
            }
          }
          if (s > 0) {
            table[rowI + j] = s;
            table[j * n + i] = s;
          }
        }
      }
    }

    this.storeV13dCache(v1Id, table);
    return table;
  }

  private storeV13dCache(v1Id: number, table: Uint16Array): void {
    if (this.v13dCache.size >= MAX_3D_LRU_ENTRIES) {
      const oldestKey = this.v13dCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.v13dCache.delete(oldestKey);
      }
    }
    this.v13dCache.set(v1Id, table);
  }

  /**
   * Lazily build and cache the full symmetric N*N*N 3-character compatibility score table
   * indexed as (p * n + x) * n + y. Exploits 6-way symmetry (p < x < y).
   */
  private getFull3dTable(): Uint16Array {
    if (this.full3dTable !== null) {
      return this.full3dTable;
    }

    const n = this.characters.length;
    const nn = n * n;
    const table = new Uint16Array(n * nn);
    const { masks, nonZero, wordsPerMask, deltas } = this.masks3;

    const activeWordIdx: number[] = [];
    const activePWord: number[] = [];

    for (let p = 0; p < n - 2; p++) {
      if (nonZero[p] === 0) continue;
      const pOff = p * wordsPerMask;
      activeWordIdx.length = 0;
      activePWord.length = 0;
      for (let w = 0; w < wordsPerMask; w++) {
        const pw = masks[pOff + w];
        if (pw !== 0) {
          activeWordIdx.push(w);
          activePWord.push(pw);
        }
      }
      const awLen = activeWordIdx.length;
      if (awLen === 0) continue;

      const rem = n - p - 1;
      const pMasks = new Uint32Array(rem * awLen);
      const pHas = new Uint8Array(rem);
      for (let idx = 0; idx < rem; idx++) {
        const c = p + 1 + idx;
        if (nonZero[c] === 0) continue;
        const srcOff = c * wordsPerMask;
        const dstOff = idx * awLen;
        let any = 0;
        for (let k = 0; k < awLen; k++) {
          const m = masks[srcOff + activeWordIdx[k]] & activePWord[k];
          pMasks[dstOff + k] = m;
          any |= m;
        }
        if (any !== 0) pHas[idx] = 1;
      }

      const activeDeltas: WeightDeltaMask[] = [];
      for (const d of deltas) {
        const compact = new Uint32Array(awLen);
        let any = 0;
        for (let k = 0; k < awLen; k++) {
          const mw = d.words[activeWordIdx[k]] & activePWord[k];
          compact[k] = mw;
          any |= mw;
        }
        if (any !== 0) {
          activeDeltas.push({ delta: d.delta, words: compact });
        }
      }

      const nD = activeDeltas.length;
      const pSlice = p * nn;

      for (let i = 0; i < rem - 1; i++) {
        if (pHas[i] === 0) continue;
        const x = p + 1 + i;
        const offI = i * awLen;
        const xSlice = x * nn;
        const pxOff = pSlice + x * n;
        const xpOff = xSlice + p * n;

        for (let j = i + 1; j < rem; j++) {
          if (pHas[j] === 0) continue;
          const offJ = j * awLen;
          let s = 0;
          if (nD === 0) {
            for (let k = 0; k < awLen; k++) {
              const m = pMasks[offI + k] & pMasks[offJ + k];
              if (m !== 0) s += popcnt32(m);
            }
          } else if (nD === 1) {
            const d0 = activeDeltas[0].delta;
            const w0 = activeDeltas[0].words;
            for (let k = 0; k < awLen; k++) {
              const m = pMasks[offI + k] & pMasks[offJ + k];
              if (m !== 0) {
                s += popcnt32(m);
                const sub = m & w0[k];
                if (sub !== 0) s += d0 * popcnt32(sub);
              }
            }
          } else {
            for (let k = 0; k < awLen; k++) {
              const m = pMasks[offI + k] & pMasks[offJ + k];
              if (m !== 0) {
                s += popcnt32(m);
                for (let d = 0; d < nD; d++) {
                  const sub = m & activeDeltas[d].words[k];
                  if (sub !== 0) s += activeDeltas[d].delta * popcnt32(sub);
                }
              }
            }
          }

          if (s > 0) {
            const y = p + 1 + j;
            const ySlice = y * nn;
            table[pxOff + y] = s;
            table[pSlice + y * n + x] = s;
            table[xpOff + y] = s;
            table[xSlice + y * n + p] = s;
            table[ySlice + p * n + x] = s;
            table[ySlice + x * n + p] = s;
          }
        }
      }
    }

    this.full3dTable = table;
    return table;
  }

  /**
   * Compute common compatibility score for 1, 2, 3, or N characters.
   * Mirrors Python CompatibilitySearcher._common_elements_score().
   */
  commonElementsScore(chars: readonly string[]): number {
    const len = chars.length;
    if (len === 0) return 0;
    if (len === 1) {
      return this.singleCharScores.get(chars[0]) ?? 0;
    }

    const n = this.characters.length;
    if (len === 2) {
      const i0 = this.charToIndex.get(chars[0]);
      const i1 = this.charToIndex.get(chars[1]);
      if (i0 === undefined || i1 === undefined || i0 === i1) return 0;
      return this.score2dTable[i0 * n + i1];
    }

    if (len === 3) {
      const i0 = this.charToIndex.get(chars[0]);
      const i1 = this.charToIndex.get(chars[1]);
      const i2 = this.charToIndex.get(chars[2]);
      if (i0 === undefined || i1 === undefined || i2 === undefined) return 0;
      if (i0 === i1 || i0 === i2 || i1 === i2) return 0;

      const { masks, wordsPerMask, deltas } = this.masks3;
      const o0 = i0 * wordsPerMask;
      const o1 = i1 * wordsPerMask;
      const o2 = i2 * wordsPerMask;
      let score = 0;
      const dLen = deltas.length;
      for (let w = 0; w < wordsPerMask; w++) {
        const m = masks[o0 + w] & masks[o1 + w] & masks[o2 + w];
        if (m === 0) continue;
        score += popcnt32(m);
        for (let d = 0; d < dLen; d++) {
          const sub = m & deltas[d].words[w];
          if (sub !== 0) {
            score += deltas[d].delta * popcnt32(sub);
          }
        }
      }
      return score;
    }

    // 4+ characters (general path)
    const firstIdx = this.charToIndex.get(chars[0]);
    if (firstIdx === undefined) return 0;
    const { masks, wordsPerMask, deltas } = this.masks3;
    const acc = new Uint32Array(wordsPerMask);
    const firstOff = firstIdx * wordsPerMask;
    for (let w = 0; w < wordsPerMask; w++) {
      acc[w] = masks[firstOff + w];
    }

    for (let c = 1; c < len; c++) {
      const ci = this.charToIndex.get(chars[c]);
      if (ci === undefined) return 0;
      const off = ci * wordsPerMask;
      let any = 0;
      for (let w = 0; w < wordsPerMask; w++) {
        const v = acc[w] & masks[off + w];
        acc[w] = v;
        any |= v;
      }
      if (any === 0) return 0;
    }
    return scoreMaskWords(acc, wordsPerMask, deltas);
  }

  /**
   * Compute full itemized breakdown for a 7-character depth-2 inheritance subtree.
   */
  calculateTreeBreakdown(
    assignment: readonly string[],
    useRaceBonus: boolean = this.useRaceBonus,
  ): ScoreBreakdown {
    const [v1, v2, v3, v4, v5, v6, v7] = assignment;
    const childParent1 = this.commonElementsScore([v1, v2]);
    const childParent2 = this.commonElementsScore([v1, v3]);
    const parent1Parent2 = this.commonElementsScore([v2, v3]);
    const leftGrand1 = this.commonElementsScore([v1, v2, v4]);
    const leftGrand2 = this.commonElementsScore([v1, v2, v5]);
    const rightGrand3 = this.commonElementsScore([v1, v3, v6]);
    const rightGrand4 = this.commonElementsScore([v1, v3, v7]);

    const baseCompat =
      childParent1 +
      childParent2 +
      parent1Parent2 +
      leftGrand1 +
      leftGrand2 +
      rightGrand3 +
      rightGrand4;

    const pairSpecs: Array<{
      pair: [string, string];
      label: RacePairDetail["label"];
    }> = [
      { pair: [v2, v3], label: "p1-p2" },
      { pair: [v2, v4], label: "p1-g1" },
      { pair: [v2, v5], label: "p1-g2" },
      { pair: [v3, v6], label: "p2-g3" },
      { pair: [v3, v7], label: "p2-g4" },
    ];

    let raceBonusTotal = 0;
    const racePairs: RacePairDetail[] = pairSpecs.map(({ pair, label }) => {
      const commonRaces = this.getCommonRaces(pair[0], pair[1]);
      const bonus = useRaceBonus ? commonRaces.length * 3 : 0;
      raceBonusTotal += bonus;
      return { pair, label, bonus, commonRaces };
    });

    return {
      total: baseCompat + raceBonusTotal,
      baseCompat,
      raceBonusTotal,
      childParent1,
      childParent2,
      parent1Parent2,
      leftGrand1,
      leftGrand2,
      rightGrand3,
      rightGrand4,
      racePairs,
    };
  }

  /**
   * Fast computation of individual scores for all embedded depth-2 subtrees (u = 1 .. 2^(D-1)-1).
   */
  calculateSubtreeScores(
    assignment: readonly string[],
    useRaceBonus: boolean = this.useRaceBonus,
  ): number[] {
    const depth = getDepthFromNodeCount(assignment.length);
    if (depth < 2) return [];
    if (useRaceBonus) {
      this.ensureRaceBonusTable();
    }
    const subtreeCount = getSubtreeCountForDepth(depth);
    const scores = new Array<number>(subtreeCount);
    const n = this.characters.length;
    const c2i = this.charToIndex;
    const s2d = this.score2dTable;
    const rb = useRaceBonus ? this.raceBonusTable : null;
    const full3d = depth >= 3 ? this.getFull3dTable() : null;

    for (let u = 1; u <= subtreeCount; u++) {
      const i1 = c2i.get(assignment[u - 1]);
      const i2 = c2i.get(assignment[u * 2 - 1]);
      const i3 = c2i.get(assignment[u * 2]);
      const i4 = c2i.get(assignment[u * 4 - 1]);
      const i5 = c2i.get(assignment[u * 4]);
      const i6 = c2i.get(assignment[u * 4 + 1]);
      const i7 = c2i.get(assignment[u * 4 + 2]);
      if (
        i1 === undefined ||
        i2 === undefined ||
        i3 === undefined ||
        i4 === undefined ||
        i5 === undefined ||
        i6 === undefined ||
        i7 === undefined
      ) {
        const tuple = extractSubtreeAssignment(assignment, u);
        scores[u - 1] = this.calculateTreeBreakdown(tuple, useRaceBonus).total;
        continue;
      }

      let score =
        s2d[i1 * n + i2] + s2d[i1 * n + i3] + s2d[i2 * n + i3];
      if (full3d !== null) {
        const p1Base = (i1 * n + i2) * n;
        const p2Base = (i1 * n + i3) * n;
        score +=
          full3d[p1Base + i4] +
          full3d[p1Base + i5] +
          full3d[p2Base + i6] +
          full3d[p2Base + i7];
      } else {
        const c3 = this.getV13dTable(i1);
        score +=
          c3[i2 * n + i4] +
          c3[i2 * n + i5] +
          c3[i3 * n + i6] +
          c3[i3 * n + i7];
      }
      if (rb !== null) {
        score +=
          rb[i2 * n + i3] +
          rb[i2 * n + i4] +
          rb[i2 * n + i5] +
          rb[i3 * n + i6] +
          rb[i3 * n + i7];
      }
      scores[u - 1] = score;
    }
    return scores;
  }

  /**
   * Compute full itemized breakdowns for all embedded depth-2 subtrees of an arbitrary-depth tree.
   */
  calculateDeepTreeBreakdown(
    assignment: readonly string[],
    useRaceBonus: boolean = this.useRaceBonus,
  ): DeepScoreBreakdown {
    const depth = getDepthFromNodeCount(assignment.length);
    if (depth < 2) {
      throw new Error(`Invalid tree assignment length: ${assignment.length}`);
    }
    const subtreeCount = getSubtreeCountForDepth(depth);
    const subtrees: SubtreeBreakdownEntry[] = new Array(subtreeCount);
    let total = 0;
    let baseCompatTotal = 0;
    let raceBonusTotal = 0;

    for (let u = 1; u <= subtreeCount; u++) {
      const tuple = extractSubtreeAssignment(assignment, u);
      const breakdown = this.calculateTreeBreakdown(tuple, useRaceBonus);
      total += breakdown.total;
      baseCompatTotal += breakdown.baseCompat;
      raceBonusTotal += breakdown.raceBonusTotal;
      subtrees[u - 1] = {
        rootNodeId: u,
        rootDepth: getNodeDepth(u),
        assignment: tuple,
        breakdown,
      };
    }

    return {
      depth,
      total,
      baseCompatTotal,
      raceBonusTotal,
      subtrees,
    };
  }

  /**
   * Evaluate live scores for every embedded depth-2 subtree whose 7 nodes are all populated
   * and satisfy hard bloodline distinctness constraints.
   */
  evaluatePartialTreeSubtrees(
    depth: number,
    fixedNodes: Partial<Record<TreeNodeId, string>>,
    useRaceBonus: boolean = this.useRaceBonus,
  ): Record<number, number> {
    const safeDepth = normalizeTreeDepth(depth);
    const subtreeCount = getSubtreeCountForDepth(safeDepth);
    if (useRaceBonus) {
      this.ensureRaceBonusTable();
    }
    const out: Record<number, number> = {};
    for (let u = 1; u <= subtreeCount; u++) {
      const v1 = fixedNodes[u];
      const v2 = fixedNodes[u * 2];
      const v3 = fixedNodes[u * 2 + 1];
      const v4 = fixedNodes[u * 4];
      const v5 = fixedNodes[u * 4 + 1];
      const v6 = fixedNodes[u * 4 + 2];
      const v7 = fixedNodes[u * 4 + 3];
      if (!v1 || !v2 || !v3 || !v4 || !v5 || !v6 || !v7) continue;
      // Skip structurally invalid hard duplicates
      if (
        v1 === v2 ||
        v1 === v3 ||
        v1 === v4 ||
        v1 === v5 ||
        v1 === v6 ||
        v1 === v7 ||
        v2 === v3 ||
        v2 === v4 ||
        v2 === v5 ||
        v3 === v6 ||
        v3 === v7 ||
        v4 === v5 ||
        v6 === v7
      ) {
        continue;
      }
      out[u] = this.calculateTreeBreakdown([v1, v2, v3, v4, v5, v6, v7], useRaceBonus).total;
    }
    return out;
  }

  private makeBranch(
    v1Id: number,
    vpId: number,
    c3Table: Uint16Array,
    rbTable: Uint16Array | null,
    n: number,
    domG1Ids: readonly number[],
    domG2Ids: readonly number[],
    fixedG1Id: number | null,
    fixedG2Id: number | null,
    allowDuplicates: boolean,
  ): CandidateBranch {
    const ranks = this.charRanks;
    const rowOff = vpId * n;

    if (fixedG1Id !== null && fixedG2Id !== null) {
      if (
        !allowDuplicates &&
        (fixedG1Id === fixedG2Id ||
          fixedG1Id === v1Id ||
          fixedG1Id === vpId ||
          fixedG2Id === v1Id ||
          fixedG2Id === vpId)
      ) {
        return new StaticBranch([]);
      }
      const s1 =
        c3Table[rowOff + fixedG1Id] +
        (rbTable !== null ? rbTable[rowOff + fixedG1Id] : 0);
      const s2 =
        c3Table[rowOff + fixedG2Id] +
        (rbTable !== null ? rbTable[rowOff + fixedG2Id] : 0);
      // Preserve explicit fixed grandparent slot positions (g1 -> slot 4/6, g2 -> slot 5/7)
      return new StaticBranch([{ g1: fixedG1Id, g2: fixedG2Id, score: s1 + s2 }]);
    }

    if (fixedG1Id !== null || fixedG2Id !== null) {
      const isG1Fixed = fixedG1Id !== null;
      const fg = isG1Fixed ? fixedG1Id : fixedG2Id!;
      if (!allowDuplicates && (fg === v1Id || fg === vpId)) {
        return new StaticBranch([]);
      }
      const dom = isG1Fixed ? domG2Ids : domG1Ids;
      const s1 =
        c3Table[rowOff + fg] + (rbTable !== null ? rbTable[rowOff + fg] : 0);
      const items: BranchCandidate[] = [];

      if (rbTable === null) {
        for (let k = 0; k < dom.length; k++) {
          const g = dom[k];
          if (g === v1Id || g === vpId || g === fg) continue;
          const total = s1 + c3Table[rowOff + g];
          items.push(
            isG1Fixed
              ? { g1: fg, g2: g, score: total }
              : { g1: g, g2: fg, score: total },
          );
        }
      } else {
        for (let k = 0; k < dom.length; k++) {
          const g = dom[k];
          if (g === v1Id || g === vpId || g === fg) continue;
          const total = s1 + c3Table[rowOff + g] + rbTable[rowOff + g];
          items.push(
            isG1Fixed
              ? { g1: fg, g2: g, score: total }
              : { g1: g, g2: fg, score: total },
          );
        }
      }
      items.sort((a, b) => b.score - a.score);
      return new StaticBranch(items);
    }

    // Unfixed: compute 1D scores (<= N-2), sort descending, generate pairs lazily
    if (arraysEqual(domG1Ids, domG2Ids)) {
      const singleScores: SingleScore[] = [];
      if (rbTable === null) {
        for (let k = 0; k < domG1Ids.length; k++) {
          const g = domG1Ids[k];
          if (g === v1Id || g === vpId) continue;
          singleScores.push({ score: c3Table[rowOff + g], id: g });
        }
      } else {
        for (let k = 0; k < domG1Ids.length; k++) {
          const g = domG1Ids[k];
          if (g === v1Id || g === vpId) continue;
          singleScores.push({
            score: c3Table[rowOff + g] + rbTable[rowOff + g],
            id: g,
          });
        }
      }
      singleScores.sort((a, b) => b.score - a.score);
      return new LazySameDomainBranch(singleScores, ranks);
    }

    const s1List: SingleScore[] = [];
    const s2List: SingleScore[] = [];
    if (rbTable === null) {
      for (let k = 0; k < domG1Ids.length; k++) {
        const g = domG1Ids[k];
        if (g === v1Id || g === vpId) continue;
        s1List.push({ score: c3Table[rowOff + g], id: g });
      }
      for (let k = 0; k < domG2Ids.length; k++) {
        const g = domG2Ids[k];
        if (g === v1Id || g === vpId) continue;
        s2List.push({ score: c3Table[rowOff + g], id: g });
      }
    } else {
      for (let k = 0; k < domG1Ids.length; k++) {
        const g = domG1Ids[k];
        if (g === v1Id || g === vpId) continue;
        s1List.push({
          score: c3Table[rowOff + g] + rbTable[rowOff + g],
          id: g,
        });
      }
      for (let k = 0; k < domG2Ids.length; k++) {
        const g = domG2Ids[k];
        if (g === v1Id || g === vpId) continue;
        s2List.push({
          score: c3Table[rowOff + g] + rbTable[rowOff + g],
          id: g,
        });
      }
    }
    s1List.sort((a, b) => b.score - a.score);
    s2List.sort((a, b) => b.score - a.score);
    return new LazyDiffDomainBranch(s1List, s2List, ranks);
  }

  /**
   * Exact best-first search for the top maxResults inheritance trees (depth >= 2).
   * Uses the tuned legacy depth-2 fast path for depth === 2, and the memoized Tree DP + A*
   * solver for depth >= 3 (or when forceDeepSolver is set).
   */
  solveTreePuzzle(options: SolveTreeOptions): SearchResult[] {
    const depth = normalizeTreeDepth(options.depth);
    const {
      fixedNodes,
      allowDuplicates,
      maxResults = 10,
      timeLimitSec = 120,
      maxPerParent = null,
      domainNodes = {},
      useRaceBonus,
      objective = "total",
      forceDeepSolver = false,
    } = options;

    const useRb = useRaceBonus !== undefined ? useRaceBonus : this.useRaceBonus;
    if (useRb) {
      this.ensureRaceBonusTable();
    }

    if (depth > 2 || forceDeepSolver) {
      return solveDeepTreePuzzle(
        {
          characters: this.characters,
          charToIndex: this.charToIndex,
          charRanks: this.charRanks,
          excludedChars: this.excludedChars,
          score2dTable: this.score2dTable,
          raceBonusTable: useRb ? this.raceBonusTable : null,
          get3dTableSlice: (pId) => this.getV13dTable(pId),
          getFull3dTable: () => this.getFull3dTable(),
        },
        { ...options, depth, useRaceBonus: useRb, objective },
      );
    }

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
    const c2i = this.charToIndex;
    const chars = this.characters;
    const n = chars.length;
    const ranks = this.charRanks;

    const v1 = fixedNodes[1];
    if (!v1) {
      throw new Error("The root node (1) is required.");
    }
    const v1Id = c2i.get(v1);
    if (v1Id === undefined) {
      return [];
    }

    const excluded = this.excludedChars;
    const availIds: number[] = [];
    if (excluded.size === 0) {
      for (let i = 0; i < n; i++) availIds.push(i);
    } else {
      for (let i = 0; i < n; i++) {
        if (!excluded.has(chars[i])) availIds.push(i);
      }
    }

    const toIds = (names: readonly string[] | undefined): number[] => {
      if (names === undefined) return availIds;
      const seen = new Set<number>();
      const ids: number[] = [];
      for (let i = 0; i < names.length; i++) {
        const id = c2i.get(names[i]);
        if (id !== undefined && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      }
      return ids;
    };

    const hasFixed = (nodeId: SlotNodeId): boolean =>
      Object.prototype.hasOwnProperty.call(fixedNodes, nodeId) &&
      fixedNodes[nodeId] !== undefined;

    const fixedId = (nodeId: SlotNodeId): number | null => {
      if (!hasFixed(nodeId)) return null;
      const id = c2i.get(fixedNodes[nodeId]!);
      return id !== undefined ? id : null;
    };

    const v2Dom = hasFixed(2)
      ? (() => {
          const id = fixedId(2);
          return id !== null ? [id] : [];
        })()
      : toIds(domainNodes[2]);

    const v3Dom = hasFixed(3)
      ? (() => {
          const id = fixedId(3);
          return id !== null ? [id] : [];
        })()
      : toIds(domainNodes[3]);

    const dom4 = toIds(domainNodes[4]);
    const dom5 = toIds(domainNodes[5]);
    const dom6 = toIds(domainNodes[6]);
    const dom7 = toIds(domainNodes[7]);

    const f4 = fixedId(4);
    const f5 = fixedId(5);
    const f6 = fixedId(6);
    const f7 = fixedId(7);

    // Unknown fixed grandparent -> no valid solution
    if (
      (hasFixed(4) && f4 === null) ||
      (hasFixed(5) && f5 === null) ||
      (hasFixed(6) && f6 === null) ||
      (hasFixed(7) && f7 === null)
    ) {
      return [];
    }

    const c3Table = this.getV13dTable(v1Id);
    const rbTable = useRb ? this.raceBonusTable : null;

    const sameBranchSpec =
      f4 === f6 && f5 === f7 && arraysEqual(dom4, dom6) && arraysEqual(dom5, dom7);

    const leftBranches = new Map<number, CandidateBranch>();
    for (let k = 0; k < v2Dom.length; k++) {
      const vp = v2Dom[k];
      if (vp === v1Id) continue;
      leftBranches.set(
        vp,
        this.makeBranch(
          v1Id,
          vp,
          c3Table,
          rbTable,
          n,
          dom4,
          dom5,
          f4,
          f5,
          allowDuplicates,
        ),
      );
    }

    let rightBranches: Map<number, CandidateBranch>;
    if (sameBranchSpec && arraysEqual(v2Dom, v3Dom)) {
      rightBranches = leftBranches;
    } else {
      rightBranches = new Map<number, CandidateBranch>();
      for (let k = 0; k < v3Dom.length; k++) {
        const vp = v3Dom[k];
        if (vp === v1Id) continue;
        if (sameBranchSpec && leftBranches.has(vp)) {
          rightBranches.set(vp, leftBranches.get(vp)!);
        } else {
          rightBranches.set(
            vp,
            this.makeBranch(
              v1Id,
              vp,
              c3Table,
              rbTable,
              n,
              dom6,
              dom7,
              f6,
              f7,
              allowDuplicates,
            ),
          );
        }
      }
    }

    const isSymmetricSearch =
      !hasFixed(2) &&
      !hasFixed(3) &&
      !hasFixed(4) &&
      !hasFixed(5) &&
      !hasFixed(6) &&
      !hasFixed(7) &&
      stringArraysEqual(domainNodes[2], domainNodes[3]) &&
      stringArraysEqual(domainNodes[4], domainNodes[6]) &&
      stringArraysEqual(domainNodes[5], domainNodes[7]);

    const s2d = this.score2dTable;
    const s2dV1Off = v1Id * n;

    const results = new MinHeap<SearchResult>(compareResultsAsc);
    let minScoreInK = -1;
    let count = 0;

    if (isSymmetricSearch) {
      interface ParentPair {
        ub: number;
        base: number;
        i2: number;
        i3: number;
      }
      const parentPairs: ParentPair[] = [];

      for (let idx2 = 0; idx2 < v2Dom.length; idx2++) {
        const i2 = v2Dom[idx2];
        if (i2 === v1Id) continue;
        const r2 = ranks[i2];
        const b2 = s2d[s2dV1Off + i2];
        const lMax = leftBranches.get(i2)!.maxScore;
        const s2dI2Off = i2 * n;
        const rbI2Off = rbTable !== null ? i2 * n : -1;

        for (let idx3 = 0; idx3 < v3Dom.length; idx3++) {
          const i3 = v3Dom[idx3];
          if (i3 === v1Id || r2 >= ranks[i3]) continue;
          let base = b2 + s2d[s2dV1Off + i3] + s2d[s2dI2Off + i3];
          if (rbTable !== null) {
            base += rbTable[rbI2Off + i3];
          }
          const ub = base + lMax + rightBranches.get(i3)!.maxScore;
          parentPairs.push({ ub, base, i2, i3 });
        }
      }

      parentPairs.sort((a, b) => b.ub - a.ub);

      for (let pIdx = 0; pIdx < parentPairs.length; pIdx++) {
        const { ub, base, i2, i3 } = parentPairs[pIdx];
        count++;
        if (count % 100 === 0 && performance.now() - startTime > timeLimitMs) {
          break;
        }
        if (results.size >= safeMaxResults && ub <= minScoreInK) {
          break;
        }

        const lBr = leftBranches.get(i2)!;
        const rBr = rightBranches.get(i3)!;
        const l0 = lBr.get(0);
        const r0 = rBr.get(0);
        if (!l0 || !r0) continue;

        let pairCount = 0;
        // Exact 2D best-first heap: (-totalScore, leftIdx, rightIdx)
        const pHeap = new TripletMinHeap();
        pHeap.push(-(base + l0.score + r0.score), 0, 0);

        while (pHeap.pop()) {
          const totalScore = -pHeap.outKey;
          const a = pHeap.outA;
          const b = pHeap.outB;

          if (results.size >= safeMaxResults && totalScore <= minScoreInK) {
            break;
          }

          const la = lBr.get(a)!;
          const rb = rBr.get(b)!;
          const v4 = la.g1;
          const v5 = la.g2;
          const sLeft = la.score;
          const v6 = rb.g1;
          const v7 = rb.g2;

          if (b === 0) {
            const lnext = lBr.get(a + 1);
            if (lnext !== undefined) {
              const candS = base + lnext.score + r0.score;
              if (results.size < safeMaxResults || candS > minScoreInK) {
                pHeap.push(-candS, a + 1, 0);
              }
            }
          }

          if (!allowDuplicates && (v4 === i3 || v5 === i3)) {
            continue;
          }

          const rnext = rBr.get(b + 1);
          if (rnext !== undefined) {
            const candS = base + sLeft + rnext.score;
            if (results.size < safeMaxResults || candS > minScoreInK) {
              pHeap.push(-candS, a, b + 1);
            }
          }

          if (
            !allowDuplicates &&
            (v6 === i2 ||
              v7 === i2 ||
              v6 === v4 ||
              v6 === v5 ||
              v7 === v4 ||
              v7 === v5)
          ) {
            continue;
          }

          // r2 < r3 is guaranteed in symmetric search, so [i2, i3, v4, v5, v6, v7] is already canonical
          const assignment: AssignmentTuple = [
            v1,
            chars[i2],
            chars[i3],
            chars[v4],
            chars[v5],
            chars[v6],
            chars[v7],
          ];

          let isAdded = false;
          if (results.size < safeMaxResults) {
            results.push({ score: totalScore, assignment });
            isAdded = true;
          } else if (totalScore > minScoreInK) {
            results.replace({ score: totalScore, assignment });
            minScoreInK = results.peek()!.score;
            isAdded = true;
          }
          if (results.size >= safeMaxResults) {
            minScoreInK = results.peek()!.score;
          }
          if (isAdded) {
            pairCount++;
            if (safeMaxPerParent !== null && pairCount >= safeMaxPerParent) {
              break;
            }
          }
        }
      }
    } else {
      // Asymmetric search (fixed slots or differing slot domains):
      // Group mirrored parent orientations (i2, i3) and (i3, i2) into one unordered pair group
      // so both orientations compete in a single exact best-first heap with canonical deduplication
      // while emitted assignments preserve user-specified slot positions.
      interface OrientationSpec {
        readonly i2: number;
        readonly i3: number;
        readonly lBr: CandidateBranch;
        readonly rBr: CandidateBranch;
        readonly r0Score: number;
      }
      interface ParentPairGroup {
        ub: number;
        readonly base: number;
        o0: OrientationSpec;
        o1: OrientationSpec | null;
      }

      const groupByPair = new Map<number, ParentPairGroup>();
      const groups: ParentPairGroup[] = [];

      for (let idx2 = 0; idx2 < v2Dom.length; idx2++) {
        const i2 = v2Dom[idx2];
        if (i2 === v1Id) continue;
        const lBr = leftBranches.get(i2)!;
        const l0 = lBr.get(0);
        if (!l0) continue;
        const b2 = s2d[s2dV1Off + i2];
        const lMax = lBr.maxScore;
        const s2dI2Off = i2 * n;
        const rbI2Off = rbTable !== null ? i2 * n : -1;

        for (let idx3 = 0; idx3 < v3Dom.length; idx3++) {
          const i3 = v3Dom[idx3];
          if (i3 === v1Id || i2 === i3) continue;
          const rBr = rightBranches.get(i3)!;
          const r0 = rBr.get(0);
          if (!r0) continue;

          let base = b2 + s2d[s2dV1Off + i3] + s2d[s2dI2Off + i3];
          if (rbTable !== null) {
            base += rbTable[rbI2Off + i3];
          }
          const ub = base + lMax + rBr.maxScore;
          const spec: OrientationSpec = { i2, i3, lBr, rBr, r0Score: r0.score };

          const loP = i2 < i3 ? i2 : i3;
          const hiP = i2 < i3 ? i3 : i2;
          const pairKey = (loP << 16) | hiP;
          const existing = groupByPair.get(pairKey);
          if (!existing) {
            const grp: ParentPairGroup = { ub, base, o0: spec, o1: null };
            groupByPair.set(pairKey, grp);
            groups.push(grp);
          } else {
            if (ub > existing.ub) {
              existing.ub = ub;
            }
            // Deterministic orientation tie-breaking: put lower rank i2 in o0
            if (ranks[spec.i2] < ranks[existing.o0.i2]) {
              existing.o1 = existing.o0;
              existing.o0 = spec;
            } else {
              existing.o1 = spec;
            }
          }
        }
      }

      groups.sort((a, b) => b.ub - a.ub);

      for (let gIdx = 0; gIdx < groups.length; gIdx++) {
        const grp = groups[gIdx];
        count++;
        if (count % 100 === 0 && performance.now() - startTime > timeLimitMs) {
          break;
        }
        if (results.size >= safeMaxResults && grp.ub <= minScoreInK) {
          break;
        }

        const { base, o0, o1 } = grp;
        let pairCount = 0;
        const seenTrees = o1 !== null ? new Set<string>() : null;

        // Pack 1-bit orientation into LSB of encodedA: (a << 1) | orient
        const pHeap = new TripletMinHeap();
        const o0l0 = o0.lBr.get(0)!;
        pHeap.push(-(base + o0l0.score + o0.r0Score), 0, 0);
        if (o1 !== null) {
          const o1l0 = o1.lBr.get(0)!;
          pHeap.push(-(base + o1l0.score + o1.r0Score), 1, 0);
        }

        while (pHeap.pop()) {
          const totalScore = -pHeap.outKey;
          const encodedA = pHeap.outA;
          const orient = encodedA & 1;
          const a = encodedA >>> 1;
          const b = pHeap.outB;

          if (results.size >= safeMaxResults && totalScore <= minScoreInK) {
            break;
          }

          const spec = orient === 0 ? o0 : o1!;
          const { i2, i3, lBr, rBr, r0Score } = spec;
          const la = lBr.get(a)!;
          const rb = rBr.get(b)!;
          const v4 = la.g1;
          const v5 = la.g2;
          const sLeft = la.score;
          const v6 = rb.g1;
          const v7 = rb.g2;

          if (b === 0) {
            const lnext = lBr.get(a + 1);
            if (lnext !== undefined) {
              const candS = base + lnext.score + r0Score;
              if (results.size < safeMaxResults || candS > minScoreInK) {
                pHeap.push(-candS, ((a + 1) << 1) | orient, 0);
              }
            }
          }

          if (!allowDuplicates && (v4 === i3 || v5 === i3)) {
            continue;
          }

          const rnext = rBr.get(b + 1);
          if (rnext !== undefined) {
            const candS = base + sLeft + rnext.score;
            if (results.size < safeMaxResults || candS > minScoreInK) {
              pHeap.push(-candS, encodedA, b + 1);
            }
          }

          if (
            !allowDuplicates &&
            (v6 === i2 ||
              v7 === i2 ||
              v6 === v4 ||
              v6 === v5 ||
              v7 === v4 ||
              v7 === v5)
          ) {
            continue;
          }

          // Deduplicate unordered-tree equivalence across mirrored orientations (i2,i3) vs (i3,i2)
          if (seenTrees !== null) {
            const lg1 = ranks[v4] <= ranks[v5] ? v4 : v5;
            const lg2 = ranks[v4] <= ranks[v5] ? v5 : v4;
            const rg1 = ranks[v6] <= ranks[v7] ? v6 : v7;
            const rg2 = ranks[v6] <= ranks[v7] ? v7 : v6;
            const canonKey =
              ranks[i2] < ranks[i3]
                ? `${i2},${lg1},${lg2}|${i3},${rg1},${rg2}`
                : `${i3},${rg1},${rg2}|${i2},${lg1},${lg2}`;
            if (seenTrees.has(canonKey)) {
              continue;
            }
            seenTrees.add(canonKey);
          }

          // Preserve user-constrained slot orientation in output assignment
          const assignment: AssignmentTuple = [
            v1,
            chars[i2],
            chars[i3],
            chars[v4],
            chars[v5],
            chars[v6],
            chars[v7],
          ];

          let isAdded = false;
          if (results.size < safeMaxResults) {
            results.push({ score: totalScore, assignment });
            isAdded = true;
          } else if (totalScore > minScoreInK) {
            results.replace({ score: totalScore, assignment });
            minScoreInK = results.peek()!.score;
            isAdded = true;
          }
          if (results.size >= safeMaxResults) {
            minScoreInK = results.peek()!.score;
          }
          if (isAdded) {
            pairCount++;
            if (safeMaxPerParent !== null && pairCount >= safeMaxPerParent) {
              break;
            }
          }
        }
      }
    }

    const finalList = results.toArray();
    finalList.sort((a, b) => b.score - a.score);
    return finalList;
  }

  searchPuzzlePath(options: SearchPuzzlePathOptions): SearchResult[] {
    const fixedNodes: Partial<Record<TreeNodeId, string>> = {
      ...options.partialNodes,
      1: options.rootCharacter,
    };
    return this.solveTreePuzzle({
      depth: options.depth,
      fixedNodes,
      allowDuplicates: options.allowDuplicates,
      maxResults: options.maxResults,
      timeLimitSec: options.timeLimitSec,
      maxPerParent: options.maxPerParent,
      domainNodes: options.domainNodes,
      useRaceBonus: options.useRaceBonus,
      objective: options.objective,
      forceDeepSolver: options.forceDeepSolver,
    });
  }
}
