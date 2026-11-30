// POST { coachId } → recomputes that coach's rating from coach_reviews and writes it to
// users/{coachId} with the service account. Any signed-in user may trigger it (after leaving a
// review, or the coach after a session): the result is derived from the reviews, never from the
// request, so there is nothing to forge.
import { withAuth } from "@/lib/withAuth";
import { firestorePatch, firestoreRunQuery, whereEq } from "@/lib/server/firestore";
import { coachRatingFrom } from "@/lib/coach/rating";

export const POST = withAuth(async (req) => {
  let body;
  try { body = await req.json(); } catch { return Response.json({ error: "bad_request" }, { status: 400 }); }
  const coachId = typeof body?.coachId === "string" && /^[A-Za-z0-9_-]{6,128}$/.test(body.coachId) ? body.coachId : null;
  if (!coachId) return Response.json({ error: "bad_request" }, { status: 400 });
  try {
    const rows = await firestoreRunQuery({
      select: { fields: [{ fieldPath: "rating" }] },
      from: [{ collectionId: "coach_reviews" }],
      where: whereEq("coachId", coachId),
    });
    const { rating, total } = coachRatingFrom(rows.map((r) => r.rating));
    await firestorePatch(`users/${coachId}`, rating == null ? { coachTotalReviews: 0 } : { coachRating: rating, coachTotalReviews: total });
    return Response.json({ ok: true, rating, total });
  } catch {
    return Response.json({ error: "unavailable" }, { status: 503 });
  }
});
