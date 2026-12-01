import { describe, it, expect } from "vitest";
import { computeSessionConfidence, medianInterval, SLOW_FRAME_INTERVAL_MS } from "@/lib/cinematicCoaching";

const good = { frameCount: 120, cameraQuality: "full_body", visibilityGaps: [] };
const punches = Array.from({ length: 8 }, () => ({ confidence: 0.9 }));

describe("a round analysed too slowly is never a confident score", () => {
  it("normal speed (≈100 ms) keeps the confidence it earned", () => {
    expect(computeSessionConfidence({ ...good, frameIntervalMs: 101 }, punches)).toBe("high");
    expect(computeSessionConfidence({ ...good, frameIntervalMs: null }, punches)).toBe("high");
    expect(computeSessionConfidence(good, punches)).toBe("high");
  });
  it("slow device (≥150 ms between frames) → low, whatever else looks good", () => {
    expect(computeSessionConfidence({ ...good, frameIntervalMs: SLOW_FRAME_INTERVAL_MS }, punches)).toBe("low");
    expect(computeSessionConfidence({ ...good, frameIntervalMs: 200 }, punches)).toBe("low");
  });
});

describe("medianInterval", () => {
  it("needs at least 10 gaps", () => {
    expect(medianInterval([100, 100, 100])).toBeNull();
    expect(medianInterval(null)).toBeNull();
  });
  it("is the median, so a few stalls do not flag a fast phone", () => {
    expect(medianInterval([...Array(20).fill(100), 900, 1200, 800])).toBe(100);
    expect(medianInterval(Array(12).fill(210))).toBe(210);
  });
});
