# Motion recognition & scoring — research round 1 (2026-12-01)

Scope: owner's brief "AI Motion Recognition & Performance Scoring". This file records what was
checked, how, and what is NOT verified. Network limits in this session: arxiv.org, zenodo.org,
kaggle.com, huggingface.co, ai.google.dev, ultralytics docs and vendor blogs were blocked, and the
search tool ran out of credits — so most facts below are **S** (search snippet only) or **U**
(unverified). **V** = the primary file was opened (GitHub raw). Re-verify S/U items before acting.

## 1. Current system (measured here, today)
- Stack: MediaPipe Pose Landmarker lite, ~10 fps, 2D + world landmarks → `lib/punchPhaseDetector.js`
  (rule-based) → `lib/boxingIntelligence.js` → `computeFinalScore`.
- `node scripts/punch-eval/metrics.mjs`: 39 punches, detection recall 0.897, precision 1.0, 0 phantoms,
  macro F1 0.904 (jab 1.0, cross 0.842, hook 0.870). **One fighter, one room, one angle, southpaw
  only** — says nothing about other people. No uppercut / body / defence classes exist.
- Known weakness: velocity thresholds are per frame (30 fps behaves differently from 10 fps).

## 2. Data we may legally use — result: none ready
| Source | What | Licence finding |
|---|---|---|
| BoxingVI (arXiv 2511.16524, github.com/Bikudebug/BoxingVI) | 6,915 punch clips, 18 athletes, 6 classes incl. uppercuts, per-punch start/end frames, AlphaPose 2D keypoints, subject split S1–15 / S16–20 (V, README) | **No LICENSE file (V)**; footage is third-party YouTube. Needs written permission. |
| Olympic Boxing Punch Classification (Kaggle) + HF derivative | ring-corner competition video, referee labels | reported non-commercial research only (S) |
| FACTS, BoxMAC, ShadowPunch | papers; BoxMAC has defence labels | no obtainable download / licence (S) |
| IMU sets (Zenodo 14965635, 17186871, single-sensor-boxing) | no video | not usable for vision |
| Kinetics / UCF101 / HMDB / NTU / AMASS | coarse classes | research / non-commercial, footage not covered |
| Pexels / Pixabay | stock video | terms reportedly bar ML use (S) |
Conclusion: the only clean path is **our own consented recordings** (5–10 people, orthodox and
southpaw, frontal phone camera, incl. uppercuts, slips, rolls). Second: ask BoxingVI's authors for a
written grant (at least for the skeletons + labels). Nothing was downloaded.

## 3. Pose / temporal technology
- Keep MediaPipe: Apache-2.0 (V), official browser runtime, metric world landmarks (V). Alternatives:
  Ultralytics YOLO pose = AGPL-3.0 or paid licence, 2D only (V); RTMPose = Apache-2.0, higher COCO AP,
  but no official web runtime, no 3D, needs a detector (V); OpenPose = non-commercial (V); MoveNet =
  2D, 17 points. No source showed a better in-browser, commercially usable option.
- Cheapest levers inside the stack (inference, NOT benchmarked here): `full` vs `lite` model on real
  phones; sampling 25–30 fps instead of ~10 (a punch is ≤ 25 frames at 30 fps in BoxingVI, i.e. only
  ~3–8 samples at 10 fps).
- Temporal layer: keep the rule detector as the segmenter; add a small 1D-CNN/TCN or GRU type
  classifier on normalised landmark windows once there is subject-independent labelled data.
  ST-GCN / PoseConv3D / video transformers need thousands of clips — not now.

## 4. What one RGB camera can honestly measure
- Measured: punch count, type, rate; timing at one-frame resolution (reaction to a cue, punch and
  retraction duration); 2D form angles (elbow extension, guard height, shoulder/hip rotation proxy).
- Estimate only (must be labelled so): hand speed in m/s, anything from the depth axis, any
  power / force / "output" index. Never newtons or joules.
