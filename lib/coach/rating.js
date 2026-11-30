// A coach's public rating = the average of their reviews' ratings (1–5), one decimal.
// Computed by the server (app/api/coach/rating) from coach_reviews — clients can't set it.
// No reviews → rating null (nothing is invented; the cards then show no stars).
export function coachRatingFrom(ratings) {
  const ok = (Array.isArray(ratings) ? ratings : []).map(Number).filter((r) => Number.isFinite(r) && r >= 1 && r <= 5);
  if (!ok.length) return { rating: null, total: 0 };
  return { rating: Math.round((ok.reduce((a, b) => a + b, 0) / ok.length) * 10) / 10, total: ok.length };
}
