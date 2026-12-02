/**
 * Punch Phase Detector — dual-hand, stateful, frame-by-frame.
 *
 * Designed for front-facing laptop/mobile camera (~10fps, MediaPipe lite).
 * Receives RAW (unsmoothed) landmarks from usePoseDetection.js.
 *
 * DESIGN PRINCIPLES:
 *   - All motion measured relative to shoulder. Body sway cancels out.
 *   - Angle EMA stabilises elbow threshold crossing without lag-killing peaks.
 *   - Z smoothed separately — MediaPipe lite z is very noisy.
 *   - Intent-first gating: high-velocity punches bypass secondary gates.
 *   - Upper-body framing mode: auto-relaxes thresholds when hips not visible.
 *   - Stance: lead hand (orthodox/southpaw) is the user setting; shoulder depth only gives a hint.
 *   - Soft confidence: marginal punches accepted with lower confidence score.
 *   - Arc classifier: lateral sweep + bounded extension = hook, not misclassified cross.
 *   - All reject/accept reasons stored on punch events and live data for debug.
 */

// ── Detection gates ────────────────────────────────────────────────────────────
const ANGLE_GUARD         = 68;
const ANGLE_EXTEND        = 75;    // lowered from 105 — EMA lag means 105 was too slow to catch real punches
const VEL_MIN_NORM        = 0.042; // min normalized velocity to enter extending (was 0.050)
const EXT_DELTA_NORM      = 0.10;  // arm extension minimum — full-body framing (was 0.12)
const EXT_DELTA_UPPER     = 0.065; // arm extension minimum — upper-body-only framing (new)
const SNAP_BYPASS_VEL     = 0.130; // normVel above this bypasses extDeltaNorm entirely (intent priority)
const Z_FWD_GATE          = -0.018;
const Z_FWD_MIN_EXT       = 0.025; // was 0.030
// Bilateral false-positive gates (body approach / phone jerk)
const BILATERAL_Z_THRESH  = -0.012;
const BILATERAL_Z_DIFF_MAX= 0.010; // was 0.007 — more lenient asymmetry
const BILATERAL_VEL_THRESH= 0.050;
const BILATERAL_VEL_RATIO = 3.0;   // raised from 1.7 — real punch should be 3× faster than non-punching hand
const TOO_CLOSE_SW        = 0.52;

// ── Smoothing ──────────────────────────────────────────────────────────────────
const ANGLE_EMA_ALPHA     = 0.50;
const Z_EMA_ALPHA         = 0.35;
const GUARD_ALPHA         = 0.15;
const GUARD_CALIB_ALPHA   = 0.40;
const VIS_EMA_ALPHA       = 0.25;

// ── Stability gates ────────────────────────────────────────────────────────────
const ANGLE_MIN_RATE      = 2.0;   // was 3.0 — slightly more lenient
const VEL_HIGH_BYPASS     = 0.110; // normVel bypasses angle-rate gate
const EXT_BYPASS_RATE     = 0.085;
const MIN_EXTEND_MS       = 80;    // was 90
const PUNCH_COOLDOWN_MS   = 220;   // 220ms allows ~4 punches/sec for real boxing combos
const CALIB_FRAMES        = 4;     // was 6 — faster warmup
const TRACK_UNSTABLE_VIS  = 0.35;  // was 0.38 — slightly more tolerant
// Cross/shoulder gate: arm must be faster than shoulder by THIS ratio.
// Was 1.5 — too tight. During a cross/overhand, shoulder rotates INTO the punch.
// Wrist only needs to be 2.2× faster than shoulder, not 3-4× faster.
const WRIST_DOMINANCE_RATIO = 4.0; // raised from 2.2 — shoulder always rotates during punches, needs high threshold
const SHOULDER_MOVE_THRESH  = 0.035;

// ── Hook arc classifier ────────────────────────────────────────────────────────
// True hooks have: lateral arc + arm stays bent + some extension (arm opens from guard)
// Guard sway has zero extension and low lateral ratio — must not classify as hook.
const HOOK_MAX_PEAK_ANGLE = 140;  // hook arm doesn't fully straighten
const HOOK_MIN_PEAK_ANGLE = 108;  // arm must open past guard — elbow flare angle increase
const HOOK_MIN_LATERAL    = 0.52; // lateral ratio must be significant
const HOOK_ARC_DIST_MAX   = 0.14; // normalized dist increase — hooks extend less than straights
const HOOK_MIN_EXT        = 0.05; // minimum arm extension — hook requires elbow to flare open

// ── Upper-body framing ─────────────────────────────────────────────────────────
// When shoulder width > this in normalized coords, user is close → likely upper-body only.
// Relax EXT_DELTA threshold and disable z-reliability assumption.
const UPPER_BODY_SW_THRESH = 0.38;

// ── Guard-hand phantom gate ────────────────────────────────────────────────────
// When the torso turns for a punch, the guard hand's shoulder moves back, so the
// shoulder-relative signals above read the *guard* hand as "extending". A real punch
// moves the fist away from the HEAD; a guard hand stays at the chin. So every punch
// must show the wrist travelling at least this far (in shoulder-widths) from its guard
// spot, measured relative to the nose. Labelled clips: guard-hand phantoms ≤ 0.21,
// real jabs ≥ 0.35 (thrown straight at the camera), crosses ≥ 0.5.
const MIN_HEAD_TRAVEL     = 0.28;  // midway between the two
const TRAVEL_LOOKBACK_MS  = 400;   // the peak can come just before the detector enters "extending"
const TRAVEL_HISTORY_MS   = 2500;
const GUARD_ANCHOR_ALPHA  = 0.15;
const GUARD_ANCHOR_RADIUS = 0.20;  // only follow the guard spot while the hand is near it

// ── 3D punch type (MediaPipe world landmarks) ─────────────────────────────────
// Seen from the front, a hook and a cross both look like "an arm across the body"
// in 2D — the 2D arc classifier labelled real jab–crosses as hooks and real hooks
// as crosses. In 3D they differ: a straight punch reaches out AND toward the
// camera; a lead hook stays short (bent arm), a rear hook goes sideways, not
// toward the camera. Measured at the frame of maximum reach, in shoulder-widths
// (labelled southpaw clips, scripts/punch-eval):
//   jab  reach 1.06–1.37, forward/reach 0.92–0.97
//   cross reach 1.16–1.42, forward/reach 0.24–0.55
//   lead hook reach 0.86–0.91 · rear hook reach 0.95–1.25, forward/reach ≤ 0.25
const HOOK_MAX_REACH      = 1.0;   // shorter than this at full reach = bent-arm punch
const HOOK_MAX_FWD_RATIO  = 0.2;   // reaching sideways rather than at the camera
const HOOK_SOFT_FWD_RATIO = 0.3;   // …or a bit forward but with a clearly bent elbow
const HOOK_SOFT_ELBOW     = 100;   // degrees (3D)
const HOOK_OWN_SIDE       = -0.15; // a short punch whose wrist stays on its own side is a jab caught early, not a hook

