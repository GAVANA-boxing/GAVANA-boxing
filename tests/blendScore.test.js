import { describe, it, expect } from "vitest";
import { blendScore, computeFinalScore, SCORE_WEIGHTS } from "@/lib/mediapipePoseMetrics";

describe("blendScore — only measured parts count", () => {
  it("weights sum to 1", () => {
    expect(Object.values(SCORE_WEIGHTS).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });
  it("all parts measured → the weighted mean on a 0–10 scale", () => {
    expect(blendScore({ punchQuality: 80, guard: 60, rhythm: 40, pose: 100 })).toBe(7.2);
  });
  it("a missing part is left out, never replaced by 50", () => {
    // punch 90 alone must read 9.0 — with the old fill-ins (50/50/70/50) it read 5.9
    expect(blendScore({ punchQuality: 90, guard: null, rhythm: null, pose: null })).toBe(9);
    expect(blendScore({ punchQuality: 20, guard: null, rhythm: null, pose: null })).toBe(2);
  });
  it("nothing measured → null (no score), not a number", () => {
    expect(blendScore({})).toBeNull();
    expect(blendScore({ punchQuality: null, guard: undefined })).toBeNull();
  });
  it("values are clamped to 0–100", () => {
    expect(blendScore({ punchQuality: 400 })).toBe(10);
    expect(blendScore({ punchQuality: -5 })).toBe(0);
  });
});

describe("computeFinalScore", () => {
  const bi = (scores) => ({ scores });
  it("how well the camera saw the round does not change the skill score", () => {
    const base = { punchCount: 8, punchBreakdown: { jab: { count: 8 } }, boxingIntelligence: bi({ jabQuality: { score: 70 }, guardRecovery: { score: 70 }, comboRhythm: { score: 70 } }) };
    expect(computeFinalScore({ ...base, avgConfidencePct: 99 })).toBe(computeFinalScore({ ...base, avgConfidencePct: 10 }));
    expect(computeFinalScore(base)).toBe(7);
  });
  it("guard / rhythm not measured → score comes from what was measured", () => {
    expect(computeFinalScore({ punchCount: 4, punchBreakdown: { jab: { count: 4 } }, boxingIntelligence: bi({ jabQuality: { score: 82 } }) })).toBe(8.2);
  });
});
