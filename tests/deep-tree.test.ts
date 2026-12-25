import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_G1_RACES } from "../src/data";
import {
  CompatibilitySearcher,
  extractSubtreeAssignment,
  getDepthFromNodeCount,
  getGraftTargetNodes,
  getNodeCountForDepth,
  getNodeDepth,
  getSubtreeCountForDepth,
  mapGraftNode,
  summarizeSubtreeRanks,
  validateTreeSelection,
  type TreeSlotNodeId,
} from "../src/engine";
import { decodeSearchStateFromHash, encodeSearchStateToHash } from "../src/store";

interface GoldenWorkload {
  name: string;
  params: {
    root: string;
    fixedNodes: Record<string, string>;
    allowDuplicates: boolean;
    maxResults: number;
    maxPerParent: number | null;
    domainNodes: Record<string, string[]>;
    useRaceBonus: boolean;
    excluded: string[];
  };
  expected: Array<{
    score: number;
    assignment: string[];
  }>;
}

interface GoldenFixture {
  workloads: GoldenWorkload[];
}

const goldenSourceKt = readFileSync(
  resolve(process.cwd(), "tests/fixtures/source-golden.kt"),
  "utf-8",
);
const liveSourceKt = readFileSync(
  resolve(process.cwd(), "public/data/source.kt"),
  "utf-8",
);
const golden: GoldenFixture = JSON.parse(
  readFileSync(resolve(process.cwd(), "tests/fixtures/golden.json"), "utf-8"),
);

/** Verify hard bloodline rules and (when !allowDuplicates) subtree-local 7-node uniqueness. */
function assertValidDeepAssignment(
  assignment: readonly string[],
  depth: number,
  allowDuplicates: boolean,
  label: string,
): void {
  expect(assignment.length, `${label} nodeCount`).toBe(getNodeCountForDepth(depth));
  const subtreeCount = getSubtreeCountForDepth(depth);
  for (let u = 1; u <= subtreeCount; u++) {
    const sub = extractSubtreeAssignment(assignment, u);
    const [v1, v2, v3, v4, v5, v6, v7] = sub;
    // Hard rules on every embedded depth-2 subtree
    expect(v1, `${label} u=${u} v1!=v2`).not.toBe(v2);
    expect(v1, `${label} u=${u} v1!=v3`).not.toBe(v3);
    expect(v1, `${label} u=${u} v1!=v4`).not.toBe(v4);
    expect(v1, `${label} u=${u} v1!=v5`).not.toBe(v5);
    expect(v1, `${label} u=${u} v1!=v6`).not.toBe(v6);
    expect(v1, `${label} u=${u} v1!=v7`).not.toBe(v7);
    expect(v2, `${label} u=${u} v2!=v3`).not.toBe(v3);
    expect(v2, `${label} u=${u} v2!=v4`).not.toBe(v4);
    expect(v2, `${label} u=${u} v2!=v5`).not.toBe(v5);
    expect(v3, `${label} u=${u} v3!=v6`).not.toBe(v6);
    expect(v3, `${label} u=${u} v3!=v7`).not.toBe(v7);
    expect(v4, `${label} u=${u} v4!=v5`).not.toBe(v5);
    expect(v6, `${label} u=${u} v6!=v7`).not.toBe(v7);

    if (!allowDuplicates) {
      expect(new Set(sub).size, `${label} u=${u} 7-node unique`).toBe(7);
    }
  }
}