// ── Lead hook from 3D (world landmarks) ───────────────────────────────────────
// Seen from the front, a lead hook barely opens the elbow in 2D (upper arm and
// forearm overlap), so the angle-driven state machine never fires on it. In 3D
// it is distinctive: the elbow LIFTS to shoulder height and the fist swings
// from its own side to the middle of the body within ~0.3 s. The guard hand
// covering the face during the wind-up also moves to the middle, but with the
// elbow down; a jab moves the fist out, not in. Measured (shoulder-widths,
// southpaw clips IMG_6181 + IMG_6155): lead hooks swing 0.54–0.79 with the
// elbow at −0.20…+0.04 below the shoulder; no other hand in any labelled clip
// passes (guard hands: elbow ≤ −0.35; jab retraction: swing ≤ 0.16).
const LEAD_HOOK_MIN_SWING  = 0.35;  // fist moves this far toward the body's middle…
const LEAD_HOOK_WINDOW_MS  = 350;   // …within this long
const LEAD_HOOK_ELBOW_RISE = -0.25; // elbow no lower than this below the shoulder
const LEAD_HOOK_WRIST_LOW  = 0.10;  // fist no lower than this below the shoulder
const LEAD_HOOK_ELBOW_MIN  = 75;    // bent arm (3D degrees)…
const LEAD_HOOK_ELBOW_MAX  = 130;   // …not a straight punch
const LEAD_HOOK_MAX_REACH  = 1.05;
const LEAD_HOOK_REFRACTORY_MS = 400;
// The rear (guard) hand moves with the body during a lead hook and can slip
// past the phantom gate. Within this window of a lead hook, a rear-hand punch
// must travel like a real one (crosses travel ≥ 0.51; echoes 0.29–0.37).
const LEAD_HOOK_ECHO_MS     = 400;
const LEAD_HOOK_ECHO_TRAVEL = 0.45;

/** Pure: is this world-arm frame (with the frames just before it) a lead hook? */
export function _isLeadHook3D(cur, recent) {
  if (!cur || !recent?.length) return false;
  const swing = Math.max(...recent.map((h) => h.side)) - cur.side;
  return swing >= LEAD_HOOK_MIN_SWING
    && cur.rise >= LEAD_HOOK_ELBOW_RISE
    && cur.wristLow <= LEAD_HOOK_WRIST_LOW
    && cur.elbow >= LEAD_HOOK_ELBOW_MIN && cur.elbow <= LEAD_HOOK_ELBOW_MAX
    && cur.reach < LEAD_HOOK_MAX_REACH;
}

// ── Other ──────────────────────────────────────────────────────────────────────
const MIN_VIS             = 0.45;  // was 0.50 — accept slightly lower visibility
const GENUINE_PEAK_DELTA  = 5;
const EXTEND_TIMEOUT_MS   = 1200;
// Recoil ends when the elbow has closed again — back under the guard angle, or RECOIL_DROP_DEG
// below this punch's peak (a loose shadowboxing guard never gets under ANGLE_GUARD, and the hand
// used to sit in "recoiling" for ~1 s, unable to start its next punch).
const RECOIL_TIMEOUT_MS   = 450;   // was 900
const RECOIL_DROP_DEG     = 30;

// ── Geometry ──────────────────────────────────────────────────────────────────

function _dist3D(a, b) {
  const dx = a.x - b.x, dy = a.y - b.y, dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
}

function _angleDeg3D(a, v, b) {
  const p = [a.x - v.x, a.y - v.y, (a.z ?? 0) - (v.z ?? 0)];
  const q = [b.x - v.x, b.y - v.y, (b.z ?? 0) - (v.z ?? 0)];
  const m = Math.hypot(...p) * Math.hypot(...q);
  if (!m) return 0;
  return (Math.acos(Math.min(1, Math.max(-1, (p[0] * q[0] + p[1] * q[1] + p[2] * q[2]) / m))) * 180) / Math.PI;
}

/** Hook vs straight from the punch's 3D shape at full reach (see HOOK_* constants). */
export function _isHook3D({ reach, fwd, elbow, across = 0 }) {
  if (reach < HOOK_MAX_REACH) return across > HOOK_OWN_SIDE;
  const fr = fwd / Math.max(reach, 0.01);
  if (fr < HOOK_MAX_FWD_RATIO) return true;
  return fr < HOOK_SOFT_FWD_RATIO && elbow < HOOK_SOFT_ELBOW;
}

function _angleDeg(a, vertex, b) {
  const ax = a.x - vertex.x, ay = a.y - vertex.y;
  const bx = b.x - vertex.x, by = b.y - vertex.y;
  const dot  = ax * bx + ay * by;
  const magA = Math.sqrt(ax * ax + ay * ay);
  const magB = Math.sqrt(bx * bx + by * by);
  if (!magA || !magB) return 0;
  return (Math.acos(Math.min(1, Math.max(-1, dot / (magA * magB)))) * 180) / Math.PI;
}

// ── Multi-factor punch type scoring ───────────────────────────────────────────
//
// Intent-first: arm extension (dist increase) is the PRIMARY indicator of a straight punch.
// Lateral ratio still used but only dominant when extension evidence is absent.
// Hook = lateral arc + bounded extension + bent arm.

