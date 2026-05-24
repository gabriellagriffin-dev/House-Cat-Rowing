import { useLocation } from "wouter";
import {
  Activity, Gauge, Scale, Anchor, Waves, Sparkles, Clock,
  TrendingDown, Repeat, ArrowRight, Sigma,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";

type Metric = {
  name: string;
  units?: string;
  what: string;
  inputs: string;
  formula: React.ReactNode;
  notes?: React.ReactNode;
};

type Section = {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  blurb: string;
  metrics: Metric[];
};

const Code = ({ children }: { children: React.ReactNode }) => (
  <code className="px-1.5 py-0.5 rounded bg-muted text-foreground text-[0.85em] font-mono">{children}</code>
);
const Block = ({ children }: { children: React.ReactNode }) => (
  <pre className="mt-2 mb-1 p-3 rounded-md bg-muted text-foreground text-xs leading-relaxed font-mono overflow-x-auto whitespace-pre-wrap">{children}</pre>
);

export const METHODOLOGY_SECTIONS: Section[] = [
  {
    icon: Activity,
    title: "Stroke detection & timing",
    blurb:
      "Every metric below is computed per stroke. Strokes are detected as peaks in the boat sensor magnitude (s1mag) above an adaptive threshold, with a minimum gap to avoid double-counting.",
    metrics: [
      {
        name: "Sensor magnitude",
        units: "m/s²",
        what: "Per-sample scalar magnitude of each 3-axis accelerometer reading. The boat sensor is referred to as s1, the oar sensor as s2.",
        inputs: "Raw x, y, z from each device, sampled at the file's native rate.",
        formula: <Block>{`s1mag = √(x₁² + y₁² + z₁²)
s2mag = √(x₂² + y₂² + z₂²)`}</Block>,
        notes: <>The instantaneous sample rate is recovered as <Code>samples / duration</Code> and used to size every windowed calculation below.</>,
      },
      {
        name: "Stroke detection",
        what: "A stroke is registered at each local maximum of the smoothed boat magnitude that exceeds a mean+stdev threshold, is at least 1.5 s after the previous detected stroke, and is NOT inside a rest segment.",
        inputs: "Smoothed s1mag (s1magAvg, rolling-mean filtered), session mean & standard deviation, 1.5 s minimum gap, rest segment list.",
        formula: <Block>{`mean       = avg(s1magAvg)
stdev      = sqrt( Σ (s1magAvg - mean)² / n )
strokeThr  = mean + 1.2 × stdev
stroke     ⇔ s1magAvg[i] > strokeThr
             AND s1magAvg[i] > s1magAvg[i-1]
             AND s1magAvg[i] > s1magAvg[i+1]
             AND time[i] - lastStrokeTime > 1.5 s
             AND NOT inRest(time[i])`}</Block>,
        notes: (
          <>
            The mean+stdev threshold adapts to the session's overall intensity — a hard piece and a steady-state row each set their own bar.
            When a Garmin <Code>.fit</Code> file is attached, the accelerometer SPM and the watch-reported SPM are averaged for the final headline rate.
          </>
        ),
      },
      {
        name: "Instant SPM (per stroke)",
        units: "strokes / minute",
        what: "How fast the rower would be going if they held the cadence between this stroke and the previous one for a full minute.",
        inputs: "Time of this stroke, time of the previous stroke.",
        formula: <Block>instantSpm = 60 / (time[i] - time[i-1])</Block>,
      },
      {
        name: "Drive / recovery times",
        units: "seconds",
        what: "Drive = catch → finish. Recovery = finish → next catch. Catch and finish indices are derived from the oar-angle zero-crossings inside each stroke.",
        inputs: "Stroke catch index, finish index, next stroke's catch index, sample times.",
        formula: <Block>{`driveSec     = time[finishIdx] - time[catchIdx]
recoverySec  = time[nextCatchIdx] - time[finishIdx]
ratio (R:D)  = recoverySec / driveSec`}</Block>,
        notes: <>The target is roughly 2:1 (recovery twice as long as drive). Below 1.5 = rushing the slide, above 2.8 = drifting through the recovery.</>,
      },
    ],
  },
  {
    icon: Anchor,
    title: "Oar angle, arc & stroke length",
    blurb:
      "Catch and finish angles come from integrating the oar sensor's lateral acceleration through the drive. Stroke length is then a pure geometry conversion from arc to handle travel.",
    metrics: [
      {
        name: "Catch & finish angles",
        units: "degrees",
        what: "Catch = oar angle at the start of the drive (blade entry, oar furthest toward the bow). Finish = oar angle at the end of the drive (blade exit, oar furthest toward the stern). Derived from the rotation of gravity in the oar sensor's horizontal plane as the oar swings (no gyro needed). For bow-rigger boats the signs are flipped.",
        inputs: "Two horizontal axes of the oar accelerometer (the two non-vertical ones — vertical is PINNED to the sensor Y channel per the documented mounting convention; auto-detection still runs but only as a console warning when the data disagrees). Each horizontal is low-pass filtered with a ~1.5 s rolling mean (long window: the swing-angle signal lives on the seconds timescale).",
        formula: <Block>{`# 1. Vertical axis is pinned to sensor Y (s2y) per the
#    documented mounting convention. The other two channels
#    (X and Z) are the horizontals A and B used here. An
#    auto-detect heuristic (mean closest to ±g) runs in
#    parallel and emits a console warning if it disagrees —
#    typically meaning the sensor was rotated on the oar —
#    but does NOT override the pinned axis.
# 2. Low-pass each horizontal over ~1.5 s.
swing[i]    = atan2( lpA[i], lpB[i] ) × 180/π   # centred & unwrapped

# 3. Walk-OUTWARD reversal detector (replaces global min/max).
#    Start at the boat-sensor catch-peak sample inside the
#    stroke and walk OUTWARD along swing[] in both directions,
#    tracking the running extremum as we go:
#
#      catch  ← walk LEFT,  keep updating catchIdx whenever
#               swing[i] < swing[catchIdx] − 0.5°
#               (new lower minimum); STOP as soon as
#               swing[i] > swing[catchIdx] + 0.5°
#               (signal turned back upward beyond the noise
#               band — we've passed the catch reversal).
#
#      finish → walk RIGHT, keep updating finishIdx whenever
#               swing[i] > swing[finishIdx] + 0.5°
#               (new higher maximum); STOP as soon as
#               swing[i] < swing[finishIdx] − 0.5°.
#
#    REVERSAL_EPS_DEG = 0.5° is a noise gate: real handle
#    reversals swing tens of degrees, but the lp'd trace has
#    sub-degree wobble that would otherwise trigger a false
#    stop on the first sample. Each walk is hard-capped at
#    mid-recovery on its side (leftLimit = halfway back into
#    the previous recovery, rightLimit = halfway into the
#    next) so a flat or noisy trace can never leak into the
#    neighbouring stroke.
#
# 4. Bounded ±0.7 s fallback. If a walk never moved off the
#    boat peak (the peak sat exactly on the reversal, common
#    with front- or back-loaded power profiles), we widen to
#    a ±0.7 s window around the boat peak and take the local
#    swing min (for catch) or max (for finish) inside that
#    window. Strokes where even the fallback can't separate
#    catch from finish are dropped.
rawCatch    = swing[catchIdx]    # end of the backward walk
rawFinish   = swing[finishIdx]   # end of the forward  walk
catchAngle  = isBowRigger ? -rawFinish : rawCatch
finishAngle = isBowRigger ? -rawCatch  : rawFinish`}</Block>,
        notes: (
          <>
            The walk-outward detector replaces the older "global swing-angle min &amp; max inside the stroke window" approach, which was prone to two failure modes: (a) on a flat or noisy stroke, the global min could land in the previous stroke's recovery (giving a phantom 100°+ arc); and (b) on a stroke where the swing curve barely turns over near the catch, the global min could fire mid-drive (collapsing the arc). Walking outward from the boat-sensor catch peak anchors the search to the moment the boat actually got hit, so the catch/finish samples are always on the correct side of the drive. When a NK oarlock CSV is attached, the device-reported catch angle overrides the accelerometer-derived value (NK measures it directly).
          </>
        ),
      },
      {
        name: "Arc",
        units: "degrees",
        what: "Total angular sweep of the oar between catch and finish.",
        inputs: "Catch angle, finish angle.",
        formula: <Block>arcDeg = |finishAngle − catchAngle|</Block>,
      },
      {
        name: "Stroke length (handle travel)",
        units: "metres",
        what: "Linear distance the rower's hands travel during the drive — what an on-board stroke coach displays. This is NOT the same as the propulsive distance through the water (see 'Blade arc' below).",
        inputs: "Arc (radians), inboard length (m) from boat config — defaults: 0.88 m sculling, 1.14 m sweep.",
        formula: <Block>{`strokeLength_m = arcRadians × inboard_m
              = (arcDeg × π / 180) × inboard_m`}</Block>,
        notes: (
          <>
            Pulman (Oxford, "The Physics of Rowing", eq. 4) frames the oar as a <strong>class-1 lever</strong> in the boat frame: effort at the handle, fulcrum at the pin, load at the blade. Handle travel is the input distance; the blade travels further by the gearing ratio <Code>outboard / inboard</Code>.
          </>
        ),
      },
      {
        name: "Blade arc (propulsive distance)",
        units: "metres",
        what: "Arc length the blade tip sweeps through the water during the drive. This is the physically work-doing distance — momentum is transferred to the water along this path, not along the handle path.",
        inputs: "Arc (radians), outboard length = oarLength − inboard (m) from boat config — defaults: 2.00 m sculling, 2.60 m sweep when oar length is unset.",
        formula: <Block>{`outboard_m  = oarLength_m − inboard_m
bladeArc_m  = arcRadians × outboard_m
gearing     = outboard_m / inboard_m`}</Block>,
        notes: (
          <>
            From the bank, the same oar is observed as a <strong>class-2 lever</strong> (Pulman, fig. 4): the blade is the fulcrum and the boat is levered past the (nearly) stationary blade. Heavier gearing (longer outboard, shorter inboard) increases blade arc per degree of handle sweep but raises the load on the rower in proportion — the trade-off coaches tune with span and inboard.
          </>
        ),
      },
      {
        name: "Arc consistency (rate-normalised CV)",
        units: "% (coefficient of variation of residuals)",
        what: "How stable the arc is stroke-to-stroke AT THE RATE IT'S BEING ROWED. Raw arc CV punishes rowers for legitimately shortening at higher rates (an 80° arc is normal at 32 spm but a horrendously short stroke at 18 spm), so we fit a linear model arc = a + b·spm across the steady strokes and report the CV of the RESIDUALS — the leftover stroke-to-stroke variability after removing the rate-dependent trend. NOTE: arc also legitimately changes with SLIDE LENGTH (arms-only → arms-and-body → ¼ → ½ → ¾ → full slide), and slide length is not measurable from the oar sensor. Drill segments tagged as drills are excluded from the steady set; slide-length progressions inside an otherwise 'rowing' piece are NOT, and will inflate the session-level number — read this metric per-piece when the session mixed slide lengths.",
        inputs: "Steady-state strokes only, paired (arcDeg, instantSpm). Falls back to plain CV when fewer than 5 strokes or the SPM standard deviation is < 0.5 (no rate spread to estimate a slope from).",
        formula: <Block>{`# 1. Fit linear trend across steady strokes.
slope, intercept = linearRegression( spmᵢ → arcᵢ )

# 2. Per-stroke residual: how much shorter/longer than expected at this rate.
predictedᵢ = intercept + slope × spmᵢ
residualᵢ  = arcᵢ − predictedᵢ

# 3. CV of residuals, scaled by mean arc.
residSD = √( Σ residualᵢ² / n )
CV%     = residSD / mean(arc) × 100`}</Block>,
        notes: <>&lt; 8% very consistent · 8 – 15% moderate · &gt; 15% variable. Per-piece arc CV uses the same rate-normalised formula but fits its own slope inside each piece, so a rate-step piece is judged on its arc discipline at each rate it actually rowed. The rate-trend correction does NOT undo slide-length changes, weather effects (rough water shortens the catch), or fatigue-driven shortening — interpret a high CV in context.</>,
      },
    ],
  },
  {
    icon: Waves,
    title: "Oar handle pitch & feather",
    blurb:
      "There is no gyro on the oar — these are accelerometer-derived proxies for handle tilt, not absolute heights. The whole section is gated on the oar sensor actually being live; when it isn't, every card shows '—' instead of fabricated readings. Per the documented mounting convention, the oar's vertical (tap-down) axis is pinned to the sensor's Y channel — handle pitch and feather both read from s2y. A console warning surfaces when auto-detection would have picked a different axis (rotated mounting).",
    metrics: [
      {
        name: "Catch / finish pitch",
        units: "degrees",
        what: "Handle tilt away from level at blade entry / exit. When the handle tips, the gravity projection on the oar's vertical axis shrinks — we invert that ratio to recover the pitch angle.",
        inputs: "Short-window low-passed absolute value of the oar's vertical (gravity-aligned, sensor Y) axis, sampled at the catch and finish indices, plus a per-session baseline.",
        formula: <Block>{`# Baseline: 90th percentile of |vertical| over the session
# (the value the sensor reports when the oar is level).
# Fallback to g when the 90th pct is degenerately small.
baselineV   = max( percentile(|vertical|, 90), g )

# Vertical-axis low-pass: short window ≈ 0.12 s
# (lpFast = max(3, round(sampleRate × 0.12))).
# This is DELIBERATELY shorter than the 1.5 s rolling mean
# used for the horizontal swing-angle channels — see notes.
vFast[i]    = movingAverage( |verticalY|, lpFast )
pitch(idx)  = acos( clamp(vFast[idx] / baselineV, 0, 1) ) × 180/π
catchPitch  = pitch(catchIdx)
finishPitch = pitch(finishIdx)`}</Block>,
        notes: (
          <>
            <strong>Why a separate ~0.12 s low-pass?</strong> A stroke cycle is only 2 – 3 s, and the squared-drive / feathered-recovery transition happens in well under a second. The 1.5 s <Code>lp</Code> used for the swing-angle horizontals smears the squared-drive samples together with the feathered-recovery samples, collapsing what is physically a ~90° rotation down to ~15 – 20° on the dashboard. A short ~0.12 s window <Code>lpFast</Code> on the vertical axis preserves the real per-stroke pitch swing while still rejecting accelerometer noise.
          </>
        ),
      },
      {
        name: "Tap-down (height change)",
        units: "degrees",
        what: "How much additional downward pitch the handle takes in the 0.35 s right after the finish — the wrist 'tap' that extracts the blade cleanly.",
        inputs: "Pitch trace from finishIdx to finishIdx + 0.35 s.",
        formula: <Block>tapDownDeg = max(0, maxPitchInWindow − finishPitch)</Block>,
        notes: <>&gt; 4° crisp extraction · 1.5 – 4° moderate · &lt; 1.5° soft / no tap.</>,
      },
      {
        name: "Tap-down time",
        units: "milliseconds",
        what: "How long the extract-and-rotate motion actually takes: from the finish until the blade is both out of the water and rotated to a feathered state (pitch crossing 45° upward). Complements the tap-down height-change metric — a crisp tap with a quick rotation is the ideal release.",
        inputs: "The same recovery pitch trace used by feather lag, with linear interpolation between samples for sub-sample timing. Only counted when the crossing falls AT or AFTER the finish — earlier crossings are washing-out and are reported on featherLagS instead.",
        formula: <Block>{`featherUpT     = first sample in window where pitch(i−1) < 45° ≤ pitch(i)
                 (linearly interpolated between i−1 and i)
tapDownTimeS   = featherUpT − t(finishIdx)            (only when ≥ 0)
avgTapDownTimeS = mean(tapDownTimeS) over ≥ 3 measurable strokes`}</Block>,
        notes: <>≤ 250 ms green (quick) · 250 – 400 ms amber · &gt; 400 ms slow. Sentinel <Code>-1</Code> per stroke when the rower wasn't feathering or the crossing fell before the finish; session average suppressed until at least 3 strokes contribute.</>,
      },
      {
        name: "Feather angle",
        units: "degrees (0 = square, 90 = full feather)",
        what: "Rotation of the blade about the handle axis during the recovery. The squared blade points its vertical axis straight up against gravity; once feathered, that axis tips ~90° and its projection on the gravity direction collapses. The ratio of the recovery-phase vertical magnitude to the drive-phase vertical magnitude is therefore a direct trig measure of the feather angle.",
        inputs: "Short-window low-passed (lpFast ≈ 0.12 s) oar-sensor vertical-axis magnitude during the drive (|v|drive) and the recovery (|v|recovery), per stroke.",
        formula: <Block>{`# Same lpFast trace as Catch / finish pitch.
# Sample at the MIDPOINT of each phase — the moment the
# blade is most reliably squared (mid-drive) and most
# reliably feathered (mid-recovery). Edge samples near
# catch/finish are contaminated by the rotation itself.
driveMidIdx  = floor( (catchIdx  + finishIdx)    / 2 )
recMidIdx    = floor( (finishIdx + nextCatchIdx) / 2 )
|v|_drive    = | vFast[driveMidIdx] |     # squared
|v|_recovery = | vFast[recMidIdx]   |     # feathered
ratio        = clamp( |v|_recovery / |v|_drive, 0, 1 )
feather      = acos(ratio) × 180/π
# Skipped (sentinel -1) when |v|_drive ≤ 1.0 — the
# sensor wasn't broadcasting a real squared signal.`}</Block>,
        notes: (
          <>
            Strokes where the oar wasn't measured get a <Code>-1</Code> sentinel so they're filtered out of the session average instead of being treated as a real 0° reading.
            The whole section is suppressed when <Code>std(s2mag) ≤ 0.5</Code> — that means the oar sensor wasn't broadcasting motion.
          </>
        ),
      },
      {
        name: "Pitch consistency",
        units: "% CV",
        what: "Same coefficient-of-variation formula as arc consistency, applied to per-stroke handle pitch.",
        inputs: "All strokes with a valid (non-sentinel) pitch reading.",
        formula: <Block>{`CV% = (sd / mean) × 100`}</Block>,
      },
      {
        name: "Feather (timing) consistency",
        units: "% CV",
        what: "How consistent the rower is at starting the feather once the blade is out of the water — normalised to the stroke period. Reported as the coefficient of variation of (tap-down time / stroke cycle length), so a 250 ms feather is judged differently at 32 spm than at 18 spm. Only steady-state strokes contribute (drills and rate ramps are excluded).",
        inputs: "Per-stroke tapDownTimeS (must be > 0) and cycleSec = driveSec + recoverySec (must be > 0). Need at least 3 steady-state strokes that satisfy both.",
        formula: <Block>{`ratioᵢ   = tapDownTimeSᵢ / cycleSecᵢ          (steady, feathered strokes only)
meanR    = (Σ ratioᵢ) / n
sdR      = √(Σ (ratioᵢ − meanR)² / n)
featherCV% = sdR / meanR × 100`}</Block>,
        notes: <>&lt; 12% very consistent · 12 – 25% moderate · &gt; 25% erratic. Suppressed (— in the tile) when fewer than 3 steady feathered strokes have a measurable tap-down time.</>,
      },
      {
        name: "Drive % (duty cycle)",
        units: "% of full stroke cycle",
        what: "Fraction of each stroke cycle spent in the drive (catch → finish). Labbé et al. 2019 (Physics of rowing oars) cite a ~40 % drive / 60 % recovery split as the canonical elite-rowing target.",
        inputs: "Per-stroke catch index, finish index, and next-catch index from boat-sensor stroke detection.",
        formula: <Block>{`driveSec   = t(finishIdx)    − t(catchIdx)
cycleSec   = t(nextCatchIdx) − t(catchIdx)
drivePct   = driveSec / cycleSec × 100   (only when cycleSec > 0)
avgDrivePct = mean(drivePct) over strokes with valid cycle`}</Block>,
        notes: <>35 – 45 % green (on target) · 30 – 35 % or 45 – 55 % amber · &lt; 30 % or &gt; 55 % red. Reference: Labbé R., Boucher J.-P., Clanet C., Benzaquen M. (2019).</>,
      },
      {
        name: "Force flatness (mean / peak)",
        units: "ratio 0 – 1 (displayed × 100)",
        what: "How rectangular the drive-phase force profile is. Labbé et al. 2019 show that, for a given average force, the most efficient stroke is the one with the flattest force profile — i.e. mean force / peak force as close to 1 as physically possible. A peaky / triangular profile wastes effort.",
        inputs: "Smoothed boat-sensor magnitude (s1magAvg) sampled between catchIdx and finishIdx, per stroke (requires ≥ 3 samples).",
        formula: <Block>{`window      = smoothed[catchIdx .. finishIdx].s1magAvg
flatness    = mean(window) / max(window)   (per stroke)
avgFlatness = mean(flatness) over strokes with valid window`}</Block>,
        notes: <>≥ 0.70 green (well-distributed) · 0.55 – 0.70 amber (moderately peaky) · &lt; 0.55 red (very spiked). Sentinel <Code>-1</Code> when the drive window had &lt; 3 samples.</>,
      },
      {
        name: "Feather lag · square lead",
        units: "milliseconds",
        what: "Where the blade rotation actually happens relative to the catch and finish. Feather lag = how long after the finish the blade reaches a feathered state. Square lead = how long before the next catch the blade is fully squared again. Negative values mean the rower is feathering early (washing out) or squaring late (washing in).",
        inputs: "Same accelerometer-derived pitch trace as the catch/finish pitch metric, walked sample-by-sample over a window that extends ~0.3 s before the finish and ~0.3 s past the next catch (clamped to mid-drive / data bounds). A 45° threshold separates squared (&lt; 45°) from feathered (≥ 45°) states; true threshold crossings are detected with linear interpolation between samples for sub-sample timing — and because the window extends past finish/catch, lag and lead carry a real sign.",
        formula: <Block>{`pitch(i)    = acos(|vertical[i]| / |v|_drive) × 180/π
window      = [max(driveMid, finishIdx − 0.3 s),  min(end, nextCatchIdx + 0.3 s)]
# True crossings with sub-sample interpolation:
featherUpT  = first i in window where pitch(i−1) < 45° ≤ pitch(i),
              interpolated:  t(i−1) + (45 − p(i−1))/(p(i) − p(i−1)) · (t(i) − t(i−1))
squareDnT   = last  i in window where pitch(i−1) ≥ 45° > pitch(i),
              interpolated the same way
featherLagS = featherUpT  − t(finishIdx)
squareLeadS = t(nextCatchIdx) − squareDnT`}</Block>,
        notes: (
          <>
            Only computed for strokes whose featherDeg ≥ 30° (the rower is actually feathering). Sentinel <Code>-999</Code> otherwise.
            Targets: feather lag 50 – 250 ms green · square lead ≥ 100 ms green. Any negative value flips the tile to red and triggers a "washing out / washing in" insight.
            Session averages are suppressed unless at least 3 strokes had measurable crossings on each side.
          </>
        ),
      },
    ],
  },
  {
    icon: Scale,
    title: "Symmetry (port / starboard)",
    blurb:
      "Symmetry compares the rower's two halves of the boat — for sculling it's the two hands, for sweep it's the in-boat balance. 100% = perfect balance, lower = one side is doing more work or is out of phase. Only computed when the boat config has the oar sensor mode set to \"multiple\" AND at least one sensor is mounted on a port oar AND at least one on a starboard oar. Without contralateral data the number would just be boat-vs-oar magnitude similarity, so every symmetry card (KPI tile, per-stroke chart, Symmetry Over Time, Symmetry by Stroke Rate, per-piece column, strokes-table column) is hidden in single-oar / sweep setups.",
    metrics: [
      {
        name: "Per-stroke symmetry",
        units: "ratio 0 – 1 (displayed × 100)",
        what: "Ratio of the smaller channel magnitude to the larger channel magnitude at the detected stroke peak sample. 1.0 = perfectly balanced reading on that sample; lower = one channel dominates.",
        inputs: "s1mag (boat / one side) and s2mag (oar / other side) sampled at the stroke peak index.",
        formula: <Block>{`s1p = s1mag[strokePeakIdx]
s2p = s2mag[strokePeakIdx]
symmetry = max(s1p, s2p) === 0
           ? 1
           : min(s1p, s2p) / max(s1p, s2p)`}</Block>,
        notes: <>Sampled at the peak sample (not integrated across the drive) so a single fat spike on one channel pulls the ratio down sharply.</>,
      },
      {
        name: "Session symmetry score",
        units: "%",
        what: "Headline number — the simple mean of per-stroke symmetry across the full active set (drills included, because the rower wants the honest session average).",
        inputs: "All strokes' symmetry values.",
        formula: <Block>symmetryScore = (Σ symmetryᵢ) / n × 100</Block>,
        notes: <>≥ 90% green · 70 – 90% amber · &lt; 70% red.</>,
      },
      {
        name: "Symmetry trend",
        units: "percentage points",
        what: "Linear regression of symmetry over time, reported as the change from start to end.",
        inputs: "Time vs symmetry, all strokes.",
        formula: <Block>{`(slope, intercept) = linReg(time, symmetry × 100)
trend = (intercept + slope × tEnd) − (intercept + slope × tStart)`}</Block>,
      },
    ],
  },
  {
    icon: Gauge,
    title: "Rate & force consistency (CV)",
    blurb:
      "Consistency metrics are computed over the STEADY-STATE subset only — strokes outside rest/drill windows whose SPM is within ±2.5 spm of the local rolling median. This isolates 'is the rower holding a steady stroke?' from 'is the rower deliberately changing what they're doing?'.",
    metrics: [
      {
        name: "SPM CV (rate consistency)",
        units: "% CV",
        what: "Stroke-rate variability across the steady set — answers \"was my rhythm steady?\" without needing to know what rate I was trying to hold.",
        inputs: "instantSpm of every steady-state stroke (filtered to 0 &lt; SPM &lt; 60 to drop edge artifacts).",
        formula: <Block>{`mean = (Σ spmᵢ) / n
sd   = √(Σ (spmᵢ - mean)² / n)
spmCV = (sd / mean) × 100`}</Block>,
        notes: <>&lt; 8% excellent · 8 – 15% moderate · &gt; 15% high variability.</>,
      },
      {
        name: "Per-piece rate vs target",
        units: "± spm (% of strokes within ±1 spm of target)",
        what: "Per-piece rate consistency is ONLY rendered when you tell the table what rate you were trying to hold (Target spm column). The reason: 'consistency around the piece mean' is a misleading number on its own — a rower who held a perfect 22 spm when the call was 20 looks great, and a rower doing a clean 18 → 24 rate ramp looks terrible. The honest question is always \"how often were you ON the rate I called?\". The cell shows RMS deviation from your target plus the share of strokes that landed inside ±1 spm of it.",
        inputs: "instantSpm of every stroke inside the piece window. Per-piece target spm entered in the Target column.",
        formula: <Block>{`# Per-piece target required (cell shows "Set target" otherwise)
rmse     = √( Σ (spmᵢ - target)² / n )
onCount  = #{ i : |spmᵢ - target| ≤ 1 }
onRate%  = (onCount / n) × 100
pctOff   = (rmse / target) × 100

# Displayed as "±rmse (onRate% on)" — colour by pctOff`}</Block>,
        notes: (
          <>
            Colour thresholds (pctOff): <Code>&lt; 4%</Code> on plan · <Code>4 – 10%</Code> drifting · <Code>&gt; 10%</Code> off the plan. Targets are stored per-workout in the browser; they do not currently persist with the saved session.
          </>
        ),
      },
      {
        name: "Per-piece arc consistency (rate-normalised)",
        units: "% residual CV (or ±° vs target arc if set)",
        what: "Restricted to strokes inside the piece. Because blade arc legitimately shrinks as stroke rate climbs, we first fit a per-piece line arc ≈ a + b·spm and report the CV of the residuals instead of raw arc CV — so a rate ramp inside the piece doesn't inflate the score. With a Target arc set, the cell switches to RMS-vs-plan in degrees. Best read piece-by-piece: a single piece is the largest window where slide length, drill style, and water conditions are usually constant, so the residual CV is genuinely measuring technical scatter rather than session-wide programme changes.",
        inputs: "arcDeg and instantSpm arrays restricted to the piece window. Optional per-piece target arc.",
        formula: <Block>{`# No target → rate-normalised residual CV
slope, intercept = linReg(spm, arc)
residᵢ            = arcᵢ - (intercept + slope · spmᵢ)
residCV%          = sd(resid) / mean(arc) × 100
# (Falls back to plain CV when n < 5 or sd(spm) < 0.5.)

# Target set → RMS deviation from plan
rmse    = √( Σ (arcᵢ - target)² / n )
pctOff  = (rmse / target) × 100`}</Block>,
        notes: <>&lt; 8% excellent · 8 – 15% moderate · &gt; 15% high variability.</>,
      },
      {
        name: "Force CV (power consistency)",
        units: "% CV",
        what: "Drive-strength variability stroke-to-stroke across the steady set.",
        inputs: "peakForce of every steady-state stroke.",
        formula: <Block>{`forceCV = (sd_force / mean_force) × 100`}</Block>,
        notes: <>&lt; 15% consistent · 15 – 28% moderate · &gt; 28% high variability.</>,
      },
      {
        name: "Steady %",
        units: "%",
        what: "Share of active strokes that qualified as steady.",
        inputs: "Steady stroke count, total active stroke count.",
        formula: <Block>steadyPct = steadyStrokeCount / activeStrokeCount × 100</Block>,
      },
    ],
  },
  {
    icon: TrendingDown,
    title: "Fatigue & force trend",
    blurb:
      "A linear regression of peak force over the whole session tells us whether the rower is fading, holding, or building.",
    metrics: [
      {
        name: "Force trend",
        units: "% change start → end",
        what: "Percentage change in modelled peak force from the first stroke's time to the last stroke's time.",
        inputs: "Time vs peakForce for every detected stroke.",
        formula: <Block>{`(slope, intercept) = linReg(time, peakForce)
forceAtStart = intercept + slope × tFirst
forceAtEnd   = intercept + slope × tLast
forceTrendPct = (forceAtEnd − forceAtStart) / forceAtStart × 100`}</Block>,
        notes: <>≤ −15% clear fatigue · &lt; 0% mild · |trend| &lt; 5% stable · &gt; 5% building / warm-up progression.</>,
      },
      {
        name: "Peak force (per stroke)",
        units: "normalised units (smoothed boat magnitude)",
        what: "Smoothed boat-sensor magnitude at the stroke peak. The boat sensor's surge at the catch is a direct relative proxy for how hard the rower drove the boat that stroke.",
        inputs: "s1magAvg (boat magnitude after the rolling-mean smoothing) at the detected stroke peak.",
        formula: <Block>peakForce = s1magAvg[strokePeakIdx]</Block>,
        notes: <>Using s1magAvg (boat surge) rather than s2mag (oar handle) means peakForce is available even when the oar sensor wasn't connected.</>,
      },
    ],
  },
  {
    icon: Sigma,
    title: "Rower-boat sync, catch impact & recovery smoothness",
    blurb:
      "These three numbers treat the boat sensor as our inertial reference (the 'ground') and describe how well the rower moves WITH the boat instead of disturbing its motion.",
    metrics: [
      {
        name: "Rower-boat sync",
        units: "Pearson r (−1 … 1)",
        what: "Correlation between handle force (s2mag) and boat surge (s1mag) over each stroke cycle. High = the boat and the rower rise and fall together; low = they're out of phase.",
        inputs: "s1mag and s2mag samples from catchIdx → next catchIdx.",
        formula: <Block>{`mean1 = avg(s1mag), mean2 = avg(s2mag)
num   = Σ (s1mag - mean1)(s2mag - mean2)
den   = √( Σ(s1mag - mean1)² × Σ(s2mag - mean2)² )
r     = num / den          (clamped to [-1, 1])
avgBoatSyncR = mean of per-stroke r (NaN strokes excluded)`}</Block>,
        notes: <>≥ 0.7 in sync · 0.4 – 0.7 partial · &lt; 0.4 out of sync. Only valid when the oar sensor was live AND at least 3 strokes have a finite r.</>,
      },
      {
        name: "Catch impact",
        units: "m/s² above baseline",
        what: "How hard the boat is 'checked' at the catch — the peak boat-sensor magnitude around the catch minus a stable recovery-glide baseline. Lower = the rower placed the catch cleanly.",
        inputs: "s1mag in ±0.2 s around the catch, and the median s1mag over the previous recovery (with 2 samples trimmed at each end).",
        formula: <Block>{`catchPeak = max( s1mag[k] )  for catchIdx ± 0.2 s
baseline  = median( s1mag during previous recovery, trimmed )
catchImpact = max(0, catchPeak - baseline)`}</Block>,
        notes: (
          <>
            Physically the spike is <strong>inertial drag</strong> (Pulman, "The Physics of Rowing", §III: the dominant drag on a moving shell is the <Code>½ρv²A</Code> momentum exchange with water displaced ahead of the bows). A slow catch leaves the blade in the water before its lift-generating leading-edge vortex sheds (Young 1997; Pulman §V) — the boat decelerates instead of being pulled past the blade. Using the median (not a single midpoint sample) for the baseline keeps a stray spike from biasing it.
          </>
        ),
      },
      {
        name: "Recovery smoothness",
        units: "% CV of boat magnitude",
        what: "Coefficient of variation of s1mag during the recovery — lower = the boat glides smoothly, higher = the rower is bouncing or rushing.",
        inputs: "s1mag from finishIdx → next catchIdx.",
        formula: <Block>{`mean = avg(s1mag)
sd   = √( Σ (s1mag - mean)² / n )
recoveryCV = (sd / mean) × 100`}</Block>,
        notes: (
          <>
            During the recovery the crew slides toward the stern at velocity <Code>v_c</Code>, so by momentum conservation the boat surges forward by <Code>v_b = (m_c / m_b) · v_c</Code> (Pulman eq. 1; Brearley &amp; de Mestre 1996). A smooth recovery converts that surge into glide; a bouncy one disrupts it. The metric is only emitted when the recovery baseline mean is &gt; 0.1 — otherwise the sensor was effectively dead and the ratio would explode.
          </>
        ),
      },
    ],
  },
  {
    icon: Sparkles,
    title: "Physics & references",
    blurb:
      "The drag model and lever-class framing above follow Chris Pulman's \"The Physics of Rowing\" (Gonville & Caius College, University of Cambridge). The metrics this app computes from accelerometers are designed to be consistent with that model.",
    metrics: [
      {
        name: "Drag scaling — why effort doesn't scale linearly with speed",
        what: "For a rowing shell at race pace, inertial drag (momentum given to the water displaced ahead of the bows) dominates over skin and wave drag. The resistive force scales with v² and the power required scales with v³, so doubling boat speed costs 8× the power.",
        inputs: "Hull cross-section A, water density ρ, boat speed v.",
        formula: <Block>{`R = ½ · C_D · ρ · A · v²       (Pulman eq. 9)
P = R · v = ½ · C_D · ρ · A · v³  (Pulman eq. 10)`}</Block>,
        notes: (
          <>
            This is why "force trend" matters more than average force in isolation — sustaining a 5% higher boat speed for the same piece needs roughly <Code>1.05³ ≈ 16%</Code> more power. The app cannot compute absolute power without a GPS speed source, but force trend, recovery smoothness, and catch impact are the accelerometer-side levers that show whether the rower is holding the power profile that produced their speed.
          </>
        ),
      },
      {
        name: "Recovery surge — boat motion during the slide",
        what: "While the blades are out of the water the crew slides toward the stern; momentum conservation predicts the boat must surge forward by mc/mb × vc. This is why a well-timed boat moves fastest with the blades out of the water — and why the recovery deserves its own consistency metric.",
        inputs: "Crew mass m_c (sum of rower weights), boat mass m_b (shell weight), crew slide velocity v_c.",
        formula: <Block>{`m_c · v_t + m_b · v_t
  = m_c · (v_t − v_c) + m_b · (v_t + v_b)
⇒ v_b = (m_c / m_b) · v_c       (Pulman eq. 1)`}</Block>,
        notes: (
          <>
            Both boat mass and rower weight are stored in the boat config (kg / lb, with unit conversion), so the predicted surge ratio per boat is well-defined; recovery smoothness CV is the direct measurement of whether the rower preserved or disrupted that surge.
          </>
        ),
      },
      {
        name: "Quick catch, quick finish — vortex shedding rationale",
        what: "Young (1997) and Pulman §V show the blade generates lift from a bound vortex during the early and late stages of the stroke, while in the middle phase propulsion comes from momentum exchange with stalled water. A slow catch delays the leading-edge vortex from shedding, killing the lift; a slow finish leaves the blade exposed to inertial drag after its vortex has shed.",
        inputs: "Stroke-coach catch/finish timing, which the app surfaces as catch impact and (via drive duration) the catch-to-mid-drive interval.",
        formula: <Block>{`Lift / drag on the blade:
F_L = ½ · C_L · ρ · A · v²       (Pulman eq. 16)
F_D = ½ · C_D · ρ · A · v²       (Pulman eq. 15)

Dynamic pressure in the lift phase
is ~9× that of the stall phase
(but the longitudinal component is
small until α ≈ 90°).`}</Block>,
        notes: (
          <>
            <strong>References:</strong>{" "}
            Pulman, "The Physics of Rowing" (Gonville &amp; Caius, Univ. of Cambridge); Brearley &amp; de Mestre, "Modelling the Rowing Stroke and Increasing its Efficiency" (3rd Conf. Maths &amp; Computers in Sport, Bond Univ., 1996); Lazauskas, "A Performance Prediction Model of Rowing Races" (1997); van Holst, "Simulation of Rowing" (2004); Young, "Hydrodynamic Lift in the Sculling Stroke" (Univ. of Washington, 1997).
          </>
        ),
      },
    ],
  },
  {
    icon: Clock,
    title: "Rest & drill detection",
    blurb:
      "Per user preference, rest is decided from the BOAT sensor (stroke coach) only — never an average across boat + oar. A long rest period must never drag the boat-sensor threshold down.",
    metrics: [
      {
        name: "Activity reference level",
        what: "A stable 'what does this session feel like at normal effort?' level used to scale rest and drill thresholds.",
        inputs: "Full-session s1mag.",
        formula: <Block>sessionRef = percentile( s1mag, 70 )</Block>,
        notes: <>The 70th percentile (not the mean) avoids sessions with long rest segments biasing the reference downward.</>,
      },
      {
        name: "Rest segment",
        units: "seconds",
        what: "A contiguous window where the local boat-sensor magnitude is below the rest threshold for at least 5 s.",
        inputs: "Rolling-window local s1mag, rest factor of the session reference, 5 s minimum duration.",
        formula: <Block>{`localBoat[i] = mean( s1mag in ±1.5 s around sample i )
restThr      = sessionRef × REST_FACTOR
restSegment  ⇔ localBoat[i] < restThr   for ≥ 5 s continuously`}</Block>,
        notes: <>The oar sensor may AUGMENT the union when its feather/tap-down cycle is missing on consecutive strokes, but it never replaces or dilutes the boat-sensor decision.</>,
      },
      {
        name: "Drill segment",
        what: "Same rolling window, but with a higher threshold — the rower is moving, just not at race effort.",
        inputs: "Same as rest, but with a drill factor above the rest factor.",
        formula: <Block>{`drillSegment ⇔ restThr ≤ localBoat[i] < drillThr`}</Block>,
      },
      {
        name: "Active / rest / drill totals",
        units: "seconds",
        what: "Headline time breakdown.",
        inputs: "Sum of segment durations.",
        formula: <Block>{`totalRestTime  = Σ (rest.end - rest.start)
totalDrillTime = Σ (drill.end - drill.start)
totalActiveTime = duration - totalRestTime - totalDrillTime`}</Block>,
      },
    ],
  },
  {
    icon: Sparkles,
    title: "Popup detection",
    blurb:
      "A 'popup' is a deliberate burst — three or more consecutive strokes at high cadence. We report each one with timing, average, and peak rate.",
    metrics: [
      {
        name: "Popup sequence",
        what: "3 or more consecutive strokes with instantSpm > 24. Each sequence ends as soon as one stroke drops at or below 24 spm.",
        inputs: "Per-stroke instantSpm series.",
        formula: <Block>{`run = 0
for each stroke s:
  if s.instantSpm > 24: run += 1
  else:
    if run ≥ 3: emit popup { startTime, endTime,
                              strokeCount = run,
                              avgSpm, peakSpm }
    run = 0`}</Block>,
        notes: <>The 24-spm threshold is hard-coded across the codebase; lowering it would catch normal steady-state pieces, raising it would miss most starts.</>,
      },
    ],
  },
  {
    icon: Repeat,
    title: "Pieces (session segmentation)",
    blurb:
      "A piece is a continuous active block bounded by rest or drill segments. We only emit a piece if the active block is longer than 15 s — anything shorter is treated as a brief lull, not a piece.",
    metrics: [
      {
        name: "Piece boundaries",
        what: "All rest + drill segments are merged into a sorted list of breaks. The gaps between breaks (longer than 15 s) become candidate pieces, and a piece is kept only if it contains at least 5 detected strokes.",
        inputs: "Rest segments, drill segments, total duration, per-stroke times.",
        formula: <Block>{`breaks = sort( restSegments ∪ drillSegments, by start )
cursor = 0
for each br in breaks:
  if br.start - cursor > 15 s:
    candidate piece { start: cursor, end: br.start }
  cursor = br.end
if duration - cursor > 15 s:
  candidate piece { start: cursor, end: duration }

# Keep only candidates with ≥ 5 strokes
pieces = candidates.filter(p =>
  count(strokes whose time ∈ [p.start, p.end)) ≥ 5
)`}</Block>,
        notes: <>The 5-stroke minimum drops half-piece artifacts where the rower coasted in and out of a brief active window without really doing a piece.</>,
      },
    ],
  },
];

export default function Methodology() {
  const [, setLocation] = useLocation();

  return (
    <div className="min-h-screen bg-background">
      {/* Header */}
      <header className="border-b border-border bg-card">
        <div className="container mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-4 flex items-center justify-between">
          <button onClick={() => setLocation("/")} className="flex items-center gap-2 text-foreground hover:opacity-80">
            <Activity className="w-5 h-5 text-primary" />
            <span className="font-semibold">House Cat Rowing</span>
          </button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setLocation("/about")}>How it works</Button>
            <Button variant="default" size="sm" onClick={() => setLocation("/app")}>Open app <ArrowRight className="w-4 h-4 ml-1" /></Button>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section className="container mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 pt-12 pb-8">
        <h1 className="text-3xl sm:text-4xl font-bold text-foreground">Metrics & methodology</h1>
        <p className="mt-3 text-muted-foreground text-base sm:text-lg max-w-3xl">
          Every number on the dashboard is computed in your browser from the raw accelerometer file you uploaded — no server-side analysis. This page lists every metric, what it means, what data it needs, and the exact math used to compute it.
        </p>
        <div className="mt-4 flex flex-wrap gap-2 text-xs text-muted-foreground">
          <span className="px-2 py-1 rounded-md bg-muted">s1 = boat / stroke-coach sensor</span>
          <span className="px-2 py-1 rounded-md bg-muted">s2 = oar sensor</span>
          <span className="px-2 py-1 rounded-md bg-muted">mag = √(x² + y² + z²)</span>
          <span className="px-2 py-1 rounded-md bg-muted">CV = standard deviation / mean × 100</span>
        </div>
      </section>

      {/* Sections */}
      <section className="container mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 pb-16 space-y-10">
        {METHODOLOGY_SECTIONS.map(({ icon: Icon, title, blurb, metrics }) => (
          <div key={title} className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
                <Icon className="w-5 h-5" />
              </div>
              <div>
                <h2 className="text-xl font-semibold text-foreground">{title}</h2>
                <p className="text-sm text-muted-foreground mt-1">{blurb}</p>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3">
              {metrics.map(m => (
                <Card key={m.name}>
                  <CardHeader className="pb-3">
                    <div className="flex items-baseline justify-between gap-3 flex-wrap">
                      <CardTitle className="text-base">{m.name}</CardTitle>
                      {m.units && <span className="text-xs text-muted-foreground font-mono">{m.units}</span>}
                    </div>
                    <CardDescription>{m.what}</CardDescription>
                  </CardHeader>
                  <CardContent className="pt-0 space-y-2 text-sm">
                    <p className="text-muted-foreground">
                      <span className="text-foreground font-medium">Inputs: </span>
                      {m.inputs}
                    </p>
                    <div>
                      <p className="text-foreground font-medium text-sm">Formula</p>
                      {m.formula}
                    </div>
                    {m.notes && <p className="text-xs text-muted-foreground">{m.notes}</p>}
                  </CardContent>
                </Card>
              ))}
            </div>
          </div>
        ))}

        {/* Footer */}
        <div className="border-t border-border pt-8 text-sm text-muted-foreground space-y-2">
          <p>
            All formulas above are implemented in <Code>src/pages/Analyzer.tsx</Code>. Threshold constants (rest factor, drill factor, popup SPM cutoff, oar-live gate, 1.5 s minimum stroke gap) are defined at the top of that file.
          </p>
          <p>
            Past workouts saved before we started persisting the full dashboard snapshot still render this same dashboard — fields that require the raw waveform (oar pitch, feather, boat sync, popup timing, pieces, raw axes) show "—" until you re-upload the original file.
          </p>
        </div>

        <div className="flex flex-wrap gap-3 pt-2">
          <Button onClick={() => setLocation("/app")}>Open the analyzer <ArrowRight className="w-4 h-4 ml-1" /></Button>
          <Button variant="outline" onClick={() => setLocation("/about")}>How to use the app</Button>
        </div>
      </section>
    </div>
  );
}