describe("Arbitrary-Depth Inheritance Tree Engine (Tree DP + Lazy A*)", () => {
  const searcher = new CompatibilitySearcher(goldenSourceKt, DEFAULT_G1_RACES);

  it("matches the legacy depth-2 solver across all golden workloads when forceDeepSolver=true", () => {
    for (const wl of golden.workloads) {
      if (wl.params.excluded.length > 0) {
        searcher.setExcludedCharacters(wl.params.excluded, "deep-parity");
      } else {
        searcher.clearExcludedCharacters();
      }
      const partialNodes: Partial<Record<TreeSlotNodeId, string>> = {};
      for (const [k, v] of Object.entries(wl.params.fixedNodes)) {
        partialNodes[Number(k)] = v;
      }
      const domainNodes: Partial<Record<TreeSlotNodeId, string[]>> = {};
      for (const [k, v] of Object.entries(wl.params.domainNodes)) {
        domainNodes[Number(k)] = v;
      }

      const legacy = searcher.searchPuzzlePath({
        depth: 2,
        rootCharacter: wl.params.root,
        partialNodes,
        allowDuplicates: wl.params.allowDuplicates,
        maxResults: wl.params.maxResults,
        maxPerParent: wl.params.maxPerParent,
        domainNodes,
        useRaceBonus: wl.params.useRaceBonus,
        forceDeepSolver: false,
      });

      const deep = searcher.searchPuzzlePath({
        depth: 2,
        rootCharacter: wl.params.root,
        partialNodes,
        allowDuplicates: wl.params.allowDuplicates,
        maxResults: wl.params.maxResults,
        maxPerParent: wl.params.maxPerParent,
        domainNodes,
        useRaceBonus: wl.params.useRaceBonus,
        forceDeepSolver: true,
      });

      expect(deep.length, `${wl.name} length`).toBe(legacy.length);
      expect(
        deep.map((r) => r.score),
        `${wl.name} exact scores`,
      ).toEqual(legacy.map((r) => r.score));
      for (let i = 0; i < deep.length; i++) {
        assertValidDeepAssignment(deep[i].assignment, 2, wl.params.allowDuplicates, wl.name);
        const bd = searcher.calculateDeepTreeBreakdown(deep[i].assignment, wl.params.useRaceBonus);
        expect(bd.total, `${wl.name}[${i}] breakdown`).toBe(deep[i].score);
      }
    }
    searcher.clearExcludedCharacters();
  });

  it("matches an independent exact brute-force oracle at depth 3 (allowDuplicates true/false, RB on/off)", () => {
    // 8-character mini pool so exact enumeration of all valid 15-node depth-3 trees is fast and exact
    const pool = [
      "スペシャルウィーク",
      "サイレンススズカ",
      "トウカイテイオー",
      "マルゼンスキー",
      "オグリキャップ",
      "メジロマックイーン",
      "シンボリルドルフ",
      "ゴールドシップ",
    ];
    const root = pool[0];
    const rest = pool.slice(1);
    const excludeOthers = searcher.characters.filter((c) => !pool.includes(c));
    searcher.setExcludedCharacters(excludeOthers, "mini-oracle");

    const computeExactDepth3TopScore = (
      allowDup: boolean,
      useRb: boolean,
    ): Map<string, number> => {
      // Exact max depth-3 score per unordered root parent pair {p1, p2}
      const bestByPair = new Map<string, number>();

      // Precompute exact best 4 leaves (g1,g2,g3,g4) for each valid (child, p1, p2) in pool
      const bestSubtree2 = (c: string, p1: string, p2: string): number => {
        let best = -1;
        for (let a = 0; a < pool.length; a++) {
          const g1 = pool[a];
          if (g1 === c || g1 === p1 || (!allowDup && g1 === p2)) continue;
          for (let b = a + 1; b < pool.length; b++) {
            const g2 = pool[b];
            if (g2 === c || g2 === p1 || (!allowDup && g2 === p2)) continue;
            for (let d = 0; d < pool.length; d++) {
              const g3 = pool[d];
              if (
                g3 === c ||
                g3 === p2 ||
                (!allowDup && (g3 === p1 || g3 === g1 || g3 === g2))
              ) {
                continue;
              }
              for (let e = d + 1; e < pool.length; e++) {
                const g4 = pool[e];
                if (
                  g4 === c ||
                  g4 === p2 ||
                  (!allowDup && (g4 === p1 || g4 === g1 || g4 === g2))
                ) {
                  continue;
                }
                const s = searcher.calculateTreeBreakdown([c, p1, p2, g1, g2, g3, g4], useRb).total;
                if (s > best) best = s;
              }
            }
          }
        }
        return best;
      };

      const sub2Cache = new Map<string, number>();
      const getSub2 = (c: string, p1: string, p2: string): number => {
        const key = `${c}|${p1 < p2 ? p1 : p2}|${p1 < p2 ? p2 : p1}`;
        let v = sub2Cache.get(key);
        if (v === undefined) {
          v = bestSubtree2(c, p1, p2);
          sub2Cache.set(key, v);
        }
        return v;
      };

      for (let i = 0; i < rest.length; i++) {
        const v2 = rest[i];
        for (let j = i + 1; j < rest.length; j++) {
          const v3 = rest[j];
          let pairBest = -1;
          for (let a = 0; a < rest.length; a++) {
            const v4 = rest[a];
            if (v4 === v2 || (!allowDup && v4 === v3)) continue;
            for (let b = a + 1; b < rest.length; b++) {
              const v5 = rest[b];
              if (v5 === v2 || (!allowDup && v5 === v3)) continue;
              const s2 = getSub2(v2, v4, v5);
              if (s2 < 0) continue;
              for (let d = 0; d < rest.length; d++) {
                const v6 = rest[d];
                if (v6 === v3 || (!allowDup && (v6 === v2 || v6 === v4 || v6 === v5))) continue;
                for (let e = d + 1; e < rest.length; e++) {
                  const v7 = rest[e];
                  if (v7 === v3 || (!allowDup && (v7 === v2 || v7 === v4 || v7 === v5))) continue;
                  const s3 = getSub2(v3, v6, v7);
                  if (s3 < 0) continue;
                  const s1 = searcher.calculateTreeBreakdown([root, v2, v3, v4, v5, v6, v7], useRb).total;
                  const total = s1 + s2 + s3;
                  if (total > pairBest) pairBest = total;
                }
              }
            }
          }
          if (pairBest >= 0) {
            const pKey = [v2, v3].sort().join("|");
            bestByPair.set(pKey, pairBest);
          }
        }
      }
      return bestByPair;
    };

    for (const allowDup of [false, true]) {
      for (const useRb of [false, true]) {
        const oracleMap = computeExactDepth3TopScore(allowDup, useRb);
        const oracleSorted = Array.from(oracleMap.values()).sort((a, b) => b - a);
        const topK = 10;

        const actual = searcher.searchPuzzlePath({
          depth: 3,
          rootCharacter: root,
          allowDuplicates: allowDup,
          maxResults: topK,
          maxPerParent: 1,
          useRaceBonus: useRb,
        });

        expect(actual.length, `oracle len dup=${allowDup} rb=${useRb}`).toBe(topK);
        expect(
          actual.map((r) => r.score),
          `oracle scores dup=${allowDup} rb=${useRb}`,
        ).toEqual(oracleSorted.slice(0, topK));

        for (const r of actual) {
          assertValidDeepAssignment(r.assignment, 3, allowDup, `oracle dup=${allowDup} rb=${useRb}`);
          const bd = searcher.calculateDeepTreeBreakdown(r.assignment, useRb);
          expect(bd.total).toBe(r.score);
          const subScores = searcher.calculateSubtreeScores(r.assignment, useRb);
          expect(subScores).toEqual(bd.subtrees.map((s) => s.breakdown.total));
        }
      }
    }

    searcher.clearExcludedCharacters();
  });

  for (const depth of [3, 4, 5, 6]) {
    for (const allowDuplicates of [true, false]) {
      it(`solves depth=${depth} allowDuplicates=${allowDuplicates} on full live roster accurately`, () => {
        const live = new CompatibilitySearcher(liveSourceKt, DEFAULT_G1_RACES);
        const root = "ホッコータルマエ";
        const t0 = performance.now();
        const res = live.searchPuzzlePath({
          depth,
          rootCharacter: root,
          allowDuplicates,
          maxResults: 10,
          maxPerParent: 1,
          useRaceBonus: true,
          timeLimitSec: 5,
        });
        const ms = performance.now() - t0;
        console.log(
          `[Deep Benchmark] depth=${depth} (${getNodeCountForDepth(depth)} nodes, ${getSubtreeCountForDepth(depth)} subtrees) dup=${allowDuplicates}: ${ms.toFixed(1)} ms, count=${res.length}, top=${res[0]?.score}`,
        );

        expect(res.length, `depth=${depth} dup=${allowDuplicates} count`).toBe(10);
        const seenParentPairs = new Set<string>();
        for (let i = 0; i < res.length; i++) {
          const item = res[i];
          if (i > 0) {
            expect(res[i - 1].score).toBeGreaterThanOrEqual(item.score);
          }
          assertValidDeepAssignment(
            item.assignment,
            depth,
            allowDuplicates,
            `live d=${depth} dup=${allowDuplicates}[${i}]`,
          );
          const pKey = [item.assignment[1], item.assignment[2]].sort().join("|");
          expect(seenParentPairs.has(pKey), `maxPerParent=1 violated for ${pKey}`).toBe(false);
          seenParentPairs.add(pKey);

          const bd = live.calculateDeepTreeBreakdown(item.assignment, true);
          expect(bd.total).toBe(item.score);
          expect(bd.subtrees.length).toBe(getSubtreeCountForDepth(depth));
          const fastScores = live.calculateSubtreeScores(item.assignment, true);
          expect(fastScores).toEqual(bd.subtrees.map((s) => s.breakdown.total));
        }
      });
    }
  }

  it("allows 3-generation loop reuse (child === great-grandparent) even when allowDuplicates=false", () => {
    const live = new CompatibilitySearcher(liveSourceKt, DEFAULT_G1_RACES);
    const root = "スペシャルウィーク";
    const res = live.searchPuzzlePath({
      depth: 3,
      rootCharacter: root,
      partialNodes: { 8: root },
      allowDuplicates: false,
      maxResults: 5,
      maxPerParent: 1,
      useRaceBonus: false,
    });
    expect(res.length).toBe(5);
    for (const r of res) {
      expect(r.assignment[0]).toBe(root);
      expect(r.assignment[7]).toBe(root); // Node 8 (great-grandparent) === Node 1 (child)
      assertValidDeepAssignment(r.assignment, 3, false, "3-gen loop");
      expect(live.calculateDeepTreeBreakdown(r.assignment, false).total).toBe(r.score);
    }
  });

  it("validates arbitrary-depth topology helpers, grafting, validation, and URL hash sharing", () => {
    expect(getNodeCountForDepth(2)).toBe(7);
    expect(getNodeCountForDepth(3)).toBe(15);
    expect(getNodeCountForDepth(6)).toBe(127);
    expect(getSubtreeCountForDepth(2)).toBe(1);
    expect(getSubtreeCountForDepth(3)).toBe(3);
    expect(getSubtreeCountForDepth(6)).toBe(31);
    expect(getDepthFromNodeCount(7)).toBe(2);
    expect(getDepthFromNodeCount(15)).toBe(3);
    expect(getDepthFromNodeCount(127)).toBe(6);
    expect(getDepthFromNodeCount(10)).toBe(-1);
    expect(getNodeDepth(1)).toBe(0);
    expect(getNodeDepth(2)).toBe(1);
    expect(getNodeDepth(7)).toBe(2);
    expect(getNodeDepth(8)).toBe(3);

    // Grafting: depth-2 result dropped onto Parent 1 (node 2) populates nodes 2, 4, 5, 8, 9, 10, 11
    expect(mapGraftNode(2, 1)).toBe(2);
    expect(mapGraftNode(2, 2)).toBe(4);
    expect(mapGraftNode(2, 3)).toBe(5);
    expect(mapGraftNode(2, 4)).toBe(8);
    expect(mapGraftNode(2, 7)).toBe(11);
    expect(getGraftTargetNodes(2, 2, 3)).toEqual([2, 4, 5, 8, 9, 10, 11]);
    expect(getGraftTargetNodes(3, 2, 3)).toEqual([3, 6, 7, 12, 13, 14, 15]);

    // Validation at depth 3: child === great-grandparent (1 === 8) is valid; parent === great-grandparent (2 === 8) is invalid
    const okLoop = validateTreeSelection(3, { 1: "A", 2: "B", 4: "C", 8: "A" });
    expect(okLoop.isValid).toBe(true);
    expect(okLoop.errorNodes.size).toBe(0);

    const badDepth2 = validateTreeSelection(3, { 1: "A", 2: "B", 4: "C", 8: "B" });
    expect(badDepth2.isValid).toBe(false);
    expect(badDepth2.errorNodes.has(2)).toBe(true);
    expect(badDepth2.errorNodes.has(8)).toBe(true);

    // Rank summary
    const summary = summarizeSubtreeRanks([210, 120, 40]);
    expect(summary).toEqual({
      doubleCircle: 1,
      circleDot: 1,
      triangle: 1,
      ranks: ["double-circle", "circle-dot", "triangle"],
    });

    // URL hash roundtrip: depth 2 omits depth for backward compat; depth 3 preserves depth & node 8..15
    const h2 = encodeSearchStateToHash({ depth: 2, root: "ホッコータルマエ", fixed: { 2: "オグリキャップ" } });
    expect(decodeSearchStateFromHash(h2)).toEqual({
      root: "ホッコータルマエ",
      fixed: { 2: "オグリキャップ" },
    });

    const h3 = encodeSearchStateToHash({
      depth: 3,
      root: "ホッコータルマエ",
      fixed: { 2: "オグリキャップ", 8: "ホッコータルマエ", 15: "ワンダーアキュート" },
    });
    expect(decodeSearchStateFromHash(h3)).toEqual({
      depth: 3,
      root: "ホッコータルマエ",
      fixed: { 2: "オグリキャップ", 8: "ホッコータルマエ", 15: "ワンダーアキュート" },
    });
  });

  it("enumerates distinct deeper leaf variants when maxPerParent > 1 with nodes 1..7 fixed", () => {
    const live = new CompatibilitySearcher(liveSourceKt, DEFAULT_G1_RACES);
    const res = live.searchPuzzlePath({
      depth: 3,
      rootCharacter: "ホッコータルマエ",
      partialNodes: {
        2: "オグリキャップ",
        3: "コパノリッキー",
        4: "ワンダーアキュート",
        5: "スマートファルコン",
        6: "アグネスデジタル",
        7: "エスポワールシチー",
      },
      allowDuplicates: false,
      maxResults: 5,
      maxPerParent: 5,
      useRaceBonus: true,
    });

    expect(res.length).toBe(5);
    const seen = new Set<string>();
    for (let i = 0; i < res.length; i++) {
      const r = res[i];
      if (i > 0) expect(res[i - 1].score).toBeGreaterThanOrEqual(r.score);
      expect(r.assignment.slice(0, 7)).toEqual([
        "ホッコータルマエ",
        "オグリキャップ",
        "コパノリッキー",
        "ワンダーアキュート",
        "スマートファルコン",
        "アグネスデジタル",
        "エスポワールシチー",
      ]);
      assertValidDeepAssignment(r.assignment, 3, false, `deep-variants[${i}]`);
      const bd = live.calculateDeepTreeBreakdown(r.assignment, true);
      expect(bd.total).toBe(r.score);
      const key = r.assignment.join("|");
      expect(seen.has(key)).toBe(false);
      seen.add(key);
    }
  });

  it("evaluates partial board subtrees and preserves deep fixed/domain slot constraints", () => {
    const live = new CompatibilitySearcher(liveSourceKt, DEFAULT_G1_RACES);
    const deepDom = ["スペシャルウィーク", "サイレンススズカ", "トウカイテイオー"];
    const res = live.searchPuzzlePath({
      depth: 3,
      rootCharacter: "ホッコータルマエ",
      partialNodes: { 3: "オグリキャップ", 12: "メジロマックイーン" },
      domainNodes: { 8: deepDom },
      allowDuplicates: false,
      maxResults: 5,
      maxPerParent: 1,
      useRaceBonus: true,
    });

    expect(res.length).toBe(5);
    for (const r of res) {
      expect(r.assignment[2]).toBe("オグリキャップ");
      expect(r.assignment[11]).toBe("メジロマックイーン");
      expect(deepDom).toContain(r.assignment[7]);
      assertValidDeepAssignment(r.assignment, 3, false, "deep-constrained");
      const bd = live.calculateDeepTreeBreakdown(r.assignment, true);
      expect(bd.total).toBe(r.score);
    }

    // Live partial board evaluation: fill subtree 1 (nodes 1..7) and subtree 2 (nodes 2,4,5,8..11), leave 12..15 empty
    const top = res[0].assignment;
    const partialFixed: Record<number, string> = {};
    for (let u = 1; u <= 11; u++) {
      partialFixed[u] = top[u - 1];
    }
    const evaluated = live.evaluatePartialTreeSubtrees(3, partialFixed, true);
    const fullScores = live.calculateSubtreeScores(top, true);
    expect(evaluated[1]).toBe(fullScores[0]);
    expect(evaluated[2]).toBe(fullScores[1]);
    expect(evaluated[3]).toBeUndefined(); // nodes 12..15 not filled
  });
});