function _typeScores(peakAngle, relExtMaxX, relExtMaxY, zForwardTotal, distIncrease, shoulderWidth) {
  let straight = 0, hook = 0;
  const reasons = [];
  const sw = Math.max(shoulderWidth, 0.10);
  const extNorm = distIncrease / sw; // arm extension normalized by shoulder width

  // ── Elbow angle ────────────────────────────────────────────────────────────
  if      (peakAngle >= 145) { straight += 3; reasons.push(`a${peakAngle}s3`); }
  else if (peakAngle >= 128) { straight += 2; reasons.push(`a${peakAngle}s2`); }
  else if (peakAngle >= 118) { straight += 1; reasons.push(`a${peakAngle}s1`); }
  else if (peakAngle <  115) {
    // Low 2D angle has two causes: (a) real hook (lateral arc), (b) front-camera straight punch
    // (foreshortening — arm goes toward camera, 2D angle barely changes).
    // Distinguish: front-camera straight has strong z-forward AND some extension.
    // Hook has lateral arc but NOT significant z-forward.
    if (zForwardTotal < -0.025 && extNorm > 0.05) {
      straight += 1; reasons.push(`a${peakAngle}zFwd s1`);
    } else {
      hook     += 3; reasons.push(`a${peakAngle}h3`);
    }
  }
  else                       { hook     += 1; reasons.push(`a${peakAngle}h1`); }

  // ── Arm extension (STRONGER weight than before) ────────────────────────────
  // A cross extends significantly even if it looks diagonal from the front camera.
  // This is the primary indicator of INTENT to punch straight (not arc).
  if      (extNorm > 0.22) { straight += 3; reasons.push(`dist${extNorm.toFixed(2)}s3`); }
  else if (extNorm > 0.14) { straight += 2; reasons.push(`dist${extNorm.toFixed(2)}s2`); }
  else if (extNorm > 0.07) { straight += 1; reasons.push(`dist${extNorm.toFixed(2)}s1`); }
  // NOTE: extNorm < 0.05 no longer awards hook points — zero extension is guard sway, not hook

  // ── Lateral ratio ──────────────────────────────────────────────────────────
  // Hook requires ALL: lateral arc + elbow flare (angle in range) + minimum extension.
  // Guard sway has zero extension — never scores as hook.
  const lateralTotal = relExtMaxX + relExtMaxY;
  const lateralRatio = lateralTotal > 0 ? relExtMaxX / lateralTotal : 0;
  const isForward    = zForwardTotal < -0.015;
  const hasHookExt   = extNorm >= HOOK_MIN_EXT;                  // arm must open from guard
  const hasHookAngle = peakAngle >= HOOK_MIN_PEAK_ANGLE && peakAngle <= HOOK_MAX_PEAK_ANGLE;
  const isHookArc    = lateralRatio > HOOK_MIN_LATERAL
    && hasHookAngle
    && hasHookExt
    && extNorm <= HOOK_ARC_DIST_MAX;

  if      (isHookArc)                                               { hook     += 2; reasons.push(`arc${Math.round(lateralRatio*100)}h2`); }
  else if (lateralRatio > 0.70 && !isForward && hasHookExt)        { hook     += 1; reasons.push(`lat${Math.round(lateralRatio*100)}h1`); }
  else if (lateralRatio > 0.55 &&  isForward)                      { straight += 1; reasons.push(`lat${Math.round(lateralRatio*100)}+zFwd s1`); }
  else if (lateralRatio < 0.35)                                     { straight += 1; reasons.push(`lat${Math.round(lateralRatio*100)} s1`); }

  // ── Z-forward contribution ─────────────────────────────────────────────────
  if      (zForwardTotal < -0.05)  { straight += 2; reasons.push("zf s2"); }
  else if (zForwardTotal < -0.015) { straight += 1; reasons.push("zf s1"); }

  return { straight, hook, lateralRatio, reasons: reasons.join(" ") };
}

// ── Single-hand state machine ─────────────────────────────────────────────────

class _HandTracker {
  constructor(hand, sIdx, eIdx, wIdx, shOtherIdx) {
    this.hand       = hand;
    this.sIdx       = sIdx;
    this.eIdx       = eIdx;
    this.wIdx       = wIdx;
    this.shOtherIdx = shOtherIdx;

    this._events        = [];
    this._live          = this._emptyLive();
    this._isLeadHand    = (hand === "left"); // default: orthodox

    // Session-persistent
    this._guardBaseDist  = null;
    this._smoothAngle    = null;
    this._prevSmoothAngle= null;
    this._smoothZRel     = 0;
    this._lastPunchTs    = 0;
    this._calibFrames    = 0;
    this._rollingVis     = null;
    this._trackingStable = true;
    this._prevShPos      = null;
    this._rejectCounts   = { calib: 0, cooldown: 0, unstable: 0, rate: 0, noExt: 0, brief: 0, body: 0, jerk: 0, lowVel: 0, noTravel: 0 };
    this._acceptCounts   = { full: 0, snap_bypass: 0, upper_body: 0, lead_hook_3d: 0 };
    this._guardAnchor    = null;   // head-relative wrist at guard (shoulder-widths)
    this._travelHist     = [];     // [{ t, d }] distance from the guard spot
    this._worldHist      = [];     // [{ t, reach, fwd, elbow, across, side, rise, wristLow }] from world landmarks
    this._lastLeadHook3DTs = 0;
    this._other          = null;   // the other hand's tracker (set by PunchPhaseDetector)

    this._resetPunch();
  }

  _emptyLive() {
    return {
      phase: "guard",
      elbowAngle: 0, angleRate: 0,
      relWristX: 0, relWristY: 0,
      relVel: 0, normVel: 0,
      extDelta: 0, extDeltaNorm: 0,
      guardBase: 0, shoulderWidth: 0, shoulderWristDist: 0,
      smoothZRel: 0,
      bodyApproach: false, phoneJerk: false, cameraTooClose: false, shoulderMoving: false,
      calibrated: false, trackingOK: true, rollingVis: 100, cooldownLeft: 0,
      straightScore: 0, hookScore: 0,
      forwardDelta: 0, lateralPct: 0,
      classifyHint: "—", triggerReason: "—",
      framingMode: "full", snapBypass: false, headTravel: 0,
    };
  }

  _resetPunch() {
    this._phase          = "guard";
    this._prevRelXY      = null;
    this._prevRelZ       = null;
    this._peakAngle      = 0;
    this._snapRelVel     = 0;
    this._recoilVelocity = 0;
    this._peakTs         = null;
    this._phaseStartMs   = null;
    this._lastUpdateMs   = null;
    this._extendStartRel = null;
    this._relExtMaxX     = 0;
    this._relExtMaxY     = 0;
    this._zForwardTotal  = 0;
    this._distAtStart    = 0;
    this._distAtPeak     = 0;
    this._snapBypassUsed = false;
    this._zFwdEntry      = false;
    this._upperBodyMode  = false;
  }

  resetSession() {
    this._resetPunch();
    this._guardBaseDist   = null;
    this._smoothAngle     = null;
    this._prevSmoothAngle = null;
    this._smoothZRel      = 0;
    this._lastPunchTs     = 0;
    this._calibFrames     = 0;
    this._rollingVis      = null;
    this._trackingStable  = true;
    this._prevShPos       = null;
    this._rejectCounts    = { calib: 0, cooldown: 0, unstable: 0, rate: 0, noExt: 0, brief: 0, body: 0, jerk: 0, lowVel: 0, noTravel: 0 };
    this._acceptCounts    = { full: 0, snap_bypass: 0, upper_body: 0, lead_hook_3d: 0 };
    this._guardAnchor     = null;
    this._travelHist      = [];
    this._worldHist       = [];
    this._lastLeadHook3DTs = 0;
    this._events          = [];
    this._live            = this._emptyLive();
  }

  setLeadHand(isLead) { this._isLeadHand = isLead; }
  getLiveData() { return { ...this._live }; }