- Products (all S): wrist-IMU trackers (FightCamp/Hykso, Corner, StrikeTec) showed only moderate
  correlation with motion capture for velocity (r ≈ 0.55–0.68, Omcirk 2023); no validation found
  for any camera-only app.

## 5. Change made this round (verified by tests)
`computeFinalScore` no longer fills unmeasured parts with 50 / 70 and no longer counts detection
confidence as skill. See AI_CHANGELOG. The owner's proposed 8-category weights cannot be applied
yet: balance, hip rotation and footwork have no validated measurement — adding them now would be
invented numbers.

## 6. Next
1. Recording protocol + consent form for our own test set (owner / gym needed).
2. dt-normalised velocity in the detector, measured on the 6 clips at 10 and 30 fps.
3. `full` vs `lite` and fps A/B on real phones (needs devices).

## 7. Round 2 (same day): frame rate — measured
Real stack (MediaPipe lite in Chromium → detector), 6 labelled clips, 39 punches, stance southpaw.
Landmarks dumped at 10 and 30 fps; 5 and 3.3 fps made by dropping frames from the 10 fps dump.

| frames fed to the detector | punches found | phantoms |
|---|---|---|
| 10 fps (what the app does: 100 ms throttle) | 34/39 | 1 |
| 30 fps (every frame) | 28/39 | 1 |
| 5 fps | 23/39 | 1 |
| 3.3 fps | 12/39 | 1 |
| 5 fps + linear interpolation back to 10 fps | 24/39 | 1 |
| 3.3 fps + interpolation | 15/39 | 0 |

- The detector only works at the rate it was tuned for. 30 fps is not a production problem (the app
  throttles to 100 ms) but it means "raise the sampling rate" is NOT a free win — it needs a re-tune.
- A phone that cannot reach ~10 pose frames/s loses a third or more of the punches, and interpolating
  the missing frames does not recover them (tried, discarded). So this cannot be fixed in the
  detector; the round must be marked low confidence instead (done, see AI_CHANGELOG).
- (The 34/39 + 1 phantom here vs 35/39 + 0 in the CI fixture: fresh landmark dumps, same clips.)
- Not measured: which real phones fall below 10 fps. `frameIntervalMs` is now stored per round, so
  the answer will come from real sessions.
- Recording protocol + consent form for a multi-person test set: `recording-protocol-mn.md`.

## 8. Round 3: first free shadowboxing clip from the owner (2026-12-01)
One 11.8 s clip (1080×1920, 30 fps, outdoors in hard sunlight, phone on a stand, fighter moves and
turns). Not committed anywhere; landmarks not stored in the repo. Real stack, lite @ 10 fps.

- Detector: **9 punches** (4 cross, 2 jab, 3 hook as typed). `full` model: 12.
- Truth by eye from 10 fps stills (approximate — small figure, one labeller, ±2): **about 14 clear
  punches**, none in the first 2 s (guard / bouncing only).
- So roughly 8 of ~14 found (≈ 57%) plus **1 phantom during guard** (0.6 s). `full` gave 2 detections
  in that same guard-only stretch — more detections, not better ones.
- Where it failed (seen on the stills, not yet confirmed from the per-frame signals):
  1. 4.0–6.0 s the fighter turns side-on and then away from the camera and keeps punching
     (≈ 5 punches) — 1 detected. The rules assume a front view.
  2. 9.8–11.4 s a fast run of ≈ 5 straight punches — 2 detected (cooldown / recoil merges them).
  3. A low straight (body shot) at ≈ 2.2 s was typed "hook".
- Meaning: on the controlled one-person clips recall is 0.87–0.90; on the first real free
  shadowboxing it is roughly 0.6 with a phantom. The lab number does not transfer.
- Next: per-frame trace of the missed punches (which gate rejected each), then decide between
  loosening gates (risk: phantoms) and telling the user to stay facing the camera.
