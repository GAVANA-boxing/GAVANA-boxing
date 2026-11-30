import { initializeTestEnvironment, assertFails, assertSucceeds } from "@firebase/rules-unit-testing";
import { readFileSync } from "node:fs";
import { doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, collection, query, where, getDocs } from "firebase/firestore";
const env = await initializeTestEnvironment({ projectId: "demo-gavana", firestore: { rules: readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8"), host: "127.0.0.1", port: 8085 } });
const alice = env.authenticatedContext("alice").firestore();
const bob = env.authenticatedContext("bob").firestore();
const anon = env.unauthenticatedContext().firestore();
const results = [];
const t = async (name, p) => { try { await p; results.push("PASS " + name); } catch (e) { results.push("FAIL " + name + " " + e.message.slice(0, 120)); } };
await t("signup without email ok", assertSucceeds(setDoc(doc(alice, "users/alice"), { username: "a", displayName: "A", role: "boxer" })));
await t("signup with email blocked", assertFails(setDoc(doc(bob, "users/bob"), { username: "b", email: "b@x.mn" })));
await t("public read still works", assertSucceeds(getDoc(doc(anon, "users/alice"))));
await t("update other field ok", assertSucceeds(updateDoc(doc(alice, "users/alice"), { bio: "hi" })));
await t("adding email blocked", assertFails(updateDoc(doc(alice, "users/alice"), { email: "a@x.mn" })));
await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), "users/bob"), { username: "b", email: "b@x.mn" }); });
await t("legacy doc: update other field ok", assertSucceeds(updateDoc(doc(bob, "users/bob"), { bio: "x" })));
await t("legacy doc: change email blocked", assertFails(updateDoc(doc(bob, "users/bob"), { email: "new@x.mn" })));
await t("legacy doc: remove email ok", assertSucceeds(updateDoc(doc(bob, "users/bob"), { email: deleteField() })));
await t("xp still blocked", assertFails(updateDoc(doc(alice, "users/alice"), { xp: 99999 })));
await t("merge setDoc profile edit ok", assertSucceeds(setDoc(doc(alice, "users/alice"), { username: "a2", displayName: "A2" }, { merge: true })));
await t("private: owner write", assertSucceeds(setDoc(doc(alice, "users_private/alice"), { email: "a@x.mn", updatedAt: "now" }, { merge: true })));
await t("private: owner read", assertSucceeds(getDoc(doc(alice, "users_private/alice"))));
await t("private: other read blocked", assertFails(getDoc(doc(bob, "users_private/alice"))));
await t("private: anon read blocked", assertFails(getDoc(doc(anon, "users_private/alice"))));
await t("private: other write blocked", assertFails(setDoc(doc(bob, "users_private/alice"), { email: "evil@x.mn" })));
await t("private: extra keys blocked", assertFails(setDoc(doc(alice, "users_private/alice"), { email: "a@x.mn", isAdmin: true })));
await t("xp counters blocked", assertFails(updateDoc(doc(alice, "users/alice"), { sessionXpCount: 0, sessionXpDay: "x" })));
await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), "training_sessions/s1"), { userId: "alice", type: "training", score: 5 }); });
await t("session: create without xpGained ok", assertSucceeds(setDoc(doc(alice, "training_sessions/s2"), { userId: "alice", type: "training", score: 7 })));
await t("session: create with xpGained blocked", assertFails(setDoc(doc(alice, "training_sessions/s3"), { userId: "alice", score: 7, xpGained: 500 })));
await t("session: edit score blocked", assertFails(updateDoc(doc(alice, "training_sessions/s1"), { score: 10 })));
await t("session: edit tag ok", assertSucceeds(updateDoc(doc(alice, "training_sessions/s1"), { sessionTag: "Bag" })));
await t("session: other user's blocked", assertFails(updateDoc(doc(bob, "training_sessions/s1"), { sessionTag: "x" })));
// P0 (audit 2026-11-13): nobody can grant themselves Pro / XP — not by update, not at signup
await t("users: tier (legacy plan field) blocked", assertFails(updateDoc(doc(alice, "users/alice"), { tier: "pro" })));
await t("users: subscriptionTier blocked", assertFails(updateDoc(doc(alice, "users/alice"), { subscriptionTier: "pro" })));
await t("users: coachVerified blocked", assertFails(updateDoc(doc(alice, "users/alice"), { coachVerified: true })));
const carol = env.authenticatedContext("carol").firestore();
const signup = { username: "c", displayName: "C", bio: "", photoURL: "", profileImageUrl: "", role: "boxer", onboardingComplete: false, referredBy: null, createdAt: "2026-11-13" };
await t("signup: create as Pro blocked", assertFails(setDoc(doc(carol, "users/carol"), { ...signup, subscriptionTier: "pro" })));
await t("signup: create with tier blocked", assertFails(setDoc(doc(carol, "users/carol"), { ...signup, tier: "pro" })));
await t("signup: create with xp blocked", assertFails(setDoc(doc(carol, "users/carol"), { ...signup, xp: 1000000 })));
await t("signup: create with publicXp / streak blocked", assertFails(setDoc(doc(carol, "users/carol"), { ...signup, publicXp: 1000000, dailyStreak: 999 })));
await t("signup: create with isCoach blocked", assertFails(setDoc(doc(carol, "users/carol"), { ...signup, isCoach: true })));
await t("signup: the app's own signup doc ok", assertSucceeds(setDoc(doc(carol, "users/carol"), signup)));
await t("signup: first write by merge (DNA snapshot) ok", assertSucceeds(setDoc(doc(env.authenticatedContext("dave").firestore(), "users/dave"), { fighterDNA: { archetypeKey: "counter" } }, { merge: true })));
// the server derives the streak from lastTrainingDate — a client must not be able to back-date it
await t("users: lastTrainingDate blocked (streak can't be forged)", assertFails(setDoc(doc(alice, "users/alice"), { lastTrainingDate: "2026-11-12" }, { merge: true })));
await t("signup: create with lastTrainingDate blocked", assertFails(setDoc(doc(env.authenticatedContext("frank").firestore(), "users/frank"), { ...signup, lastTrainingDate: "2026-11-12" })));
await t("users: anyone can open one profile", assertSucceeds(getDoc(doc(anon, "users/alice"))));
await t("users: anonymous list / query blocked", assertFails(getDocs(collection(anon, "users"))));
await t("users: anonymous filtered query blocked", assertFails(getDocs(query(collection(anon, "users"), where("isCoach", "==", true)))));
{
  const guest = env.authenticatedContext("guest1", { firebase: { sign_in_provider: "anonymous" } }).firestore();
  await t("users: anonymous-provider guest can't list", assertFails(getDocs(collection(guest, "users"))));
  await t("users: anonymous-provider guest can still open one profile", assertSucceeds(getDoc(doc(guest, "users/alice"))));
}
await t("users: signed-in query ok", assertSucceeds(getDocs(query(collection(alice, "users"), where("fighterDNA.archetypeKey", "==", "counter")))));
// P0 privacy: rounds and training profiles are owner-only; publicXp is server-only
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, "training_sessions/priv1"), { userId: "alice", type: "training", score: 6 });
  await setDoc(doc(db, "user_training_profile/alice"), { level: 2 });
});
await t("session: owner read ok", assertSucceeds(getDoc(doc(alice, "training_sessions/priv1"))));
await t("session: other user read blocked", assertFails(getDoc(doc(bob, "training_sessions/priv1"))));
await t("session: anon read blocked", assertFails(getDoc(doc(anon, "training_sessions/priv1"))));
await t("session: owner query ok", assertSucceeds(getDocs(query(collection(alice, "training_sessions"), where("userId", "==", "alice")))));
await t("session: query for someone else blocked", assertFails(getDocs(query(collection(bob, "training_sessions"), where("userId", "==", "alice")))));
await t("session: unfiltered query blocked", assertFails(getDocs(collection(alice, "training_sessions"))));
await t("training profile: owner read ok", assertSucceeds(getDoc(doc(alice, "user_training_profile/alice"))));
await t("training profile: other read blocked", assertFails(getDoc(doc(bob, "user_training_profile/alice"))));
await t("training profile: anon read blocked", assertFails(getDoc(doc(anon, "user_training_profile/alice"))));
await t("users: publicXp blocked", assertFails(updateDoc(doc(alice, "users/alice"), { publicXp: 999999 })));
await t("fcm: owner write", assertSucceeds(setDoc(doc(alice, "users/alice/fcmTokens/tok"), { token: "t" })));
await t("fcm: other read blocked", assertFails(getDoc(doc(bob, "users/alice/fcmTokens/tok"))));
// users.stats — server aggregate for the dashboard
await t("users: stats blocked", assertFails(updateDoc(doc(alice, "users/alice"), { stats: { sessions: 999 } })));
// video_analyses — owner-only, queued on create, results only by update, frozen when completed
const va = (db, id) => doc(db, "video_analyses/" + id);
await t("video: create queued ok", assertSucceeds(setDoc(va(alice, "v1"), { userId: "alice", status: "queued", createdAt: "2026-11-08", durationSec: 40 })));
await t("video: create as other user blocked", assertFails(setDoc(va(bob, "v2"), { userId: "alice", status: "queued" })));
await t("video: create completed blocked", assertFails(setDoc(va(alice, "v3"), { userId: "alice", status: "completed" })));
await t("video: create with score blocked", assertFails(setDoc(va(alice, "v4"), { userId: "alice", status: "queued", score: 9 })));
await t("video: create extra key blocked", assertFails(setDoc(va(alice, "v5"), { userId: "alice", status: "queued", xpGained: 500 })));
await t("video: owner read ok", assertSucceeds(getDoc(va(alice, "v1"))));
await t("video: other read blocked", assertFails(getDoc(va(bob, "v1"))));
await t("video: anon read blocked", assertFails(getDoc(va(anon, "v1"))));
await t("video: owner query ok", assertSucceeds(getDocs(query(collection(alice, "video_analyses"), where("userId", "==", "alice")))));
await t("video: unfiltered query blocked", assertFails(getDocs(collection(alice, "video_analyses"))));
await t("video: processing + progress ok", assertSucceeds(updateDoc(va(alice, "v1"), { status: "processing", progressPct: 40 })));
await t("video: progress 150 blocked", assertFails(updateDoc(va(alice, "v1"), { progressPct: 150 })));
await t("video: unknown status blocked", assertFails(updateDoc(va(alice, "v1"), { status: "done" })));
await t("video: change userId blocked", assertFails(updateDoc(va(alice, "v1"), { userId: "bob" })));
await t("video: other user update blocked", assertFails(updateDoc(va(bob, "v1"), { status: "failed" })));
await t("video: score 11 blocked", assertFails(updateDoc(va(alice, "v1"), { status: "completed", score: 11 })));
await t("video: complete with results ok", assertSucceeds(updateDoc(va(alice, "v1"), { status: "completed", score: 7.5, punches: 42, poseFramesPct: 93 })));
await t("video: create with 2 h duration blocked", assertFails(setDoc(va(alice, "v6"), { userId: "alice", status: "queued", durationSec: 7200 })));
await setDoc(va(alice, "v7"), { userId: "alice", status: "queued" });
await t("video: thumbnail link blocked", assertFails(updateDoc(va(alice, "v7"), { status: "completed", score: 6, thumbnailUrl: "https://evil.example/pixel.gif" })));
await t("video: thumbnail too big blocked", assertFails(updateDoc(va(alice, "v7"), { status: "completed", score: 6, thumbnailUrl: "data:image/jpeg;base64," + "A".repeat(30000) })));
await t("video: long error blocked", assertFails(updateDoc(va(alice, "v7"), { status: "failed", error: "x".repeat(200) })));
await t("video: skeleton thumbnail ok", assertSucceeds(updateDoc(va(alice, "v7"), { status: "completed", score: 6, punches: 12, poseFramesPct: 80, error: null, thumbnailUrl: "data:image/jpeg;base64,/9j/4AAQSkZJRg==" })));
await t("video: completed is frozen", assertFails(updateDoc(va(alice, "v1"), { score: 10 })));
await t("video: owner delete ok", assertSucceeds(deleteDoc(va(alice, "v1"))));
// orders — server writes, owner reads
await env.withSecurityRulesDisabled(async (c) => { await setDoc(doc(c.firestore(), "orders/o1"), { userId: "alice", status: "paid", total: { amount: 189000, currency: "MNT" } }); });
await t("orders: owner read ok", assertSucceeds(getDoc(doc(alice, "orders/o1"))));
await t("orders: owner query ok", assertSucceeds(getDocs(query(collection(alice, "orders"), where("userId", "==", "alice")))));
await t("orders: other read blocked", assertFails(getDoc(doc(bob, "orders/o1"))));
await t("orders: owner create blocked", assertFails(setDoc(doc(alice, "orders/o2"), { userId: "alice", status: "paid" })));
await t("orders: owner mark delivered blocked", assertFails(updateDoc(doc(alice, "orders/o1"), { status: "delivered" })));
// catalog + benchmarks — public read, no client writes
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore(); // once per context: a second call re-applies emulator settings and throws
  await setDoc(doc(db, "products/gloves"), { title: { en: "Gloves" }, active: true });
  await setDoc(doc(db, "benchmarks/coach"), { kind: "coach", athletes: 1, clips: 24 });
});
await t("products: anon read ok", assertSucceeds(getDoc(doc(anon, "products/gloves"))));
await t("products: write blocked", assertFails(setDoc(doc(alice, "products/gloves"), { title: { en: "Free" } })));
await t("benchmarks: anon read ok", assertSucceeds(getDoc(doc(anon, "benchmarks/coach"))));
await t("benchmarks: write blocked", assertFails(setDoc(doc(alice, "benchmarks/coach"), { athletes: 1000 })));
// new-follower notification: fixed id per (recipient, actor) — first write ok, a repeat is refused
const nf = doc(bob, "notifications/nf_alice_bob");
const follow = { recipientId: "alice", actorId: "bob", type: "new_follower", read: false };
await t("notif: follower notification created by the actor", assertSucceeds(setDoc(nf, follow)));
await t("notif: repeat follow can't rewrite it", assertFails(setDoc(nf, { ...follow, read: false, text: "again" })));
await t("notif: can't be forged in someone else's name", assertFails(setDoc(doc(bob, "notifications/nf_alice_carol"), { ...follow, actorId: "carol" })));
await t("notif: recipient reads it", assertSucceeds(getDoc(doc(alice, "notifications/nf_alice_bob"))));
// a third party can't occupy someone else's follower-notification id (it would block the real one)
await t("notif: can't squat another pair's id", assertFails(setDoc(doc(bob, "notifications/nf_alice_carol"), { recipientId: "x", actorId: "bob", type: "new_follower", read: false })));
await t("notif: can't squat with a wrong recipient", assertFails(setDoc(doc(bob, "notifications/nf_carol_bob"), { recipientId: "alice", actorId: "bob", type: "new_follower", read: false })));
await t("notif: ordinary auto-id notification still ok", assertSucceeds(setDoc(doc(bob, "notifications/abc123XYZ"), { recipientId: "alice", actorId: "bob", type: "like", read: false })));
// onboarding: the first profile write by merge works even when users/{uid} was never created
await t("onboarding: merge on a missing profile ok", assertSucceeds(setDoc(doc(env.authenticatedContext("erin").firestore(), "users/erin"), { onboardingComplete: true, onboarding: { completed: true }, role: "fighter" }, { merge: true })));
// …and when onboarding has to create the profile it adds the sign-up identity fields (lib/baseProfile.js)
await t("onboarding: creating a missing profile with identity fields ok", assertSucceeds(setDoc(doc(env.authenticatedContext("gina").firestore(), "users/gina"), { username: "gina", bio: "", referredBy: null, createdAt: "2026-11-14T08:00:00.000Z", displayName: "Gina", photoURL: "https://p/x.jpg", profileImageUrl: "https://p/x.jpg", role: "fighter", stance: "orthodox" }, { merge: true })));
// coach teams — server only (invite code is the consent; coaches see summaries via the API)
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, "coach_teams/bob"), { coachUid: "bob", code: "K7M4QX", roundsPerDay: 3 });
  await setDoc(doc(db, "coach_members/bob_alice"), { coachUid: "bob", studentUid: "alice" });
});
await t("coach team: coach can't read own team doc directly", assertFails(getDoc(doc(bob, "coach_teams/bob"))));
await t("coach team: others can't read (code stays secret)", assertFails(getDoc(doc(alice, "coach_teams/bob"))));
await t("coach team: client can't create a team", assertFails(setDoc(doc(alice, "coach_teams/alice"), { coachUid: "alice", code: "AAAAAA" })));
await t("coach team: client can't join by writing a member doc", assertFails(setDoc(doc(alice, "coach_members/carol_alice"), { coachUid: "carol", studentUid: "alice" })));
await t("coach team: member doc not readable", assertFails(getDoc(doc(alice, "coach_members/bob_alice"))));
// Audit batch 2: DM threads keep exactly two members, messages can't be moved to another thread,
// and a training program can only be created in your own name.
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, "conversations/c1"), { members: ["alice", "bob"], lastMessage: "", unreadCount: { alice: 0, bob: 0 } });
  await setDoc(doc(db, "conversations/c2"), { members: ["bob", "carol"], lastMessage: "", unreadCount: { bob: 0, carol: 0 } });
  await setDoc(doc(db, "messages/m1"), { conversationId: "c1", senderId: "alice", text: "hi", read: false });
});
await t("dm: member updates last message / unread (what the app does)", assertSucceeds(updateDoc(doc(alice, "conversations/c1"), { lastMessage: "yo", lastMessageSenderId: "alice", "unreadCount.bob": 1 })));
await t("dm: member marks own thread read", assertSucceeds(updateDoc(doc(bob, "conversations/c1"), { "unreadCount.bob": 0 })));
await t("dm: member cannot add a third person", assertFails(updateDoc(doc(alice, "conversations/c1"), { members: ["alice", "bob", "carol"] })));
await t("dm: member cannot swap the other person out", assertFails(updateDoc(doc(alice, "conversations/c1"), { members: ["alice", "carol"] })));
await t("dm: non-member cannot update", assertFails(updateDoc(doc(carol, "conversations/c1"), { lastMessage: "x" })));
await t("dm: sender can still edit own message text", assertSucceeds(updateDoc(doc(alice, "messages/m1"), { text: "hi!" })));
await t("dm: sender cannot move a message into another thread", assertFails(updateDoc(doc(alice, "messages/m1"), { conversationId: "c2" })));
await t("dm: sender cannot re-attribute a message", assertFails(updateDoc(doc(alice, "messages/m1"), { senderId: "bob" })));
await t("program: create in own coach name ok", assertSucceeds(setDoc(doc(alice, "training_programs/p1"), { coachId: "alice", title: "T" })));
await t("program: create as own AI-builder program ok", assertSucceeds(setDoc(doc(alice, "training_programs/p2"), { userId: "alice", title: "T" })));
await t("program: cannot create in someone else's coach name", assertFails(setDoc(doc(alice, "training_programs/p3"), { coachId: "bob", title: "fake" })));
await t("program: cannot create with no owner", assertFails(setDoc(doc(alice, "training_programs/p4"), { title: "orphan" })));
// Audit batch 2b: leaderboard scores are server-written; PvP records can't be rewritten.
await env.withSecurityRulesDisabled(async (c) => {
  const db = c.firestore();
  await setDoc(doc(db, "challenge_results/r1"), { userId: "alice", score: 7, challengeId: "speed-test" });
  await setDoc(doc(db, "pvp_challenges/pc1"), { challengerId: "alice", opponentId: "bob", status: "pending" });
  await setDoc(doc(db, "pvp_results/pr1"), { challengerId: "alice", opponentId: "bob", result: "win", challengerScore: 7, opponentScore: 6 });
});
await t("leaderboard: anyone can read results", assertSucceeds(getDoc(doc(anon, "challenge_results/r1"))));
await t("leaderboard: client cannot create a result (forged score)", assertFails(setDoc(doc(alice, "challenge_results/r2"), { userId: "alice", score: 10, challengeId: "speed-test" })));
await t("leaderboard: client cannot edit own result", assertFails(updateDoc(doc(alice, "challenge_results/r1"), { score: 10 })));
await t("leaderboard: client cannot delete own result", assertFails(deleteDoc(doc(alice, "challenge_results/r1"))));
await t("pvp: challenger can create a challenge", assertSucceeds(setDoc(doc(alice, "pvp_challenges/pc2"), { challengerId: "alice", opponentId: "bob", status: "pending" })));
await t("pvp: cannot create a challenge in someone else's name", assertFails(setDoc(doc(bob, "pvp_challenges/pc3"), { challengerId: "alice", opponentId: "bob" })));
await t("pvp: participants can read their challenge", assertSucceeds(getDoc(doc(bob, "pvp_challenges/pc1"))));
await t("pvp: opponent cannot rewrite the challenge", assertFails(updateDoc(doc(bob, "pvp_challenges/pc1"), { challengerId: "bob", opponentId: "alice" })));
await t("pvp: challenger can still withdraw", assertSucceeds(deleteDoc(doc(alice, "pvp_challenges/pc1"))));
await t("pvp result: challenger can record a result", assertSucceeds(setDoc(doc(alice, "pvp_results/pr2"), { challengerId: "alice", opponentId: "bob", result: "win" })));
await t("pvp result: neither side can flip a finished result", assertFails(updateDoc(doc(bob, "pvp_results/pr1"), { result: "loss", challengerScore: 1 })));
await t("pvp result: challenger cannot edit it either", assertFails(updateDoc(doc(alice, "pvp_results/pr1"), { challengerScore: 10 })));
// Audit batch 2c: a coach can schedule a session from a REAL request, in no one else's name.
await env.withSecurityRulesDisabled(async (c) => {
  await setDoc(doc(c.firestore(), "coach_requests/req1"), { coachId: "bob", userId: "alice", status: "accepted" });
});
const booking = { coachId: "bob", userId: "alice", requestId: "req1", date: "2026-12-01", time: "10:00", status: "scheduled" };
await t("booking: coach schedules from a real request (the dashboard flow)", assertSucceeds(setDoc(doc(bob, "coach_bookings/b1"), booking)));
await t("booking: student books in own name", assertSucceeds(setDoc(doc(alice, "coach_bookings/b2"), { coachId: "bob", userId: "alice", date: "2026-12-02", status: "pending" })));
await t("booking: coach cannot book a student with no request between them", assertFails(setDoc(doc(bob, "coach_bookings/b3"), { ...booking, userId: "carol" })));
await t("booking: coach cannot point at someone else's request", assertFails(setDoc(doc(carol, "coach_bookings/b4"), { ...booking, coachId: "carol" })));
await t("booking: no requestId at all is refused for a coach-made booking", assertFails(setDoc(doc(bob, "coach_bookings/b5"), { coachId: "bob", userId: "alice", date: "2026-12-03" })));
await t("booking: a stranger cannot create one for others", assertFails(setDoc(doc(carol, "coach_bookings/b6"), { coachId: "bob", userId: "alice", requestId: "req1" })));
// Coach rating is derived by the server from reviews — nobody sets it from a client.
await t("coach rating: another user cannot set a coach's rating", assertFails(updateDoc(doc(bob, "users/alice"), { coachRating: 1, coachTotalReviews: 99 })));
await t("coach rating: the coach cannot set their own rating", assertFails(updateDoc(doc(alice, "users/alice"), { coachRating: 5, coachTotalReviews: 500 })));
await t("coach rating: coach can still update own completedSessions", assertSucceeds(updateDoc(doc(alice, "users/alice"), { completedSessions: 3 })));
await t("coach rating: signup cannot start with a rating", assertFails(setDoc(doc(env.authenticatedContext("gina").firestore(), "users/gina"), { ...signup, coachRating: 5 })));
console.log(results.join("\n"));
if (results.some((r) => r.startsWith("FAIL"))) process.exitCode = 1;
await env.cleanup();