  update(landmarks, bodyApproach = false, phoneJerk = false, world = null) {
    if (!landmarks || landmarks.length < Math.max(this.wIdx, this.shOtherIdx) + 1) return null;

    const now = Date.now();

    // If too much time has passed between frames (user left frame, phone moved),
    // reset to guard to avoid stale state recording phantom punches
    if (this._lastUpdateMs && now - this._lastUpdateMs > 2000 && this._phase !== "guard") {
      this._resetPunch();
    }
    this._lastUpdateMs = now;

    const sh      = landmarks[this.sIdx];
    const el      = landmarks[this.eIdx];
    const wr      = landmarks[this.wIdx];
    const shOther = landmarks[this.shOtherIdx];

    if (
      (sh?.visibility ?? 0) < MIN_VIS ||
      (el?.visibility ?? 0) < MIN_VIS ||
      (wr?.visibility ?? 0) < MIN_VIS
    ) return null;

    // ── Rolling joint visibility ───────────────────────────────────────────────
    const minVis = Math.min(sh.visibility ?? 1, el.visibility ?? 1, wr.visibility ?? 1);
    this._rollingVis     = this._rollingVis === null
      ? minVis
      : VIS_EMA_ALPHA * minVis + (1 - VIS_EMA_ALPHA) * this._rollingVis;
    this._trackingStable = (this._rollingVis ?? 1) >= TRACK_UNSTABLE_VIS;

    // ── Shoulder width ────────────────────────────────────────────────────────
    const shoulderWidth = Math.max(_dist3D(sh, shOther), 0.10);

    // ── Mobile/upper-body framing mode ────────────────────────────────────────
    // When camera is close or hips not visible, shoulderWidth is large in normalized coords.
    // Relax extension threshold — arm extension appears smaller in close framing.
    const upperBodyMode = shoulderWidth > UPPER_BODY_SW_THRESH;
    const effectiveExtDelta = upperBodyMode ? EXT_DELTA_UPPER : EXT_DELTA_NORM;

    // ── Shoulder-relative wrist position ─────────────────────────────────────
    const relX = wr.x - sh.x;
    const relY = wr.y - sh.y;
    const relZ = (wr.z ?? 0) - (sh.z ?? 0);

    this._trackHeadTravel(landmarks[0], wr, shoulderWidth, now);
    this._trackWorldArm(world, now);
    if (world && this._isLeadHand && !phoneJerk && this._trackingStable && this._calibFrames >= CALIB_FRAMES
        && now - this._lastPunchTs >= LEAD_HOOK_REFRACTORY_MS) {
      const cur = this._worldHist[this._worldHist.length - 1];
      const recent = cur && cur.t === now
        ? this._worldHist.filter((h) => h.t < now && now - h.t <= LEAD_HOOK_WINDOW_MS)
        : [];
      if (_isLeadHook3D(cur, recent)) {
        this._recordLeadHook3D(cur, recent, now);
        return { phase: this._phase, elbowAngle: Math.round(this._smoothAngle ?? 0), velocity: 0 };
      }
    }

    // ── Relative xy velocity ──────────────────────────────────────────────────
    const relVelXY = this._prevRelXY
      ? Math.sqrt((relX - this._prevRelXY.x) ** 2 + (relY - this._prevRelXY.y) ** 2)
      : 0;
    const normVel = relVelXY / shoulderWidth;

    // ── Z-delta, smoothed ─────────────────────────────────────────────────────
    const zRelDeltaRaw = this._prevRelZ !== null ? relZ - this._prevRelZ : 0;
    this._smoothZRel   = Z_EMA_ALPHA * zRelDeltaRaw + (1 - Z_EMA_ALPHA) * this._smoothZRel;

    this._prevRelXY = { x: relX, y: relY };
    this._prevRelZ  = relZ;

    // ── Elbow angle, smoothed ─────────────────────────────────────────────────
    const rawAngle    = _angleDeg(sh, el, wr);
    this._smoothAngle = this._smoothAngle === null
      ? rawAngle
      : ANGLE_EMA_ALPHA * rawAngle + (1 - ANGLE_EMA_ALPHA) * this._smoothAngle;
    const angle     = this._smoothAngle;
    const angleRate = this._prevSmoothAngle !== null ? angle - this._prevSmoothAngle : 0;
    this._prevSmoothAngle = angle;

    // ── Shoulder-wrist distance ───────────────────────────────────────────────
    const dist = _dist3D(sh, wr);

    // ── Guard baseline ────────────────────────────────────────────────────────
    if (this._phase === "guard") {
      const baseAlpha = this._calibFrames < CALIB_FRAMES ? GUARD_CALIB_ALPHA : GUARD_ALPHA;
      this._guardBaseDist = this._guardBaseDist === null
        ? dist
        : baseAlpha * dist + (1 - baseAlpha) * this._guardBaseDist;
      if (this._trackingStable) this._calibFrames = Math.min(this._calibFrames + 1, CALIB_FRAMES + 1);
    }
    const guardBase    = this._guardBaseDist ?? dist;
    const extDelta     = dist - guardBase;
    const extDeltaNorm = extDelta / shoulderWidth;

    // ── Shoulder movement gate ────────────────────────────────────────────────
    // During a cross, the shoulder rotates INTO the punch — so shoulder DOES move.
    // Threshold raised to 2.2× so body-sway (slow, both shoulders) still filtered
    // but cross (arm dominant over shoulder rotation) passes through.
    const shVelRaw = this._prevShPos
      ? Math.sqrt((sh.x - this._prevShPos.x) ** 2 + (sh.y - this._prevShPos.y) ** 2)
      : 0;
    const shVelNorm = shVelRaw / shoulderWidth;
    this._prevShPos = { x: sh.x, y: sh.y };
    const shoulderBodyMoving = shVelNorm > SHOULDER_MOVE_THRESH
      && normVel <= shVelNorm * WRIST_DOMINANCE_RATIO;

    const isCalibrated = this._calibFrames >= CALIB_FRAMES;
    const cooldownLeft = Math.max(0, PUNCH_COOLDOWN_MS - (now - this._lastPunchTs));

    // ── Intent-first bypass gates ─────────────────────────────────────────────
    // Very fast snaps: bypass extension check entirely (arm is clearly punching)
    const snapBypass = normVel > SNAP_BYPASS_VEL;

    // ── Live data ─────────────────────────────────────────────────────────────
    this._live.phase             = this._phase;
    this._live.elbowAngle        = Math.round(angle);
    this._live.angleRate         = Math.round(angleRate * 10) / 10;
    this._live.relWristX         = Math.round(relX * 1000) / 1000;
    this._live.relWristY         = Math.round(relY * 1000) / 1000;
    this._live.relVel            = Math.round(relVelXY * 1000) / 1000;
    this._live.normVel           = Math.round(normVel * 1000) / 1000;
    this._live.extDelta          = Math.round(extDelta * 1000) / 1000;
    this._live.extDeltaNorm      = Math.round(extDeltaNorm * 100) / 100;
    this._live.guardBase         = Math.round(guardBase * 1000) / 1000;
    this._live.shoulderWidth     = Math.round(shoulderWidth * 1000) / 1000;
    this._live.shoulderWristDist = Math.round(dist * 1000) / 1000;
    this._live.smoothZRel        = Math.round(this._smoothZRel * 1000) / 1000;
    this._live.bodyApproach      = bodyApproach;
    this._live.phoneJerk         = phoneJerk;
    this._live.cameraTooClose    = shoulderWidth > TOO_CLOSE_SW;
    this._live.shoulderMoving    = shoulderBodyMoving;
    this._live.calibrated        = isCalibrated;
    this._live.trackingOK        = this._trackingStable;
    this._live.rollingVis        = Math.round((this._rollingVis ?? 1) * 100);
    this._live.cooldownLeft      = cooldownLeft;
    this._live.framingMode       = upperBodyMode ? "upper_body" : "full";
    this._live.snapBypass        = snapBypass;

    switch (this._phase) {
      case "guard": {
        const angleRising = angleRate > ANGLE_MIN_RATE
          || normVel > VEL_HIGH_BYPASS
          || extDeltaNorm > EXT_BYPASS_RATE;
        const onCooldown  = cooldownLeft > 0;

        const cameraTooClose = shoulderWidth > TOO_CLOSE_SW;
        const zFwdValid = !bodyApproach
          && !cameraTooClose
          && this._smoothZRel < Z_FWD_GATE
          && extDeltaNorm > Z_FWD_MIN_EXT;

        // Extension gate — snap bypass only truly "bypasses" when extension would have failed
        const extWithoutSnap = extDeltaNorm > effectiveExtDelta || zFwdValid;
        const extOK = extWithoutSnap || snapBypass;

        // Bilateral (phone jerk / metro) gate: always applies — metro moves BOTH hands at equal
        // velocity so ratio stays near 1.0. Snap bypass must NOT override this gate because a
        // metro spike looks identical to snap bypass on the holding hand.
        // Shoulder gate: snap bypass still overrides — during a cross the shoulder rotates INTO
        // the punch (one-hand motion, not bilateral), so high wrist velocity IS the evidence.
        const jerkBlocked     = phoneJerk;
        const shoulderBlocked = shoulderBodyMoving && !snapBypass;

        // Angle gate: normally requires elbow to open to ANGLE_EXTEND (75°).
        // Front-camera straight punches (jab/cross aimed directly at camera) never open much
        // in 2D due to foreshortening — the arm extends in Z, not X/Y.
        // When z-forward evidence is strong, bypass the 2D angle requirement.
        const angleGateOK = angle > ANGLE_EXTEND || zFwdValid;

        const canEnter = angleGateOK
          && normVel > VEL_MIN_NORM
          && angleRising
          && extOK
          && isCalibrated
          && this._trackingStable
          && !onCooldown
          && !jerkBlocked
          && !shoulderBlocked;

        if (canEnter) {
          this._phase          = "extending";
          this._phaseStartMs   = now;
          this._peakAngle      = angle;
          this._snapRelVel     = relVelXY;
          this._extendStartRel = { x: relX, y: relY };
          this._relExtMaxX     = 0;
          this._relExtMaxY     = 0;
          this._zForwardTotal  = 0;
          this._distAtStart    = dist;
          this._distAtPeak     = dist;
          this._snapBypassUsed = snapBypass && !extWithoutSnap; // true only when snap actually bypassed the extension gate
          this._zFwdEntry      = zFwdValid && !(angle > ANGLE_EXTEND); // entered via z-forward bypass (foreshortening)
          this._upperBodyMode  = upperBodyMode;
          const modeStr    = upperBodyMode ? " UB" : "";
          const bypassStr  = snapBypass ? " SNAP" : "";
          const zFwdStr    = (zFwdValid && !(angle > ANGLE_EXTEND)) ? " ZFWD" : "";
          this._live.triggerReason =
            `ang${Math.round(angle)} nV${normVel.toFixed(3)} ` +
            `extN${extDeltaNorm.toFixed(2)} rate${angleRate.toFixed(1)} ` +
            `zS${this._smoothZRel.toFixed(3)}${modeStr}${bypassStr}${zFwdStr}`;
        } else if (angle > ANGLE_EXTEND && normVel > VEL_MIN_NORM * 0.7) {
          // Near-miss: log rejection reason
          if (shoulderBlocked) {
            this._live.triggerReason = `sh-move sh${shVelNorm.toFixed(3)} w/s=${(normVel/Math.max(shVelNorm,0.001)).toFixed(1)} (need ${WRIST_DOMINANCE_RATIO}×)`;
            this._rejectCounts.body++;
          } else if (jerkBlocked) {
            this._live.triggerReason = `phoneJerk vel${this._live.normVel.toFixed(3)} ratio<${BILATERAL_VEL_RATIO}`;
            this._rejectCounts.jerk++;
          } else if (!isCalibrated) {
            this._live.triggerReason = `calib ${this._calibFrames}/${CALIB_FRAMES}`;
            this._rejectCounts.calib++;
          } else if (!this._trackingStable) {
            this._live.triggerReason = `unstable vis${this._live.rollingVis}%`;
            this._rejectCounts.unstable++;
          } else if (onCooldown) {
            this._live.triggerReason = `cooldown ${cooldownLeft}ms`;
            this._rejectCounts.cooldown++;
          } else if (!angleRising) {
            this._live.triggerReason = `rate${angleRate.toFixed(1)}<${ANGLE_MIN_RATE}`;
            this._rejectCounts.rate++;
          } else if (!extOK) {
            const modeStr = upperBodyMode ? "(UB)" : "";
            this._live.triggerReason = `noExt e${extDeltaNorm.toFixed(2)}<${effectiveExtDelta}${modeStr} z${this._smoothZRel.toFixed(3)} vel${normVel.toFixed(3)}<${SNAP_BYPASS_VEL}`;
            this._rejectCounts.noExt++;
          } else {
            this._live.triggerReason = `lowVel nV${normVel.toFixed(3)}<${VEL_MIN_NORM}`;
            this._rejectCounts.lowVel++;
          }
        }

        this._live.straightScore = 0;
        this._live.hookScore     = 0;
        this._live.forwardDelta  = 0;
        this._live.lateralPct    = 0;
        this._live.classifyHint  = "—";
        break;
      }

      case "extending": {
        if (angle    > this._peakAngle)  this._peakAngle  = angle;
        if (relVelXY > this._snapRelVel) this._snapRelVel = relVelXY;
        if (dist     > this._distAtPeak) this._distAtPeak = dist;

        if (this._extendStartRel) {
          const dx = Math.abs(relX - this._extendStartRel.x);
          const dy = Math.abs(relY - this._extendStartRel.y);
          if (dx > this._relExtMaxX) this._relExtMaxX = dx;
          if (dy > this._relExtMaxY) this._relExtMaxY = dy;
        }

        if (zRelDeltaRaw < 0) this._zForwardTotal += zRelDeltaRaw;

        const { straight: ss, hook: hs, lateralRatio: lr } = _typeScores(
          this._peakAngle, this._relExtMaxX, this._relExtMaxY,
          this._zForwardTotal, this._distAtPeak - this._distAtStart, shoulderWidth
        );
        this._live.straightScore = ss;
        this._live.hookScore     = hs;
        this._live.forwardDelta  = Math.round(this._zForwardTotal * 1000) / 1000;
        this._live.lateralPct    = Math.round(lr * 100);
        this._live.classifyHint  = ss >= hs
          ? (this._isLeadHand ? "jab?" : "cross?")
          : "hook?";

        const extMs = now - (this._phaseStartMs ?? now);

        if (this._peakAngle > ANGLE_EXTEND && angle < this._peakAngle - 8) {
          this._phase        = "recoiling";
          this._phaseStartMs = now;
          this._peakTs       = this._peakAngle > ANGLE_EXTEND + GENUINE_PEAK_DELTA ? now : null;
          this._recoilVelocity = 0;
        } else if (angle < ANGLE_GUARD) {
          this._recordPunch(shoulderWidth, now);
        } else if (extMs > EXTEND_TIMEOUT_MS && this._peakAngle > ANGLE_EXTEND + GENUINE_PEAK_DELTA) {
          this._recordPunch(shoulderWidth, now);
        }
        break;
      }

      case "recoiling": {
        if (relVelXY > this._recoilVelocity) this._recoilVelocity = relVelXY;
        const recoilMs = now - (this._phaseStartMs ?? now);

        if (angle < ANGLE_GUARD || angle < this._peakAngle - RECOIL_DROP_DEG) {
          this._recordPunch(shoulderWidth, now);
        } else if (recoilMs > RECOIL_TIMEOUT_MS) {
          this._recordPunch(shoulderWidth, now);
        }
        break;
      }
    }

    this._live.phase = this._phase;
    return { phase: this._phase, elbowAngle: Math.round(angle), velocity: Math.round(normVel * 1000) / 1000 };
  }

