/** Promise-based main-thread client for the CompatibilitySearcher Web Worker. */

import { CompatibilitySearcher } from "./searcher";
import type {
  DeepScoreBreakdown,
  G1RaceMap,
  ScoreBreakdown,
  SearchPuzzlePathOptions,
  SearchResult,
  TreeNodeId,
} from "./types";
import type { EngineWorkerRequest, EngineWorkerResponse } from "./worker";

type EngineWorkerSuccessResponse = Extract<EngineWorkerResponse, { ok: true }>;
type EngineWorkerRequestPayload =
  | Omit<Extract<EngineWorkerRequest, { type: "init" }>, "id">
  | Omit<Extract<EngineWorkerRequest, { type: "reloadSource" }>, "id">
  | Omit<Extract<EngineWorkerRequest, { type: "setRaceMap" }>, "id">
  | Omit<Extract<EngineWorkerRequest, { type: "setUseRaceBonus" }>, "id">
  | Omit<Extract<EngineWorkerRequest, { type: "setExcluded" }>, "id">
  | Omit<Extract<EngineWorkerRequest, { type: "search" }>, "id">
  | Omit<Extract<EngineWorkerRequest, { type: "breakdown" }>, "id">
  | Omit<Extract<EngineWorkerRequest, { type: "deepBreakdown" }>, "id">
  | Omit<Extract<EngineWorkerRequest, { type: "evaluateBoard" }>, "id">;

interface PendingRequest {
  resolve: (res: EngineWorkerSuccessResponse) => void;
  reject: (err: Error) => void;
}

export interface SearchResponse {
  results: SearchResult[];
  /** Individual depth-2 subtree scores parallel to results[] */
  subtreeScores: number[][];
  elapsedMs: number;
}

export interface InitResponse {
  characters: string[];
  elementScoreCount: number;
}

/**
 * Abstracts Web Worker communication behind a clean async API.
 * Falls back transparently to in-thread execution when Worker is unavailable (e.g. Node tests).
 */
export class EngineClient {
  private worker: Worker | null = null;
  private directSearcher: CompatibilitySearcher | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingRequest>();

  private lastInitConfig: {
    sourceContent: string;
    g1Races: G1RaceMap;
    useRaceBonus: boolean;
    excluded: string[];
    profileName: string | null;
  } | null = null;

  constructor(private readonly preferWorker = true) {
    if (this.preferWorker && typeof Worker !== "undefined") {
      this.spawnWorker();
    }
  }

