import { describe, it, expect } from "vitest";
import { computeSessionConfidence, medianInterval, medianOf, SLOW_FRAME_INTERVAL_MS, LOW_ARM_VISIBILITY } from "@/lib/cinematicCoaching";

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

describe("arms the camera could not see well → low confidence", () => {
  it("well-seen arms keep the confidence they earned", () => {
    expect(computeSessionConfidence({ ...good, armVisibility: 0.87 }, punches)).toBe("high");
    expect(computeSessionConfidence({ ...good, armVisibility: null }, punches)).toBe("high");
  });
  it("side / back view or hidden hands (measured: 0.12–0.41) → low", () => {
    for (const v of [0.12, 0.31, 0.41, LOW_ARM_VISIBILITY - 0.01]) expect(computeSessionConfidence({ ...good, armVisibility: v }, punches)).toBe("low");
    expect(computeSessionConfidence({ ...good, armVisibility: 0.77 }, punches)).toBe("high");
  });
  it("medianOf needs 10 frames", () => {
    expect(medianOf([0.9, 0.9])).toBeNull();
    expect(medianOf([...Array(9).fill(0.9), ...Array(4).fill(0.1)])).toBe(0.9);
  });
});