  /**
   * Wrist position relative to the nose, in shoulder-widths, and its distance from
   * the guard spot. Torso rotation moves the shoulders but not the head-to-guard-hand
   * offset, so this separates real punches from guard-hand phantoms.
   */
  _trackHeadTravel(nose, wr, shoulderWidth, now) {
    if (!nose || (nose.visibility ?? 1) < MIN_VIS) return;
    const p = { x: (wr.x - nose.x) / shoulderWidth, y: (wr.y - nose.y) / shoulderWidth };
    if (!this._guardAnchor) this._guardAnchor = p;
    const d = Math.hypot(p.x - this._guardAnchor.x, p.y - this._guardAnchor.y);
    if (this._phase === "guard" && d < GUARD_ANCHOR_RADIUS) {
      this._guardAnchor = {
        x: this._guardAnchor.x + GUARD_ANCHOR_ALPHA * (p.x - this._guardAnchor.x),
        y: this._guardAnchor.y + GUARD_ANCHOR_ALPHA * (p.y - this._guardAnchor.y),
      };
    }
    this._travelHist.push({ t: now, d });
    while (this._travelHist.length && now - this._travelHist[0].t > TRAVEL_HISTORY_MS) this._travelHist.shift();
    this._live.headTravel = Math.round(d * 100) / 100;
  }