- Per-frame trace (done, same clip) — two mechanisms, both visible in the detector's own reject log:
  1. **Body scale collapses when the fighter turns.** Everything is normalised by the 2D shoulder
     width; side-on it drops from 0.16 to 0.03–0.10 of the frame, so both hands' normalised
     velocities explode together and the "phone jerk" gate fires (13 rejects on the right hand,
     3 on the left; "body" gate 9 more).
  2. **The hand stays in `recoiling` for ~1 s** in continuous shadowboxing (left 4.2→5.1 s, right
     4.8→5.5 s, left 10.5→11.4 s): it never returns to the calibrated guard spot, so that hand's next
     punches cannot start. This is why fast runs lose most punches.
- Candidate fixes (NOT made yet — each needs the 6-clip fixture to stay at 35/39 with 0 phantoms and
  this clip to improve): a turn-robust body scale (e.g. the larger of shoulder width and a fraction
  of the shoulder–hip length), and a recoil time-out.

## 9. Round 4 (2026-12-02): second clip + first detector change
Second clip from the owner: 12.5 s, gym, dim light, **side view** (fighter punches toward the bags);
the owner later confirmed all three free clips are of himself — so still ONE person in every test. Not committed. Detector (before): 6 punches, **all typed "hook"**; by eye ≈ 11–13
(mostly lead-hand straights; 10 confident peaks used below). Arm visibility median 0.41.

Correction to §8: the trace's "shoulder width collapses" reading was wrong — the detector already
uses the 3D shoulder distance with a floor. The jerk-gate rejections come from both wrists moving
fast at once in combinations.

Experiment (variants of the detector, same landmark dumps; new-clip truth = approximate peaks by eye,
any hand, ±0.6 s; "extra" = detections with no labelled peak, which includes punches I was not sure of):

| variant | official fixture (CI, 39 punches) | fresh dumps of the 6 clips | clip 1 (14) | clip 2 (10) |
|---|---|---|---|---|
| before | recall 0.897, 0 phantoms, macro F1 0.904 | 34/39, 1 ph | 7, 2 extra | 4, 1 extra |
| A: jerk gate only while both hands idle | recall 0.872, **1 phantom** | 34/39 | 7, 3 extra | 5, 1 extra |
| **B: recoil ends at peak−30° or 450 ms** | **recall 0.923, 0 phantoms, macro F1 0.923** | 35/39, 1 ph | **10**, 1 extra | **7**, 1 extra |
| A + B | recall 0.897, 1 phantom (CI test fails) | 35/39 | 11, 2 extra | 8, 1 extra |

- Shipped **B only**. A helps the new clips a little but brings back a rear-hand echo on the lead-hook
  fixture, so it is rejected. B is stable across 400–450 ms / 20–30° (same results).
- Still wrong after B: the phantom during guard on clip 1; every side-view punch is typed "hook"
  (typing assumes a front view) — count is usable from the side, type is not.
- Caveat: two clips, truth by one labeller from small stills. Direction is clear, the exact
  percentages are not. CV suite 13/13 (one earlier run of the same code reported 12 passed with no
  failure listed; not reproduced).

## 10. Round 5 (2026-12-02): third free clip — the best-case view
10.5 s, 60 fps source, outdoors, even light, **front view, full body**, free shadowboxing with hooks
and overhands; from ≈ 8.5 s the fighter stops and walks toward the camera in guard. Not committed.
(Two more uploads, IMG_6181 / IMG_6182, are the clips already in the fixture — same durations.)

- Detector (with the §9 change), lite @ 10 fps: **16 punches** — 8 "jab", 6 "cross", 2 "hook".
- By eye (6 fps stills, one labeller): **≈ 16–18 punches, all before ≈ 8.3 s**, at least 5 of them
  hooks / overhands.
- Count: 14 detections fall inside the action (≈ 14 of ≈ 17) and **2 are after it** (8.5 s, 10.0 s —
  while he walks toward the camera with his hands up). So the total looks right partly by accident.
- Type: hooks and overhands thrown in combination are mostly typed jab / cross. Typing was built on
  single, isolated hooks.