describe("Search Objectives (total / child-first / min-151)", () => {
  function compareObjectiveKey(
    objective: "total" | "child-first" | "min-151",
    subsA: readonly number[],
    totA: number,
    subsB: readonly number[],
    totB: number,
  ): number {
    if (objective === "total") return totB - totA;
    if (objective === "child-first") {
      if (subsB[0] !== subsA[0]) return subsB[0] - subsA[0];
      return totB - totA;
    }
    const cA = subsA.filter((s) => s >= 151).length;
    const cB = subsB.filter((s) => s >= 151).length;
    if (cB !== cA) return cB - cA;
    const sumCapA = subsA.reduce((acc, s) => acc + Math.min(s, 151), 0);
    const sumCapB = subsB.reduce((acc, s) => acc + Math.min(s, 151), 0);
    if (sumCapB !== sumCapA) return sumCapB - sumCapA;
    return totB - totA;
  }

  function bruteForceDepth3Objective(
    searcher: CompatibilitySearcher,
    root: string,
    pool: readonly string[],
    allowDuplicates: boolean,
    useRaceBonus: boolean,
    objective: "total" | "child-first" | "min-151",
    maxPerParent: number | null,
    maxResults: number,
  ): Array<{ score: number; subs: number[]; pairKey: string }> {
    const canonLeaf = (a: string, b: string): [string, string] => (a < b ? [a, b] : [b, a]);
    const validPairs = (u: string, x: string): Array<[string, string]> => {
      const out: Array<[string, string]> = [];
      for (let i = 0; i < pool.length; i++) {
        const g1 = pool[i];
        if (g1 === u || g1 === x) continue;
        for (let j = i + 1; j < pool.length; j++) {
          const g2 = pool[j];
          if (g2 === u || g2 === x) continue;
          out.push(canonLeaf(g1, g2));
        }
      }
      return out;
    };

    const sub2ScoresCache = new Map<string, number[]>();
    const getSub2Scores = (c: string, p1: string, p2: string): number[] => {
      const key = `${c}|${p1 < p2 ? p1 : p2}|${p1 < p2 ? p2 : p1}`;
      let list = sub2ScoresCache.get(key);
      if (list !== undefined) return list;

      const scores: number[] = [];
      for (let a = 0; a < pool.length; a++) {
        const g1 = pool[a];
        if (g1 === c || g1 === p1 || (!allowDuplicates && g1 === p2)) continue;
        for (let b = a + 1; b < pool.length; b++) {
          const g2 = pool[b];
          if (g2 === c || g2 === p1 || (!allowDuplicates && g2 === p2)) continue;
          for (let d = 0; d < pool.length; d++) {
            const g3 = pool[d];
            if (
              g3 === c ||
              g3 === p2 ||
              (!allowDuplicates && (g3 === p1 || g3 === g1 || g3 === g2))
            ) {
              continue;
            }
            for (let e = d + 1; e < pool.length; e++) {
              const g4 = pool[e];
              if (
                g4 === c ||
                g4 === p2 ||
                (!allowDuplicates && (g4 === p1 || g4 === g1 || g4 === g2))
              ) {
                continue;
              }
              scores.push(searcher.calculateTreeBreakdown([c, p1, p2, g1, g2, g3, g4], useRaceBonus).total);
            }
          }
        }
      }
      scores.sort((a, b) => b - a);
      const keep = maxPerParent === 1 ? scores.slice(0, 1) : scores.slice(0, maxResults);
      sub2ScoresCache.set(key, keep);
      return keep;
    };

    const allTrees: Array<{ score: number; subs: number[]; pairKey: string }> = [];
    for (let i2 = 0; i2 < pool.length; i2++) {
      const p1 = pool[i2];
      if (p1 === root) continue;
      for (let i3 = i2 + 1; i3 < pool.length; i3++) {
        const p2 = pool[i3];
        if (p2 === root) continue;
        const leftG = validPairs(root, p1);
        const rightG = validPairs(root, p2);
        const pairKey = p1 < p2 ? `${p1}|${p2}` : `${p2}|${p1}`;

        for (const [g1, g2] of leftG) {
          if (!allowDuplicates && (g1 === p2 || g2 === p2)) continue;
          const s2List = getSub2Scores(p1, g1, g2);
          if (s2List.length === 0) continue;
          for (const [g3, g4] of rightG) {
            if (
              !allowDuplicates &&
              (g3 === p1 || g4 === p1 || g3 === g1 || g3 === g2 || g4 === g1 || g4 === g2)
            ) {
              continue;
            }
            const s3List = getSub2Scores(p2, g3, g4);
            if (s3List.length === 0) continue;
            const s1 = searcher.calculateTreeBreakdown([root, p1, p2, g1, g2, g3, g4], useRaceBonus).total;

            for (let li = 0; li < s2List.length; li++) {
              const s2 = s2List[li];
              for (let ri = 0; ri < s3List.length; ri++) {
                const s3 = s3List[ri];
                allTrees.push({ score: s1 + s2 + s3, subs: [s1, s2, s3], pairKey });
              }
            }
          }
        }
      }
    }

    allTrees.sort((a, b) => compareObjectiveKey(objective, a.subs, a.score, b.subs, b.score));
    if (maxPerParent === null) return allTrees.slice(0, maxResults);

    const out: Array<{ score: number; subs: number[]; pairKey: string }> = [];
    const perPair = new Map<string, number>();
    for (const t of allTrees) {
      const cnt = perPair.get(t.pairKey) ?? 0;
      if (cnt >= maxPerParent) continue;
      perPair.set(t.pairKey, cnt + 1);
      out.push(t);
      if (out.length >= maxResults) break;
    }
    return out;
  }

  it("matches depth-3 brute-force oracle EXACTLY for child-first and min-151 (dup=false/true, mpp=1/null)", () => {
    const live = new CompatibilitySearcher(liveSourceKt, DEFAULT_G1_RACES);
    // Small mixed roster (dirt/sprint + turf) so subtrees straddle 151!
    const pool = [
      "スマートファルコン",
      "ハルウララ",
      "サクラバクシンオー",
      "エルコンドルパサー",
      "グラスワンダー",
      "オグリキャップ",
      "セイウンスカイ",
    ];
    const excluded = live.characters.filter((c) => !pool.includes(c));
    live.setExcludedCharacters(excluded, "tiny-oracle");

    for (const useRaceBonus of [false, true]) {
      live.setUseRaceBonus(useRaceBonus);
      for (const allowDuplicates of [false, true]) {
        for (const maxPerParent of [1, null] as const) {
          for (const objective of ["child-first", "min-151"] as const) {
            const expected = bruteForceDepth3Objective(
              live,
              "スマートファルコン",
              pool,
              allowDuplicates,
              useRaceBonus,
              objective,
              maxPerParent,
              6,
            );
            const actual = live.searchPuzzlePath({
              depth: 3,
              rootCharacter: "スマートファルコン",
              allowDuplicates,
              maxResults: 6,
              maxPerParent,
              useRaceBonus,
              objective,
            });
            expect(actual.length).toBe(expected.length);
            for (let i = 0; i < actual.length; i++) {
              const r = actual[i];
              assertValidDeepAssignment(r.assignment, 3, allowDuplicates, `${objective}[${i}]`);
              const bd = live.calculateDeepTreeBreakdown(r.assignment, useRaceBonus);
              expect(r.score).toBe(bd.total);
              const subs = live.calculateSubtreeScores(r.assignment, useRaceBonus);
              const cmp = compareObjectiveKey(
                objective,
                subs,
                r.score,
                expected[i].subs,
                expected[i].score,
              );
              expect(
                cmp,
                `mismatch obj=${objective} rb=${useRaceBonus} dup=${allowDuplicates} mpp=${maxPerParent} rank=${i}: actual=(${subs.join(",")};${r.score}) expected=(${expected[i].subs.join(",")};${expected[i].score})`,
              ).toBe(0);
            }
          }
        }
      }
    }
  }, 20000);

  it("matches depth-2 legacy solver identically across all 3 objectives", () => {
    const live = new CompatibilitySearcher(liveSourceKt, DEFAULT_G1_RACES);
    const base = live.searchPuzzlePath({
      depth: 2,
      rootCharacter: "スマートファルコン",
      allowDuplicates: false,
      maxResults: 5,
      maxPerParent: 1,
      useRaceBonus: false,
      objective: "total",
    });
    for (const objective of ["child-first", "min-151"] as const) {
      const res = live.searchPuzzlePath({
        depth: 2,
        rootCharacter: "スマートファルコン",
        allowDuplicates: false,
        maxResults: 5,
        maxPerParent: 1,
        useRaceBonus: false,
        objective,
      });
      expect(res.map((r) => r.score)).toEqual(base.map((r) => r.score));
    }
  });

  it("solves depth-6 full live roster for child-first and min-151 on Smart Falcon & Haru Urara", () => {
    const live = new CompatibilitySearcher(liveSourceKt, DEFAULT_G1_RACES);

    // 1. Smart Falcon (rb=false): d2Max = 239; total #1 drops S(1) below 151!
    const sfD2 = live.searchPuzzlePath({
      depth: 2,
      rootCharacter: "スマートファルコン",
      allowDuplicates: false,
      maxResults: 1,
      maxPerParent: 1,
      useRaceBonus: false,
    })[0].score;

    const t0 = performance.now();
    const sfChildFirst = live.searchPuzzlePath({
      depth: 6,
      rootCharacter: "スマートファルコン",
      allowDuplicates: false,
      maxResults: 10,
      maxPerParent: 1,
      useRaceBonus: false,
      objective: "child-first",
    });
    const tCf = performance.now() - t0;
    expect(sfChildFirst.length).toBe(10);
    const sfCfSubs0 = live.calculateSubtreeScores(sfChildFirst[0].assignment, false);
    console.log(
      `[Objective Bench] SF depth=6 child-first dup=false rb=false: ${tCf.toFixed(1)} ms, top=(S1=${sfCfSubs0[0]}, tot=${sfChildFirst[0].score})`,
    );
    expect(sfCfSubs0[0]).toBe(sfD2);
    for (let i = 0; i < sfChildFirst.length; i++) {
      assertValidDeepAssignment(sfChildFirst[i].assignment, 6, false, `sf-cf[${i}]`);
      expect(sfChildFirst[i].score).toBe(
        live.calculateDeepTreeBreakdown(sfChildFirst[i].assignment, false).total,
      );
      if (i > 0) {
        const prevS1 = live.calculateSubtreeScores(sfChildFirst[i - 1].assignment, false)[0];
        const currS1 = live.calculateSubtreeScores(sfChildFirst[i].assignment, false)[0];
        expect(prevS1).toBeGreaterThanOrEqual(currS1);
      }
    }

    const t1 = performance.now();
    const sfMin151 = live.searchPuzzlePath({
      depth: 6,
      rootCharacter: "スマートファルコン",
      allowDuplicates: false,
      maxResults: 10,
      maxPerParent: 1,
      useRaceBonus: false,
      objective: "min-151",
    });
    const tM1 = performance.now() - t1;
    expect(sfMin151.length).toBe(10);
    const sfM1Subs0 = live.calculateSubtreeScores(sfMin151[0].assignment, false);
    console.log(
      `[Objective Bench] SF depth=6 min-151 dup=false rb=false: ${tM1.toFixed(1)} ms, top=(S1=${sfM1Subs0[0]}, >=151=${sfM1Subs0.filter((x) => x >= 151).length}/31, tot=${sfMin151[0].score})`,
    );
    expect(sfM1Subs0.filter((x) => x >= 151).length).toBe(31);
    expect(sfMin151[0].score).toBeGreaterThanOrEqual(sfChildFirst[0].score);
    assertValidDeepAssignment(sfMin151[0].assignment, 6, false, "sf-min151[0]");
    expect(sfMin151[0].score).toBe(
      live.calculateDeepTreeBreakdown(sfMin151[0].assignment, false).total,
    );

    // 2. Haru Urara (rb=false): d2Max = 131 < 151 -> Option A pulls S(1) all the way up to 131!
    const huD2 = live.searchPuzzlePath({
      depth: 2,
      rootCharacter: "ハルウララ",
      allowDuplicates: false,
      maxResults: 1,
      maxPerParent: 1,
      useRaceBonus: false,
    })[0].score;
    const t2 = performance.now();
    const huMin151 = live.searchPuzzlePath({
      depth: 6,
      rootCharacter: "ハルウララ",
      allowDuplicates: false,
      maxResults: 5,
      maxPerParent: 1,
      useRaceBonus: false,
      objective: "min-151",
    });
    const tHu = performance.now() - t2;
    const huSubs0 = live.calculateSubtreeScores(huMin151[0].assignment, false);
    console.log(
      `[Objective Bench] Haru depth=6 min-151 dup=false rb=false: ${tHu.toFixed(1)} ms, top=(S1=${huSubs0[0]}/${huD2}, >=151=${huSubs0.filter((x) => x >= 151).length}/31, tot=${huMin151[0].score})`,
    );
    expect(huSubs0.filter((x) => x >= 151).length).toBe(30);
    expect(huSubs0[0]).toBe(huD2);

    // 3. Haru Urara (rb=true): d2Max = 207 >= 151 -> reaches ALL 31/31 subtrees >= 151!
    const t3 = performance.now();
    const huRbMin151 = live.searchPuzzlePath({
      depth: 6,
      rootCharacter: "ハルウララ",
      allowDuplicates: false,
      maxResults: 5,
      maxPerParent: 1,
      useRaceBonus: true,
      objective: "min-151",
    });
    const tHuRb = performance.now() - t3;
    const huRbSubs0 = live.calculateSubtreeScores(huRbMin151[0].assignment, true);
    console.log(
      `[Objective Bench] Haru depth=6 min-151 dup=false rb=true: ${tHuRb.toFixed(1)} ms, top=(S1=${huRbSubs0[0]}, >=151=${huRbSubs0.filter((x) => x >= 151).length}/31, tot=${huRbMin151[0].score})`,
    );
    expect(huRbSubs0.filter((x) => x >= 151).length).toBe(31);
  }, 30000);

  it("round-trips objective in URL hash and omits default 'total'", () => {
    const hashTotal = encodeSearchStateToHash({
      depth: 4,
      objective: "total",
      root: "スマートファルコン",
    });
    expect(decodeSearchStateFromHash(hashTotal)?.objective).toBeUndefined();

    const hashCf = encodeSearchStateToHash({
      depth: 4,
      objective: "child-first",
      root: "スマートファルコン",
    });
    expect(decodeSearchStateFromHash(hashCf)?.objective).toBe("child-first");

    const hashM1 = encodeSearchStateToHash({
      depth: 6,
      objective: "min-151",
      root: "ハルウララ",
    });
    expect(decodeSearchStateFromHash(hashM1)?.objective).toBe("min-151");
  });
});