  private spawnWorker(): void {
    this.worker = new Worker(new URL("./worker.ts", import.meta.url), {
      type: "module",
    });
    this.worker.onmessage = (event: MessageEvent<EngineWorkerResponse>) => {
      const msg = event.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg);
      } else {
        entry.reject(new Error(msg.error));
      }
    };
    this.worker.onerror = (err) => {
      const error = new Error(err.message || "Search worker crashed.");
      for (const entry of this.pending.values()) {
        entry.reject(error);
      }
      this.pending.clear();
    };
  }

  private send<P extends EngineWorkerRequestPayload>(
    payload: P,
  ): Promise<Extract<EngineWorkerSuccessResponse, { type: P["type"] }>> {
    if (!this.worker) {
      return Promise.reject(new Error("Worker is not available."));
    }
    const id = this.nextId++;
    // Strip any reactive UI proxies (e.g. Svelte 5 $state / Vue reactive) before postMessage structured clone.
    const req = JSON.parse(
      JSON.stringify({ ...payload, id }),
    ) as unknown as EngineWorkerRequest;
    return new Promise((resolve, reject) => {
      this.pending.set(id, {
        resolve: (res) =>
          resolve(res as Extract<EngineWorkerSuccessResponse, { type: P["type"] }>),
        reject,
      });
      try {
        this.worker!.postMessage(req);
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async init(params: {
    sourceContent: string;
    g1Races: G1RaceMap;
    useRaceBonus: boolean;
    excluded: string[];
    profileName: string | null;
  }): Promise<InitResponse> {
    this.lastInitConfig = { ...params };
    if (this.worker) {
      const res = await this.send({ type: "init", ...params });
      return {
        characters: res.characters,
        elementScoreCount: res.elementScoreCount,
      };
    }
    this.directSearcher = new CompatibilitySearcher(params.sourceContent, params.g1Races);
    this.directSearcher.setUseRaceBonus(params.useRaceBonus);
    this.directSearcher.setExcludedCharacters(params.excluded, params.profileName);
    return {
      characters: this.directSearcher.characters.slice(),
      elementScoreCount: this.directSearcher.elementScores.size,
    };
  }

  async reloadSource(sourceContent: string): Promise<InitResponse> {
    if (this.lastInitConfig) {
      this.lastInitConfig.sourceContent = sourceContent;
    }
    if (this.worker) {
      const res = await this.send({ type: "reloadSource", sourceContent });
      return {
        characters: res.characters,
        elementScoreCount: res.elementScoreCount,
      };
    }
    if (!this.directSearcher) throw new Error("Engine not initialized.");
    this.directSearcher.loadFromSource(sourceContent);
    return {
      characters: this.directSearcher.characters.slice(),
      elementScoreCount: this.directSearcher.elementScores.size,
    };
  }

  async setRaceMap(g1Races: G1RaceMap): Promise<void> {
    if (this.lastInitConfig) {
      this.lastInitConfig.g1Races = g1Races;
    }
    if (this.worker) {
      await this.send({ type: "setRaceMap", g1Races });
      return;
    }
    this.directSearcher?.setG1RaceMap(g1Races);
  }

  async setUseRaceBonus(enabled: boolean): Promise<void> {
    if (this.lastInitConfig) {
      this.lastInitConfig.useRaceBonus = enabled;
    }
    if (this.worker) {
      await this.send({ type: "setUseRaceBonus", enabled });
      return;
    }
    this.directSearcher?.setUseRaceBonus(enabled);
  }

  async setExcluded(excluded: string[], profileName: string | null): Promise<string[]> {
    if (this.lastInitConfig) {
      this.lastInitConfig.excluded = excluded;
      this.lastInitConfig.profileName = profileName;
    }
    if (this.worker) {
      const res = await this.send({ type: "setExcluded", excluded, profileName });
      return res.availableCharacters;
    }
    if (!this.directSearcher) return [];
    this.directSearcher.setExcludedCharacters(excluded, profileName);
    return this.directSearcher.getAvailableCharacters();
  }

  async search(options: SearchPuzzlePathOptions): Promise<SearchResponse> {
    if (this.worker) {
      const res = await this.send({ type: "search", options });
      return {
        results: res.results,
        subtreeScores:
          res.subtreeScores ??
          res.results.map((r) => [r.score]),
        elapsedMs: res.elapsedMs,
      };
    }
    if (!this.directSearcher) throw new Error("Engine not initialized.");
    const t0 = performance.now();
    const results = this.directSearcher.searchPuzzlePath(options);
    const elapsedMs = performance.now() - t0;
    const subtreeScores = results.map((r) =>
      this.directSearcher!.calculateSubtreeScores(r.assignment, options.useRaceBonus),
    );
    return { results, subtreeScores, elapsedMs };
  }

  async breakdown(
    assignment: readonly string[],
    useRaceBonus?: boolean,
  ): Promise<ScoreBreakdown> {
    if (this.worker) {
      const res = await this.send({ type: "breakdown", assignment, useRaceBonus });
      return res.breakdown;
    }
    if (!this.directSearcher) throw new Error("Engine not initialized.");
    return this.directSearcher.calculateTreeBreakdown(assignment, useRaceBonus);
  }

  async deepBreakdown(
    assignment: readonly string[],
    useRaceBonus?: boolean,
  ): Promise<DeepScoreBreakdown> {
    if (this.worker) {
      const res = await this.send({ type: "deepBreakdown", assignment, useRaceBonus });
      return res.breakdown;
    }
    if (!this.directSearcher) throw new Error("Engine not initialized.");
    return this.directSearcher.calculateDeepTreeBreakdown(assignment, useRaceBonus);
  }

  async evaluateBoard(
    depth: number,
    fixedNodes: Partial<Record<TreeNodeId, string>>,
    useRaceBonus?: boolean,
  ): Promise<Record<number, number>> {
    if (this.worker) {
      const res = await this.send({
        type: "evaluateBoard",
        depth,
        fixedNodes,
        useRaceBonus,
      });
      return res.scores;
    }
    if (!this.directSearcher) throw new Error("Engine not initialized.");
    return this.directSearcher.evaluatePartialTreeSubtrees(
      depth,
      fixedNodes,
      useRaceBonus,
    );
  }

  /**
   * Abort any in-flight search immediately by restarting the worker with the last config.
   */
  async abortAndRestart(): Promise<void> {
    if (!this.worker) return;
    this.worker.terminate();
    for (const entry of this.pending.values()) {
      entry.reject(new Error("Search aborted."));
    }
    this.pending.clear();
    this.spawnWorker();
    if (this.lastInitConfig) {
      await this.init(this.lastInitConfig);
    }
  }

  dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.directSearcher = null;
  }
}