- Pattern across the three clips: counting during action is now roughly 70–85%; **phantoms appear
  when the fighter is NOT punching** (standing at the start of clip 1, walking in clip 3). That is
  the next target, then typing in combinations.

## 11. Round 6 (2026-12-02): phantoms while not punching — not separable with today's features
The three phantoms seen by eye (clip 1 at 0.7 s standing; clip 3 at 8.6 s and 10.1 s walking) plus the
one on fresh dumps of IMG_6155, compared with every real low-angle detection:

| | peak elbow angle | extension | snap velocity | wrist travel |
|---|---|---|---|---|
| phantoms (4) | 35–56° | 0–0.12 | 0.038–0.114 | 0.31–0.47 |
| real front-view straights with a low 2D angle (≥ 8 labelled, ~6 more by eye) | 28–59° | 0–2.1 | 0.015–0.099 | 0.32–0.67 |

Example: real jab IMG_6153 @2.3 s = 51° / 0 / 0.039 / 0.41; phantom clip 3 @10.1 s = 35° / 0 / 0.038 / 0.38.
A straight punch thrown at the camera barely opens the elbow in 2D, so it looks like a small hand
movement in guard. **No threshold on these four numbers removes the phantoms without removing real
jabs**, so no gate was added. Also: every one of these weak events gets confidence 0.8 ("high") —
the confidence is not calibrated.
What would separate them needs data we do not have: labelled no-punch footage (standing, bouncing,
walking, feints) and then either a depth/forward-reach feature tuned on it or a small learned
classifier on the landmark window. Requested from the owner.

## 12. Round 7 (2026-12-02): freely licensed clips, run on the owner's laptop — and what they show
Commons was reachable from the cloud session only for search (downloads refused by its robot policy),
so the owner's laptop session downloaded two files in a browser, cut clips, labelled peaks by eye
BEFORE running the system, and ran `scripts/punch-eval` (lite @ 10 fps, `lib/` unchanged from main).
Sources: *Boxing Heavy Bag Analysis* (UncleSamPatriot, CC BY 4.0) and *(Objectif Tokyo 2020) Portrait
Maïva Hamadouche* (Saint-Quentin-en-Yvelines, CC BY 3.0). Clips stay on the laptop; nothing in the repo.

| clip | condition | truth | detected | matched | arm visibility (median) |
|---|---|---|---|---|---|
| clip01 | bag, from behind, full body | 6 | 5 | 3 | 0.18 |
| clip02 | bag, from behind, partly slow motion | 2 | 1 | 1 | 0.12 |
| clip03 | shadowboxing, side view | 5 | 3 | 2 | 0.26 |
| clip04 | bag, side view, close, waist up | 4 | 9 | 2 | 0.31 |
| idle01 | walking, shaking arms out | 0 | **4** | – | 0.39 |
| idle02 | standing, talking | 0 | 0 | – | 0.89 |
Total on the punching clips: recall 8/17, precision 8/18. One labeller, edited footage with camera cuts
inside clips (the app never sees a cut), so these are indicative only.

**The pattern over all 15 clips measured so far (arm visibility = median of the mean visibility of
shoulders, elbows, wrists):**
| arm visibility | clips | behaviour |
|---|---|---|
| 0.77–0.97 | 6 fixture clips, owner's clips 1 and 3, idle02 | 70–100% of punches found, 0–2 phantoms per clip |
| 0.12–0.41 | owner's clip 2 (side), clip01–04, idle01 | about half found, as many wrong detections, types meaningless, 4 phantoms in 7.5 s idle |
Nothing measured between 0.41 and 0.77.

**Change:** `summary.armVisibility` is stored per round and `computeSessionConfidence` returns "low" below
0.5 — the round is capped and shows the camera tips instead of a confident score. This does not make the
detector better from the side or from behind; it stops the app from presenting those rounds as reliable.
Not solved: phantoms in a well-seen front view (§11), punch types in combinations and from the side.