  /** Per-frame 3D arm features from world landmarks (meters, hip-centred, smaller z = closer to camera). */
  _trackWorldArm(world, now) {
    const s = world?.[this.sIdx], e = world?.[this.eIdx], w = world?.[this.wIdx], o = world?.[this.shOtherIdx];
    if (!s || !e || !w || !o) return;
    const sw = Math.max(_dist3D(s, o), 0.05);
    const rel = { x: (w.x - s.x) / sw, y: (w.y - s.y) / sw, z: ((w.z ?? 0) - (s.z ?? 0)) / sw };
    const reach = Math.hypot(rel.x, rel.y, rel.z);
    const fwd = -rel.z;
    const elbow = _angleDeg3D(s, e, w);
    // Toward the other shoulder (+) or out on its own side (−).
    const across = (rel.x * Math.sign(o.x - s.x)) || 0;
    // Fist relative to the middle of the shoulders: + on its own side, − crossed over.
    const side = (((w.x - (s.x + o.x) / 2) * Math.sign(s.x - o.x)) / sw) || 0;
    const rise = ((s.y ?? 0) - (e.y ?? 0)) / sw;     // elbow above (+) / below (−) the shoulder (y points down)
    const wristLow = ((w.y ?? 0) - (s.y ?? 0)) / sw; // fist below (+) / above (−) the shoulder
    this._worldHist.push({ t: now, reach, fwd, elbow, across, side, rise, wristLow });
    while (this._worldHist.length && now - this._worldHist[0].t > TRAVEL_HISTORY_MS) this._worldHist.shift();
  }

  /** 3D shape of this punch at its frame of maximum reach; null without world landmarks. */
  _punchShape3D(now) {
    const from = (this._phaseStartMs ?? now) - TRAVEL_LOOKBACK_MS;
    let best = null;
    for (const h of this._worldHist) if (h.t >= from && (!best || h.reach > best.reach)) best = h;
    return best;
  }

  /** Largest wrist travel from guard since shortly before this punch began; null if the head was not tracked. */
  _punchTravel(now) {
    if (!this._travelHist.length) return null;
    const from = (this._phaseStartMs ?? now) - TRAVEL_LOOKBACK_MS;
    let max = null;
    for (const h of this._travelHist) if (h.t >= from && (max === null || h.d > max)) max = h.d;
    return max;
  }

