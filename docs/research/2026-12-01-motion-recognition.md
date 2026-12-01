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

