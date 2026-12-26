import { describe, expect, it } from "vitest";
import { computeTreeLayoutMetrics } from "../src/ui/extend/treeUiHelpers";

describe("computeTreeLayoutMetrics (Option 3 hybrid adaptive layout)", () => {
  it("unifies depth 2-4 vertical CJK cardW and gap with English/Korean on 1920px", () => {
    for (const depth of [2, 3, 4]) {
      const cjk = computeTreeLayoutMetrics({
        depth,
        containerWidth: 1920,
        vertical: true,
        compact: false,
      });
      const latin = computeTreeLayoutMetrics({
        depth,
        containerWidth: 1920,
        vertical: false,
        compact: false,
      });
      expect(cjk.cardW, `depth=${depth} cardW`).toBe(54);
      expect(latin.cardW, `depth=${depth} latin cardW`).toBe(54);
      expect(cjk.gap, `depth=${depth} gap`).toBe(latin.gap);
      expect(cjk.useFullRoleLabel).toBe(true);
      expect(cjk.logicalW).toBeLessThanOrEqual(1920);
    }
  });

  it("uses 36px linear midpoint at depth 5 and gently widens depth 6 (18..24px) on wide viewports", () => {
    const d5 = computeTreeLayoutMetrics({
      depth: 5,
      containerWidth: 1920,
      vertical: true,
      compact: false,
    });
    expect(d5.cardW).toBe(36);
    expect(d5.gap).toBe(12);
    expect(d5.useFullRoleLabel).toBe(true);
    expect(d5.logicalW).toBeLessThanOrEqual(1920);

    const d6Wide = computeTreeLayoutMetrics({
      depth: 6,
      containerWidth: 1920,
      vertical: true,
      compact: false,
    });
    expect(d6Wide.cardW).toBeGreaterThanOrEqual(18);
    expect(d6Wide.cardW).toBeLessThanOrEqual(24);
    expect(d6Wide.gap).toBeGreaterThanOrEqual(0);
    expect(d6Wide.useFullRoleLabel).toBe(false);
    expect(d6Wide.logicalW).toBeLessThanOrEqual(1920);
  });

  it("falls back to shared hairline borders (gap = -1) on narrow viewports", () => {
    const d6Narrow = computeTreeLayoutMetrics({
      depth: 6,
      containerWidth: 900,
      vertical: true,
      compact: false,
    });
    expect(d6Narrow.cardW).toBe(18);
    expect(d6Narrow.gap).toBe(-1);
    expect(d6Narrow.leafStep).toBe(17);

    const compactNarrow = computeTreeLayoutMetrics({
      depth: 6,
      containerWidth: 340,
      vertical: true,
      compact: true,
    });
    expect(compactNarrow.cardW).toBe(16);
    expect(compactNarrow.gap).toBe(-1);
    expect(compactNarrow.leafStep).toBe(15);
  });

  it("fluidly widens compact sidebar preview cards and gaps as sidebar width increases", () => {
    const small = computeTreeLayoutMetrics({
      depth: 4,
      containerWidth: 340,
      vertical: true,
      compact: true,
    });
    const medium = computeTreeLayoutMetrics({
      depth: 4,
      containerWidth: 600,
      vertical: true,
      compact: true,
    });
    const wide = computeTreeLayoutMetrics({
      depth: 4,
      containerWidth: 1100,
      vertical: true,
      compact: true,
    });

    expect(medium.cardW).toBeGreaterThan(small.cardW);
    expect(wide.cardW).toBeGreaterThan(medium.cardW);
    expect(wide.cardW).toBe(46);
    expect(wide.gap).toBeGreaterThan(small.gap);
    expect(wide.useFullRoleLabel).toBe(true);
    expect(small.logicalW).toBeLessThanOrEqual(340);
    expect(medium.logicalW).toBeLessThanOrEqual(600);
    expect(wide.logicalW).toBeLessThanOrEqual(1100);
  });
});