  _recordPunch(shoulderWidth, now = Date.now()) {
    const extendMs = this._phaseStartMs ? now - this._phaseStartMs : 0;

    // Noise gate: too brief AND angle barely cleared threshold = arm jitter.
    // Snap bypass punches get a more lenient brief gate (fast punches are short).
    const briefThreshold = this._snapBypassUsed ? MIN_EXTEND_MS * 0.5 : MIN_EXTEND_MS;
    if (extendMs < briefThreshold && this._peakAngle < ANGLE_EXTEND + GENUINE_PEAK_DELTA * 2) {
      this._rejectCounts.brief++;
      this._resetPunch();
      return;
    }

    // Absolute minimum angle gate: peakAngle < 25° means the arm barely moved from
    // guard — this is noise/jitter (e.g. a3.24° false positive), not a real punch.
    if (this._peakAngle < 25) {
      this._rejectCounts.brief++;
      this._resetPunch();
      return;
    }

    // Guard-hand phantom gate: the fist never left the guard spot (relative to the head).
    const travel = this._punchTravel(now);
    if (travel !== null && travel < MIN_HEAD_TRAVEL) {
      this._rejectCounts.noTravel++;
      this._live.triggerReason = `noTravel ${travel.toFixed(2)}<${MIN_HEAD_TRAVEL}`;
      this._resetPunch();
      return;
    }

    // Echo of the other hand's lead hook (the guard hand rode along with the body).
    if (this._isLeadEcho(now, travel)) {
      this._rejectCounts.noTravel++;
      this._live.triggerReason = `leadHookEcho travel${travel?.toFixed(2)}`;
      this._resetPunch();
      return;
    }

    const recoilMs = this._peakTs ? now - this._peakTs : null;
    const { straight, hook, lateralRatio, reasons } = _typeScores(
      this._peakAngle, this._relExtMaxX, this._relExtMaxY,
      this._zForwardTotal, this._distAtPeak - this._distAtStart, shoulderWidth
    );

    // Snap bypass = velocity-only detection. Do not classify as hook from velocity alone.
    // Hook requires lateral + extension + elbow flare — snap bypass has none of that evidence.
    // Z-forward entry = punch went toward camera (foreshortening). Low 2D angle ≠ lateral arc.
    // Override hook classification when entry context contradicts arc evidence.
    const snapForcedStraight = this._snapBypassUsed && hook > straight;
    const zFwdForcedStraight = this._zFwdEntry && hook > straight && lateralRatio < 0.50;
    const shape  = this._punchShape3D(now);
    const isHook = shape
      ? _isHook3D(shape)
      : (!snapForcedStraight && !zFwdForcedStraight && hook > straight);   // 2D fallback (no world landmarks)
    const type   = isHook ? "hook" : (this._isLeadHand ? "jab" : "cross");

    const { confidence, confidenceLabel, confidenceReasons } = this._computeConfidence(
      type, { straight, hook, lateralRatio }, shoulderWidth
    );

    // Accept reason: what path was used to accept this punch
    let acceptReason = "full";
    if (this._snapBypassUsed) acceptReason = "snap_bypass";
    else if (this._upperBodyMode) acceptReason = "upper_body";
    this._acceptCounts[acceptReason] = (this._acceptCounts[acceptReason] || 0) + 1;

    this._events.push({
      hand:            this.hand,
      type,
      peakAngle:       Math.round(this._peakAngle),
      snapVelocity:    Math.round(this._snapRelVel     * 1000) / 1000,
      recoilVelocity:  Math.round(this._recoilVelocity * 1000) / 1000,
      recoilMs,
      confidence,
      confidenceLabel,
      confidenceReasons,
      lateralRatio:    Math.round(lateralRatio * 100),
      classifyReasons: shape ? [`3d r${shape.reach.toFixed(2)} f${(shape.fwd / Math.max(shape.reach, 0.01)).toFixed(2)} e${Math.round(shape.elbow)}`] : reasons,
      shape3d:         shape ? { reach: Math.round(shape.reach * 100) / 100, fwd: Math.round(shape.fwd * 100) / 100, elbow: Math.round(shape.elbow), across: Math.round(shape.across * 100) / 100 } : null,
      acceptReason,
      framingMode:     this._upperBodyMode ? "upper_body" : "full",
      travel:          travel === null ? null : Math.round(travel * 100) / 100,
      extNorm:         Math.round(((this._distAtPeak - this._distAtStart) / Math.max(shoulderWidth, 0.10)) * 100) / 100,
      ts: now,
    });
    if (this._events.length > 100) this._events.shift();

    this._lastPunchTs = now;
    this._resetPunch();
  }

  /** A lead hook found by the 3D path (the 2D state machine can't see it). */
  _recordLeadHook3D(cur, recent, now) {
    const swing = Math.max(...recent.map((h) => h.side)) - cur.side;
    this._events.push({
      hand:            this.hand,
      type:            "hook",
      peakAngle:       Math.round(cur.elbow),
      snapVelocity:    null,
      recoilVelocity:  null,
      recoilMs:        null,
      confidence:      0.75,
      confidenceLabel: "high",
      confidenceReasons: "leadHook3d",
      lateralRatio:    null,
      classifyReasons: [`3d leadHook swing${swing.toFixed(2)} rise${cur.rise.toFixed(2)} e${Math.round(cur.elbow)}`],
      shape3d:         { reach: Math.round(cur.reach * 100) / 100, fwd: Math.round(cur.fwd * 100) / 100, elbow: Math.round(cur.elbow), across: Math.round(cur.across * 100) / 100 },
      acceptReason:    "lead_hook_3d",
      framingMode:     "full",
      travel:          null,
      extNorm:         null,
      ts: now,
    });
    if (this._events.length > 100) this._events.shift();
    this._acceptCounts.lead_hook_3d = (this._acceptCounts.lead_hook_3d || 0) + 1;
    this._lastPunchTs = now;
    this._lastLeadHook3DTs = now;
    this._resetPunch();
    // The other hand may already have logged this frame's echo (it updates first).
    this._other?._dropLeadEchoes(now);
  }

  _isLeadEcho(now, travel) {
    const t = this._other?._lastLeadHook3DTs;
    return Boolean(t) && now - t <= LEAD_HOOK_ECHO_MS && (travel ?? 0) < LEAD_HOOK_ECHO_TRAVEL;
  }

  /** Remove low-travel punches logged in this same frame (read by the app only after update()). */
  _dropLeadEchoes(now) {
    const before = this._events.length;
    this._events = this._events.filter((e) => !(e.ts === now && (e.travel ?? 0) < LEAD_HOOK_ECHO_TRAVEL));
    this._rejectCounts.noTravel += before - this._events.length;
  }

  _computeConfidence(type, { straight, hook, lateralRatio }, shoulderWidth) {
    let score = 1.0;
    const reasons = [];

    // Snap velocity too low
    const snapNorm = this._snapRelVel / Math.max(shoulderWidth, 0.10);
    if      (snapNorm < VEL_MIN_NORM * 1.5) { score -= 0.25; reasons.push("lowSnap"); }
    else if (snapNorm < VEL_MIN_NORM * 2.5) { score -= 0.10; reasons.push("modSnap"); }

    // Peak angle barely above threshold
    if (this._peakAngle < ANGLE_EXTEND + GENUINE_PEAK_DELTA) { score -= 0.20; reasons.push("marginalAngle"); }

    // Classification uncertain
    const diff = Math.abs(straight - hook);
    if      (diff === 0) { score -= 0.30; reasons.push("typeUncertain"); }
    else if (diff === 1) { score -= 0.15; reasons.push("typeMarginal"); }

    // Hook without lateral arc — likely a cross that got misclassified
    if (type === "hook" && lateralRatio < 0.40) { score -= 0.20; reasons.push("hookNoArc"); }

    // Unstable tracking
    if (!this._trackingStable) { score -= 0.15; reasons.push("unstable"); }

    // Snap bypass: confidence slightly reduced (extension not confirmed)
    if (this._snapBypassUsed) { score -= 0.10; reasons.push("snapBypass"); }

    // Upper-body mode: slight confidence reduction (thresholds relaxed)
    if (this._upperBodyMode && !this._snapBypassUsed) { score -= 0.05; reasons.push("upperBody"); }

    score = Math.max(0, Math.min(1, score));
    const confidenceLabel = score >= 0.70 ? "high" : score >= 0.45 ? "medium" : "low";
    return { confidence: Math.round(score * 100) / 100, confidenceLabel, confidenceReasons: reasons.join(",") };
  }

  get phase()  { return this._phase; }
  getEvents()  { return [...this._events]; }
}

