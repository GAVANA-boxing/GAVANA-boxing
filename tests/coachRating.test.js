import { describe, it, expect } from "vitest";
import { coachRatingFrom } from "@/lib/coach/rating";

describe("coachRatingFrom", () => {
  it("average to one decimal and the count", () => {
    expect(coachRatingFrom([5, 4, 4])).toEqual({ rating: 4.3, total: 3 });
  });
  it("no reviews → null, never an invented 5", () => {
    expect(coachRatingFrom([])).toEqual({ rating: null, total: 0 });
    expect(coachRatingFrom(null)).toEqual({ rating: null, total: 0 });
  });
  it("ignores junk and out-of-range ratings", () => {
    expect(coachRatingFrom([5, "x", 0, 9, undefined, 3])).toEqual({ rating: 4, total: 2 });
  });
});