// ── Stance ────────────────────────────────────────────────────────────────────
// Which hand is the lead (jab) hand is the USER'S SETTING. It used to be
// inferred from how often each hand punched (left ≥ right → orthodox), so a
// fighter who threw more crosses than jabs was flipped to "southpaw" mid-
// session and every jab/cross label swapped. Now the setting is fixed; we only
// compute a geometric *hint* — in a boxing stance the lead shoulder is closer
// to the camera — so the UI can suggest switching.
const STANCE_HINT_MIN_SAMPLES = 15;
const STANCE_HINT_DZ = 0.03; // normalized depth gap between shoulders

/** Pure: stance hint from samples of (leftShoulder.z − rightShoulder.z). Smaller z = closer to camera. */
export function inferStanceFromShoulderZ(dzSamples) {
  if (!Array.isArray(dzSamples) || dzSamples.length < STANCE_HINT_MIN_SAMPLES) return "unknown";
  const sorted = [...dzSamples].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  if (median < -STANCE_HINT_DZ) return "orthodox";  // left shoulder forward
  if (median > STANCE_HINT_DZ) return "southpaw";   // right shoulder forward
  return "unknown";
}

class _StanceCalibrator {
  constructor() { this._stance = "orthodox"; this._dz = []; }

  setStance(stance) { this._stance = stance === "southpaw" ? "southpaw" : "orthodox"; }

  get stance() { return this._stance; }

  /** Sample shoulder depth each frame (only when both shoulders are clearly visible). */
  observe(landmarks) {
    const l = landmarks?.[11], r = landmarks?.[12];
    if (!l || !r || (l.visibility ?? 0) < 0.6 || (r.visibility ?? 0) < 0.6) return;
    if (!Number.isFinite(l.z) || !Number.isFinite(r.z)) return;
    this._dz.push(l.z - r.z);
    if (this._dz.length > 300) this._dz.shift();
  }

  // New session: forget the samples, keep the user's stance setting.
  reset() { this._dz = []; }

  isOrthodox() { return this._stance === "orthodox"; }

  get hint() { return inferStanceFromShoulderZ(this._dz); }
}

// ── Public API ────────────────────────────────────────────────────────────────

export class PunchPhaseDetector {
  constructor() {
    this._left         = new _HandTracker("left",  11, 13, 15, 12);
    this._right        = new _HandTracker("right", 12, 14, 16, 11);
    this._left._other  = this._right;
    this._right._other = this._left;
    this._bodyApproach = false;
    this._phoneJerk    = false;
    this._stance       = new _StanceCalibrator();
  }

  reset() {
    this._left.resetSession();
    this._right.resetSession();
    this._bodyApproach = false;
    this._phoneJerk    = false;
    this._stance.reset();
  }

  /** `world` (optional): MediaPipe world landmarks for the same frame — enables 3D punch typing. */
  update(landmarks, world = null) {
    // Update stance on both trackers before processing this frame
    const isOrthodox = this._stance.isOrthodox();
    this._left.setLeadHand(isOrthodox);         // left = lead in orthodox
    this._right.setLeadHand(!isOrthodox);       // right = lead in southpaw

    const L = this._left.update(landmarks, this._bodyApproach, this._phoneJerk, world);
    const R = this._right.update(landmarks, this._bodyApproach, this._phoneJerk, world);

    // Recompute bilateral flags for next frame
    const lz = this._left._live.smoothZRel;
    const rz = this._right._live.smoothZRel;
    const zDiff = Math.abs(lz - rz);
    this._bodyApproach = lz < BILATERAL_Z_THRESH
      && rz < BILATERAL_Z_THRESH
      && zDiff < BILATERAL_Z_DIFF_MAX;

    const lv = this._left._live.normVel;
    const rv = this._right._live.normVel;
    const maxV = Math.max(lv, rv);
    const minV = Math.min(lv, rv);
    const velRatio = minV > 0.005 ? maxV / minV : maxV / 0.005;
    this._phoneJerk = lv > BILATERAL_VEL_THRESH
      && rv > BILATERAL_VEL_THRESH
      && velRatio < BILATERAL_VEL_RATIO;

    // Geometric stance hint (never changes the jab/cross mapping by itself)
    this._stance.observe(landmarks);

    if (!L && !R) return null;

    return {
      leftPhase:  L?.phase      || "guard",
      rightPhase: R?.phase      || "guard",
      leftElbow:  L?.elbowAngle ?? null,
      rightElbow: R?.elbowAngle ?? null,
      velocity:   Math.max(L?.velocity || 0, R?.velocity || 0),
    };
  }

  /** "orthodox" (left hand = jab) or "southpaw" (right hand = jab). */
  setStance(stance) { this._stance.setStance(stance); }

  getStance() { return this._stance.stance; }

  getPunchEvents() {
    return [...this._left.getEvents(), ...this._right.getEvents()]
      .sort((a, b) => a.ts - b.ts);
  }

  getHandLiveData() {
    return { left: this._left.getLiveData(), right: this._right.getLiveData() };
  }

  getSessionStats() {
    const l = this._left._rejectCounts;
    const r = this._right._rejectCounts;
    const la = this._left._acceptCounts;
    const ra = this._right._acceptCounts;
    return {
      rejects: {
        calib:    (l.calib    || 0) + (r.calib    || 0),
        cooldown: (l.cooldown || 0) + (r.cooldown || 0),
        unstable: (l.unstable || 0) + (r.unstable || 0),
        rate:     (l.rate     || 0) + (r.rate     || 0),
        noExt:    (l.noExt    || 0) + (r.noExt    || 0),
        jerk:     (l.jerk     || 0) + (r.jerk     || 0),
        lowVel:   (l.lowVel   || 0) + (r.lowVel   || 0),
        brief:    (l.brief    || 0) + (r.brief    || 0),
        body:     (l.body     || 0) + (r.body     || 0),
        noTravel: (l.noTravel || 0) + (r.noTravel || 0),
      },
      accepts: {
        full:        (la.full        || 0) + (ra.full        || 0),
        snap_bypass: (la.snap_bypass || 0) + (ra.snap_bypass || 0),
        upper_body:  (la.upper_body  || 0) + (ra.upper_body  || 0),
      },
      stanceHint: this._stance.hint,
    };
  }

  getTrackingQuality() {
    const lv   = this._left._live.rollingVis  ?? 100;
    const rv   = this._right._live.rollingVis ?? 100;
    const minV = Math.min(lv, rv);
    return minV >= 65 ? "good" : minV >= 45 ? "degraded" : "poor";
  }

  getStanceHint() { return this._stance.hint; }

  get punchCount() {
    return this._left.getEvents().length + this._right.getEvents().length;
  }

  get phase() {
    const L = this._left.phase, R = this._right.phase;
    if (L === "extending" || R === "extending") return "extending";
    if (L === "recoiling" || R === "recoiling") return "recoiling";
    return "guard";
  }
}
