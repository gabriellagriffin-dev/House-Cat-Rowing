import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import * as XLSX from "xlsx";
import { parseFitFile, type FitMeta } from "@/lib/parseFit";
import { parseNkCsvFile, looksLikeNkCsv, type NkMeta } from "@/lib/parseNkCsv";
import {
  Card, CardContent, CardHeader, CardTitle, CardDescription,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { UploadCloud, FileDown, Activity, RotateCcw, Moon, Sun, TrendingUp, TrendingDown, Minus, CheckCircle, AlertTriangle, Info, Cloud, CloudCheck, Lock, Globe, Users, HeartPulse, MapPin, Gauge, Watch, Paperclip, HelpCircle, X, Loader2 } from "lucide-react";
import { WorkoutCoachChat } from "@/components/WorkoutCoachChat";
import { DecimalInput } from "@/components/DecimalInput";
import { useLocation } from "wouter";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, AreaChart, Area, Legend, ScatterChart,
  Scatter, ReferenceLine, ReferenceArea, ComposedChart, Bar,
  BarChart, Cell,
} from "recharts";
import { useToast } from "@/hooks/use-toast";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import { CSVLink } from "react-csv";
import { useTheme } from "@/components/theme-provider";
import { useUser } from "@clerk/react";
import { useQueryClient } from "@tanstack/react-query";
import UserMenu from "@/components/UserMenu";
import TeamPanel from "@/components/TeamPanel";
import CoachPanel from "@/components/CoachPanel";
import CrewRowsPanel from "@/components/CrewRowsPanel";
import LiveRowPanel from "@/components/LiveRowPanel";
import AdminPanel from "@/components/AdminPanel";
import ProfilePanel from "@/components/ProfilePanel";
import {
  loadLastBoatConfig, saveLastBoatConfig,
  listBoatPresets, saveBoatPreset, deleteBoatPreset, getBoatPreset, presetExists,
  type BoatPreset,
} from "@/lib/boatConfigStorage";
import {
  getMe, listSessions, saveSession as apiSaveSession, deleteSession as apiDeleteSession,
  setVisibility as apiSetVisibility, setSessionTeam as apiSetSessionTeam, getMyTeam, getAllMyTeams, getTeamSessions, updateMe,
  type ApiUser, type ApiTeamInfo, type ApiTeamSummary, type ApiSession,
} from "@/lib/api";

// ─── Types ───────────────────────────────────────────────────────────────────

interface DataPoint {
  time: number;
  s1x: number; s1y: number; s1z: number;
  s2x: number; s2y: number; s2z: number;
  s1mag: number; s2mag: number;
}

interface Stroke {
  strokeNumber: number;
  time: number;
  duration: number;   // seconds since previous stroke
  peakForce: number;
  symmetry: number;
  instantSpm: number; // 60 / duration
  catchAngle: number;   // estimated oar angle at blade entry (°)
  finishAngle: number;  // estimated oar angle at blade exit (°)
  arcDeg: number;       // total arc swept = |finish - catch| (°)
  strokeLength: number; // handle travel during drive (metres) = arc_rad × inboard
  bladeArcM:    number; // blade tip arc length through water (metres) = arc_rad × outboard
                        // — outboard = oarLength − inboard. This is the physically
                        // propulsive distance (Pulman, Oxford 2008, eq. 4 — class-1 lever).
  // Sample indices of the catch/finish for this stroke, used downstream to
  // sample the oar's vertical-axis reading for height/feather metrics.
  // -1 when the angle pass couldn't locate them.
  catchIndex: number;
  finishIndex: number;
  // Oar-height fluctuation metrics — accelerometer-only proxies derived from
  // the vertical-axis gravity projection on the oar sensor. All in degrees of
  // handle pitch from a level baseline; positive = handle dropped (blade up).
  catchHeightDeg: number;   // handle pitch at catch (higher = bigger sky-drop)
  finishHeightDeg: number;  // handle pitch at finish
  tapDownDeg: number;       // additional pitch drop in ~0.35 s after finish
  // Time (s) from finish to the blade being both extracted and rotated to a
  // feathered state (pitch crossing 45° upward). Captures how long the
  // extract + rotate-90° motion actually takes. -1 = unmeasured (no oar
  // signal, no feather, or the crossing fell before the finish).
  tapDownTimeS: number;
  featherDeg: number;       // 0 = blade held square through recovery, 90 = full feather
  // Drive = catch → finish; recovery = finish → next catch. 0 when indices invalid.
  driveSec: number;
  recoverySec: number;
  // Drive as % of full stroke cycle (drive + recovery). Paper reference
  // (Labbé et al. 2019) cites ~40% drive / 60% recovery for elite rowing.
  // 0 when drive/recovery indices invalid.
  drivePct: number;
  // Force-profile flatness during the drive: mean(force samples)/peak(force).
  // 1.0 = perfectly rectangular (paper's "constant force" ideal). ~0.5 = a
  // triangular spike; in practice good rowing strokes land 0.65–0.80.
  // -1 = unmeasured (need valid catch/finish indices and ≥ 3 drive samples).
  driveForceFlatness: number;
  // Feather/square sequencing (oar-sensor only — uses lpV pitch signal).
  // featherLagS = time from FINISH to "feather complete" (feather angle first
  // crosses 45° after the finish). Positive = feathered AFTER extract (good);
  // negative = feathering while still in the water (washing out).
  // squareLeadS = time from "square complete" (feather drops back below 45°)
  // to the NEXT CATCH. Positive = squared in time for entry (good); negative
  // = late square / blade entering feathered.
  // -999 sentinel = unmeasured (no oar signal, or stroke wasn't a feather
  // stroke i.e. featherDeg < 30°, or no usable threshold crossing).
  featherLagS: number;
  squareLeadS: number;
  // Boat-as-ground metrics: how well the rower's motion couples to the boat's
  // surge. Boat sensor is the inertial reference; high sync + low check + low
  // recovery CV = the rower is "in" the boat instead of fighting its motion.
  boatSyncR: number;        // Pearson r of s1mag vs s2mag over the stroke cycle (-1..1; NaN = unmeasured)
  catchImpact: number;      // boat sensor spike at catch minus prior recovery baseline, m/s² (NaN = unmeasured)
  recoveryCV: number;       // CV of boat sensor magnitude during finish → next catch, % (NaN = unmeasured)
}

interface RestSegment { start: number; end: number; }

interface Insight {
  type: "good" | "warning" | "info";
  text: string;
}

// Pure helper: build the auto-generated insights list from already-derived metrics.
// Kept module-level so it can be reused both during live stats useMemo and at
// save time (to persist insights for past-workout cards).
function generateInsights(m: {
  spmCV: number;
  activeSpmCount: number;
  steadyPct: number;
  forceCV: number;
  forceTrendPct: number;
  avgSymmetry: number;
  symTrendPct: number;
  symmetryMeasurable: boolean;
  popupCount: number;
  popupStrokeCount: number;
  avgDrivePct: number;
  avgForceFlatness: number;
  flatnessStrokeCount: number;
  avgFeatherLagS: number;
  avgSquareLeadS: number;
  sequencingValid: boolean;
}): Insight[] {
  const out: Insight[] = [];
  if (m.spmCV < 8)
    out.push({ type: "good", text: `Excellent stroke rate consistency — CV of ${m.spmCV.toFixed(1)}% across ${m.activeSpmCount} strokes. Rhythm is very steady.` });
  else if (m.spmCV < 15)
    out.push({ type: "info", text: `Moderate rate consistency — CV of ${m.spmCV.toFixed(1)}%. Some variance between strokes, but overall rhythm holds.` });
  else
    out.push({ type: "warning", text: `High rate variability — CV of ${m.spmCV.toFixed(1)}%. Large swings between strokes suggest rhythm breaks down at times.` });

  out.push({ type: m.steadyPct >= 60 ? "good" : "info",
    text: `${m.steadyPct.toFixed(0)}% of strokes landed in the 18–22 spm steady-state band.` });

  if (m.forceCV < 15)
    out.push({ type: "good", text: `Consistent power application — force CV of ${m.forceCV.toFixed(1)}%. Drive strength is repeatable stroke-to-stroke.` });
  else if (m.forceCV < 28)
    out.push({ type: "info", text: `Moderate power variability — force CV of ${m.forceCV.toFixed(1)}%. Some strokes noticeably stronger or weaker than average.` });
  else
    out.push({ type: "warning", text: `High force variability (CV ${m.forceCV.toFixed(1)}%) — power output is inconsistent. Check technique under fatigue.` });

  if (Math.abs(m.forceTrendPct) < 5)
    out.push({ type: "good", text: "Force output was stable across the full session — no significant fatigue trend detected." });
  else if (m.forceTrendPct <= -15)
    out.push({ type: "warning", text: `Force declined ${Math.abs(m.forceTrendPct).toFixed(0)}% from start to finish — clear fatigue pattern. Consider shorter or lower-intensity pieces.` });
  else if (m.forceTrendPct < 0)
    out.push({ type: "info", text: `Slight force decline of ${Math.abs(m.forceTrendPct).toFixed(0)}% over the session — mild fatigue or natural settling into rhythm.` });
  else
    out.push({ type: "good", text: `Force increased ${m.forceTrendPct.toFixed(0)}% from start to end — good warm-up progression or late-session lift.` });

  // Port-vs-starboard symmetry insights are skipped entirely when the boat
  // config only has one oar instrumented — we can't honestly say anything
  // about left/right balance from a single oar channel.
  if (m.symmetryMeasurable) {
    if (m.avgSymmetry > 85)
      out.push({ type: "good", text: `Good port/starboard balance — average symmetry ${m.avgSymmetry.toFixed(1)}% across the session.` });
    else if (m.avgSymmetry > 70)
      out.push({ type: "info", text: `Average symmetry ${m.avgSymmetry.toFixed(1)}% — some left/right imbalance. Check blade entry/exit timing on each side.` });
    else
      out.push({ type: "warning", text: `Low symmetry (${m.avgSymmetry.toFixed(1)}%) — significant left/right imbalance detected.` });

    if (m.symTrendPct < -5)
      out.push({ type: "warning", text: `Symmetry deteriorated ${Math.abs(m.symTrendPct).toFixed(1)} percentage points over the session — technique may break down as fatigue sets in.` });
    else if (m.symTrendPct > 5)
      out.push({ type: "good", text: `Symmetry improved ${m.symTrendPct.toFixed(1)} pp over the session — technique settled and balanced out nicely.` });
  }

  if (m.popupCount > 0)
    out.push({ type: "info", text: `${m.popupCount} popup sequence${m.popupCount > 1 ? "s" : ""} detected (3+ consecutive strokes above 24 spm), totalling ~${m.popupStrokeCount} strokes.` });

  // Drive duty cycle — reference 40 % (Labbé et al. 2019). Tolerance ±5 pp.
  if (m.avgDrivePct > 0) {
    const dp = m.avgDrivePct;
    if (dp >= 35 && dp <= 45)
      out.push({ type: "good", text: `Drive/recovery split ${dp.toFixed(0)}% / ${(100 - dp).toFixed(0)}% — matches the ~40/60 elite-rowing reference.` });
    else if (dp < 35)
      out.push({ type: "warning", text: `Drive is only ${dp.toFixed(0)}% of the stroke (reference ~40%) — drive may be rushed or recovery is dragging. Aim to load the legs longer through the water.` });
    else if (dp <= 55)
      out.push({ type: "info", text: `Drive is ${dp.toFixed(0)}% of the stroke (reference ~40%) — recovery is on the short side; let the boat run between strokes.` });
    else
      out.push({ type: "warning", text: `Drive is ${dp.toFixed(0)}% of the stroke — recovery is much too short. Rushing the slide is a classic power-leak; let the boat glide longer.` });
  }

  // Force profile flatness — reference 1.0 (perfectly rectangular). Real-world
  // good strokes land 0.65–0.80; below 0.55 means a peaky/triangular profile.
  if (m.flatnessStrokeCount >= 3 && m.avgForceFlatness > 0) {
    const f = m.avgForceFlatness;
    if (f >= 0.7)
      out.push({ type: "good", text: `Force profile is well-distributed (mean/peak ${(f * 100).toFixed(0)}%) — power is held through the drive rather than spiked.` });
    else if (f >= 0.55)
      out.push({ type: "info", text: `Force profile is moderately peaky (mean/peak ${(f * 100).toFixed(0)}%) — try to hold the power longer instead of front-loading the catch.` });
    else
      out.push({ type: "warning", text: `Force profile is very peaky (mean/peak ${(f * 100).toFixed(0)}%) — most of the drive force is concentrated in a single spike. Aim for a more constant profile.` });
  }

  // Feather/square sequencing — only meaningful when the rower is feathering.
  if (m.sequencingValid) {
    const fl = m.avgFeatherLagS;
    const sl = m.avgSquareLeadS;
    if (fl < 0)
      out.push({ type: "warning", text: `Average feather lag ${(fl * 1000).toFixed(0)} ms — the blade is feathering before the finish (washing out). Hold the blade squared until the handle is out of the water.` });
    else if (fl > 0.4)
      out.push({ type: "info", text: `Average feather lag ${(fl * 1000).toFixed(0)} ms — feathering quite late in the recovery; consider initiating the feather just after the tap-down.` });
    else
      out.push({ type: "good", text: `Feather timing is clean — average ${(fl * 1000).toFixed(0)} ms after the finish.` });

    if (sl < 0)
      out.push({ type: "warning", text: `Average square lead ${(sl * 1000).toFixed(0)} ms — the blade is still feathered at the catch (washing in). Square the blade earlier in the recovery.` });
    else if (sl < 0.1)
      out.push({ type: "info", text: `Average square lead ${(sl * 1000).toFixed(0)} ms — squaring at the very last moment leaves little margin for a clean entry. Aim to square ~100–200 ms before the catch.` });
    else if (sl > 0.4)
      out.push({ type: "info", text: `Average square lead ${(sl * 1000).toFixed(0)} ms — squaring very early; some rowers prefer this, but it exposes the blade to wind/water earlier in the recovery.` });
    else
      out.push({ type: "good", text: `Square-up is well-timed — average ${(sl * 1000).toFixed(0)} ms before the catch.` });
  }

  return out;
}

// ─── Constants ───────────────────────────────────────────────────────────────

const CHART_COLORS = {
  blue:   "#0079F2",
  purple: "#795EFF",
  green:  "#009118",
  orange: "#FF8A00",
  red:    "#A60808",
  gray:   "#94a3b8",
};

const MAX_CHART_POINTS   = 3000;
const MIN_STROKE_GAP     = 1.5;   // s — safe for up to ~40 spm
const REST_MIN_DURATION  = 5;     // s of low activity → rest segment
const REST_MERGE_GAP     = 8;     // s — merge adjacent quiet windows
const REST_FACTOR        = 0.40;  // fraction of session median → "rest" (very low accel, boat stopped)
const DRILL_FACTOR       = 0.68;  // between REST_FACTOR and this → "drill / light paddle"
const DRILL_MIN_DURATION = 10;    // s minimum to label a drill segment

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatDuration(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

function formatTime(s: number): string {
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  return `${m}:${String(sec).padStart(2, "0")}`;
}

function downsample(arr: DataPoint[], max: number): DataPoint[] {
  if (arr.length <= max) return arr;
  const step = arr.length / max;
  return Array.from({ length: max }, (_, i) => arr[Math.round(i * step)]);
}

function medianOf(arr: number[]): number {
  const s = [...arr].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function meanOf(arr: number[]): number {
  return arr.length === 0 ? 0 : arr.reduce((a, v) => a + v, 0) / arr.length;
}

function stdOf(arr: number[], m: number): number {
  return arr.length === 0 ? 0 : Math.sqrt(arr.reduce((a, v) => a + (v - m) ** 2, 0) / arr.length);
}

function linReg(points: [number, number][]): { slope: number; intercept: number } {
  const n = points.length;
  if (n < 2) return { slope: 0, intercept: points[0]?.[1] ?? 0 };
  const xm = points.reduce((a, [x]) => a + x, 0) / n;
  const ym = points.reduce((a, [, y]) => a + y, 0) / n;
  const num = points.reduce((a, [x, y]) => a + (x - xm) * (y - ym), 0);
  const den = points.reduce((a, [x]) => a + (x - xm) ** 2, 0);
  const slope = den === 0 ? 0 : num / den;
  return { slope, intercept: ym - slope * xm };
}

/**
 * Rate-normalised coefficient of variation for arc length.
 *
 * Per the user's coaching brief, raw arc CV punishes rowers for legitimately
 * shortening at higher rates — at 32 spm an 80° arc is normal, at 18 spm it
 * would be a horrendously short stroke. So instead of measuring deviation
 * around the SESSION-MEAN arc, we fit a linear model `arc = a + b·spm` across
 * the supplied strokes (typically steady ones) and report the CV of the
 * RESIDUALS — i.e., "how consistent was the arc at the rate it was actually
 * being rowed at?". Falls back to plain CV when there are too few strokes
 * or no rate spread to estimate a slope.
 *
 * Returns a percentage rounded to 1 decimal place.
 */
function rateNormalisedArcCV(arcs: number[], spms: number[]): number {
  if (arcs.length === 0 || arcs.length !== spms.length) return 0;
  const arcMean = arcs.reduce((a, v) => a + v, 0) / arcs.length;
  if (arcMean <= 0) return 0;
  // Need ≥5 points AND meaningful rate variance (>~0.5 spm SD) to trust the
  // regression slope. Otherwise the residual CV ≡ raw CV (no trend to remove).
  const spmMean = spms.reduce((a, v) => a + v, 0) / spms.length;
  const spmStd  = stdOf(spms, spmMean);
  if (arcs.length < 5 || spmStd < 0.5) {
    const sd = stdOf(arcs, arcMean);
    return Math.round((sd / arcMean) * 1000) / 10;
  }
  const points: [number, number][] = spms.map((x, i) => [x, arcs[i]]);
  const { slope, intercept } = linReg(points);
  let ss = 0;
  for (let i = 0; i < arcs.length; i++) {
    const predicted = intercept + slope * spms[i];
    const r = arcs[i] - predicted;
    ss += r * r;
  }
  const residSD = Math.sqrt(ss / arcs.length);
  return Math.round((residSD / arcMean) * 1000) / 10;
}

/** Parse "T06:41:17.595" or "06:41:17.595" or "2024-01-01T06:41:17.595" → seconds */
function parseTimeString(raw: string): number | null {
  const s = String(raw).trim();
  // Match HH:MM:SS or HH:MM:SS.mmm anywhere in the string
  const m = s.match(/(\d{1,2}):(\d{2}):(\d{2})(?:\.(\d+))?/);
  if (!m) return null;
  return parseInt(m[1]) * 3600 + parseInt(m[2]) * 60 + parseInt(m[3]) +
    (m[4] ? parseFloat("0." + m[4]) : 0);
}

// ─── Parsing ─────────────────────────────────────────────────────────────────

/**
 * Some sensor exports report acceleration in **g (gravity units)** instead of
 * m/s² — header looks like `AccX(g)` and a stationary axis reads ~1.0. The
 * rest of the pipeline assumes m/s² everywhere (`ANGLE_G = 9.81`, the oar
 * sensor-live gate `s2magStd > 0.5`, the boat-sync impact thresholds in
 * m/s², etc.), so a g-unit file silently looks like a flat / dead sensor.
 *
 * Detection priority:
 *   1) Header contains "(g)" or "_g" anywhere on an Acc* column — definitive.
 *      Tolerates separators/spaces: matches AccX(g), Acc_X (g), Acc X(g),
 *      Accel X (g), AccelX_g, accX (G), etc.
 *   2) Magnitude fallback: a 1g axis at rest reads ~1.0 in g units and ~9.8
 *      in m/s². We convert ONLY when the median |s1mag| sits inside the
 *      g-band [0.7, 1.6] — i.e. real gravity-dominant data. We deliberately
 *      do NOT convert just because the magnitude is small: a malformed /
 *      unplugged m/s² recording can read near-zero noise, and blanket
 *      conversion would amplify that noise by 9.81 and trip the "sensor
 *      live" gate falsely (the inverse of the original bug).
 * Conversion: multiply every accel field by g (m/s² per g).
 */
const G_TO_MS2 = 9.81;
function normalizeAccelUnits(points: DataPoint[], headers: string[]): DataPoint[] {
  if (points.length === 0) return points;
  // Header form: any "Acc"-prefixed column where "(g)" or "_g" appears
  // somewhere in the same header. Allows arbitrary letters/spaces/underscores
  // between "Acc" and the unit marker.
  const headerSaysG = headers.some(h =>
    /\bacc(?:el)?[\w\s.-]*\(\s*g\s*\)/i.test(h) ||
    /\bacc(?:el)?[\w\s.-]*_g\b/i.test(h));
  let convert = headerSaysG;
  if (!convert) {
    const mags = points.map(p => p.s1mag).filter(v => v > 0).sort((a, b) => a - b);
    if (mags.length > 0) {
      const med = mags[Math.floor(mags.length / 2)];
      // Tight g-band: rules out near-zero (unplugged m/s² stream) AND
      // anything that looks like real m/s² motion.
      if (med >= 0.7 && med <= 1.6) convert = true;
    }
  }
  if (!convert) return points;
  for (const p of points) {
    p.s1x *= G_TO_MS2; p.s1y *= G_TO_MS2; p.s1z *= G_TO_MS2;
    p.s2x *= G_TO_MS2; p.s2y *= G_TO_MS2; p.s2z *= G_TO_MS2;
    p.s1mag *= G_TO_MS2; p.s2mag *= G_TO_MS2;
  }
  return points;
}

/**
 * Detect and parse two layouts:
 *  1. INTERLEAVED: single AccX/Y/Z columns, DeviceName col distinguishes Boat vs Oar
 *  2. COLUMNAR: two sets of xyz columns (original assumption)
 */
function parseSheet(raw: unknown[][]): DataPoint[] {
  if (raw.length < 2) return [];
  const headers = (raw[0] as string[]).map(h => String(h ?? "").trim());

  // ---- Layout 0: headerless interleaved (some sensor exports skip the header row) ----
  // Heuristic: a header row that only has 1 non-empty cell BUT the first data row looks
  // like [timestamp, deviceName, deviceId, ax, ay, az, ...]. We detect this and synthesise
  // headers so the rest of the pipeline (layout 1) handles it normally.
  const nonEmptyHeaderCount = headers.filter(h => h !== "").length;
  const probe = raw[1] as unknown[] | undefined;
  if (nonEmptyHeaderCount <= 1 && probe && probe.length >= 6) {
    const c0 = probe[0];
    const c1 = probe[1];
    const c2 = probe[2];
    const looksTimestamp = typeof c0 === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(c0);
    const looksDeviceName = typeof c1 === "string" && c1.length > 0 && c1.length < 64;
    const looksDeviceId = typeof c2 === "number" && Number.isInteger(c2) && c2 >= 1 && c2 <= 8;
    const looksAccel = typeof probe[3] === "number" && typeof probe[4] === "number" && typeof probe[5] === "number";
    if (looksTimestamp && looksDeviceName && looksDeviceId && looksAccel) {
      const synthHeaders = ["time", "DeviceName", "DeviceId", "AccX", "AccY", "AccZ"];
      while (synthHeaders.length < probe.length) synthHeaders.push(`col${synthHeaders.length}`);
      return parseSheet([synthHeaders, ...raw.slice(1)]);
    }
  }

  // ---- Layout 1: interleaved (DeviceName column present) ----
  const deviceColIdx = headers.findIndex(h => /devicename|device/i.test(h));
  if (deviceColIdx !== -1) {
    // Find AccX, AccY, AccZ columns
    const findIdx = (...pats: RegExp[]) => {
      for (const p of pats) { const i = headers.findIndex(h => p.test(h)); if (i !== -1) return i; }
      return -1;
    };
    const timeIdx = findIdx(/^time$/i, /time/i);
    const axIdx   = findIdx(/accx/i, /acc.*x/i, /ax\b/i);
    const ayIdx   = findIdx(/accy/i, /acc.*y/i, /ay\b/i);
    const azIdx   = findIdx(/accz/i, /acc.*z/i, /az\b/i);

    if (timeIdx === -1 || axIdx === -1) return [];

    const rows = raw.slice(1) as unknown[][];
    // Separate by device — try "Boat"/"Oar" (or erg equivalents: seat=boat, handle=oar),
    // fall back to first two unique device names. Always ensure dev2 != dev1.
    const deviceNames = [...new Set(rows.map(r => String(r[deviceColIdx] ?? "").trim()))]
      .filter(Boolean)
      .filter(n => !/^devicename$/i.test(n));
    const dev1Name = deviceNames.find(n => /boat|stroke.?coach|speedcoach|\bNK\b|seat/i.test(n))
      ?? deviceNames[0] ?? "";
    const dev2Name = deviceNames.find(n => n !== dev1Name && /oar|handle/i.test(n))
      ?? deviceNames.find(n => n !== dev1Name)
      ?? "";

    const dev1Rows = rows.filter(r => String(r[deviceColIdx]).trim() === dev1Name);
    const dev2Rows = rows.filter(r => String(r[deviceColIdx]).trim() === dev2Name);

    // Parse times
    const toSec = (r: unknown[]): number | null => {
      const v = r[timeIdx];
      if (v === null || v === undefined || v === "") return null;
      if (typeof v === "number") return v;
      const parsed = parseTimeString(String(v));
      return parsed;
    };

    const points: DataPoint[] = [];
    const daySeconds = 86400;

    // Build a sorted timestamp → row map for dev2 so we can match by time rather than index.
    // This ensures the two device streams are properly time-aligned even when sampling rates
    // differ or individual samples are dropped from one device.
    type TimedRow = { t: number; row: unknown[] };
    const dev2Timed: TimedRow[] = [];
    {
      let prev2 = -Infinity;
      for (const row of dev2Rows) {
        let t = toSec(row);
        if (t === null) continue;
        if (t < prev2 - 3600) t += daySeconds; // midnight wrap
        prev2 = t;
        dev2Timed.push({ t, row });
      }
    }
    dev2Timed.sort((a, b) => a.t - b.t);

    // Binary-search closest dev2 sample for a given target time.
    // Returns null when the closest match is more than 0.5 s away.
    function findClosestDev2(targetT: number): unknown[] | null {
      let lo = 0, hi = dev2Timed.length - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (dev2Timed[mid].t < targetT) lo = mid + 1; else hi = mid;
      }
      let best = dev2Timed[lo];
      if (lo > 0) {
        const prev = dev2Timed[lo - 1];
        if (Math.abs(prev.t - targetT) < Math.abs(best.t - targetT)) best = prev;
      }
      return best && Math.abs(best.t - targetT) <= 0.5 ? best.row : null;
    }

    // Get session start time from dev1
    let t0: number | null = null;
    let prevT = 0;
    for (const row of dev1Rows) {
      const t = toSec(row);
      if (t !== null) { t0 = t; prevT = t; break; }
    }
    if (t0 === null) return [];

    for (const r1 of dev1Rows) {
      let t = toSec(r1);
      if (t === null) continue;
      if (t < prevT - 3600) t += daySeconds; // midnight wrap
      prevT = t;

      const r2 = findClosestDev2(t);
      // If no matching dev2 sample in window, carry forward sensor 2 as zero (boat-only file)
      const s1x = Number(r1[axIdx]) || 0;
      const s1y = Number(r1[ayIdx ?? axIdx]) || 0;
      const s1z = Number(r1[azIdx ?? axIdx]) || 0;
      const s2x = r2 ? (Number(r2[axIdx]) || 0) : 0;
      const s2y = r2 ? (Number(r2[ayIdx ?? axIdx]) || 0) : 0;
      const s2z = r2 ? (Number(r2[azIdx ?? axIdx]) || 0) : 0;
      points.push({
        time: t - t0,
        s1x, s1y, s1z, s2x, s2y, s2z,
        s1mag: Math.sqrt(s1x*s1x + s1y*s1y + s1z*s1z),
        s2mag: Math.sqrt(s2x*s2x + s2y*s2y + s2z*s2z),
      });
    }
    return normalizeAccelUnits(points, headers);
  }

  // ---- Layout 2: columnar (original) ----
  const findCol = (...pats: RegExp[]): number => {
    for (const p of pats) { const i = headers.findIndex(h => p.test(h)); if (i !== -1) return i; }
    return -1;
  };
  const tI   = findCol(/^(time|timestamp|t|ms|elapsed)$/i, /time/i) !== -1 ? findCol(/^(time|timestamp|t|ms|elapsed)$/i, /time/i) : 0;
  const s1xI = findCol(/s1.*x/i, /x1/i) !== -1 ? findCol(/s1.*x/i, /x1/i) : 1;
  const s1yI = findCol(/s1.*y/i, /y1/i) !== -1 ? findCol(/s1.*y/i, /y1/i) : 2;
  const s1zI = findCol(/s1.*z/i, /z1/i) !== -1 ? findCol(/s1.*z/i, /z1/i) : 3;
  const s2xI = findCol(/s2.*x/i, /x2/i) !== -1 ? findCol(/s2.*x/i, /x2/i) : 4;
  const s2yI = findCol(/s2.*y/i, /y2/i) !== -1 ? findCol(/s2.*y/i, /y2/i) : 5;
  const s2zI = findCol(/s2.*z/i, /z2/i) !== -1 ? findCol(/s2.*z/i, /z2/i) : 6;

  const rows = raw.slice(1) as unknown[][];
  const parsed = rows.map((row, idx) => {
    const s1x = Number(row[s1xI]) || 0, s1y = Number(row[s1yI]) || 0, s1z = Number(row[s1zI]) || 0;
    const s2x = Number(row[s2xI]) || 0, s2y = Number(row[s2yI]) || 0, s2z = Number(row[s2zI]) || 0;
    const rawT = Number(row[tI]);
    return { time: isNaN(rawT) ? idx : rawT, s1x, s1y, s1z, s2x, s2y, s2z,
      s1mag: Math.sqrt(s1x*s1x+s1y*s1y+s1z*s1z), s2mag: Math.sqrt(s2x*s2x+s2y*s2y+s2z*s2z) };
  }).filter(d => !isNaN(d.time));

  const maxSpan = parsed[parsed.length-1]?.time - parsed[0]?.time;
  const scale = maxSpan > 7200 ? 0.001 : 1;
  const t0col = parsed[0]?.time ?? 0;
  for (const d of parsed) d.time = (d.time - t0col) * scale;
  return normalizeAccelUnits(parsed, headers);
}

// ─── Session Record ──────────────────────────────────────────────────────────

// ─── Boat configuration ───────────────────────────────────────────────────────

type BoatClass = "1x" | "2x" | "2-" | "4-" | "4+" | "4x" | "8+";
type RowingSide = "port" | "starboard" | "sculling";
type ScullingOar = "port" | "starboard";

type SpeedSource       = "none" | "gps" | "impeller";
type WeightUnit        = "kg" | "lbs";
type SensorForeAft     = "stern" | "stern-rigger" | "center-fa" | "bow-rigger" | "bow";
type SensorLateral     = "port" | "center-lat" | "starboard";
type OarSensorMode     = "single" | "multiple";
type OarSide           = "port" | "starboard";
type RiggerPosition    = "stern" | "bow";
interface OarSensor { seat: number; side: OarSide; rigger?: RiggerPosition }

export interface BoatConfig {
  boatClass: BoatClass;
  seatNumber: number;         // 1 = stroke (stern), N = bow
  side: RowingSide;
  scullingOar?: ScullingOar;  // which oar the accelerometer is on (sculling only)
  riggerPosition: RiggerPosition; // stern-rigger (standard) or bow-rigger — sweep only
  // Speed measurement
  speedSource: SpeedSource;
  impellerNumber?: number;    // NK SpeedCoach impeller calibration constant
  // Weights (for drag / drift calculation)
  weightUnit: WeightUnit;
  boatWeight?: number;        // hull weight in selected unit
  rowerWeight?: number;       // athlete (or total crew) weight in selected unit
  // Boat accelerometer (separate from the stroke coach's built-in IMU)
  hasBoatAccelerometer?: boolean;
  sensorForeAft: SensorForeAft;    // bow-stern axis position (incl. rigger mount points)
  sensorLateral: SensorLateral;    // port-starboard axis position
  sensorSeat?: number;             // which seat's rigger the accelerometer is mounted on (1..N)
  // Oar accelerometers
  oarSensorMode?: OarSensorMode;   // "single" = one oar sensor (location from seat/side above)
                                   // "multiple" = list each {seat, side} explicitly
  oarSensors?: OarSensor[];        // populated only when oarSensorMode === "multiple"
  // Oar & rigging (optional — used for stroke-length conversion and notes)
  oarLength?: number;             // total oar length (cm)
  inboardCm?: number;             // button-to-handle-end (cm) — drives stroke length
  spanCm?: number;                // pin-to-pin (sculling) or pin-to-centreline × 2 (sweep) (cm)
}

const BOAT_CLASSES: { value: BoatClass; label: string; seats: number; forcedSide?: RowingSide }[] = [
  { value: "1x", label: "Single",      seats: 1, forcedSide: "sculling" },
  { value: "2x", label: "Double",      seats: 2, forcedSide: "sculling" },
  { value: "2-", label: "Pair",        seats: 2 },
  { value: "4x", label: "Quad",        seats: 4, forcedSide: "sculling" },
  { value: "4-", label: "Four",        seats: 4 },
  { value: "4+", label: "Coxed Four",  seats: 4 },
  { value: "8+", label: "Eight",       seats: 8 },
];

const SEAT_NAMES = (seats: number): { value: number; label: string }[] =>
  Array.from({ length: seats }, (_, i) => ({
    value: i + 1,
    label: i === 0 ? `1 – Stroke` : i === seats - 1 ? `${i + 1} – Bow` : `${i + 1}`,
  }));

const DEFAULT_BOAT_CONFIG: BoatConfig = {
  boatClass: "1x",
  seatNumber: 1,
  side: "sculling",
  scullingOar: "port",
  riggerPosition: "stern",
  speedSource: "none",
  weightUnit: "kg",
  hasBoatAccelerometer: true,
  sensorForeAft: "stern-rigger",
  sensorLateral: "center-lat",
  sensorSeat: 1,
  oarSensorMode: "single",
  oarSensors: [],
};

// True port-vs-starboard symmetry can only be computed when there is at least
// one sensor on a PORT oar and one on a STARBOARD oar. For a sculling boat
// with only a single oar sensor, or any sweep rower (one oar each), the data
// model has no contralateral channel — the existing "symmetry" number in that
// case is just boat-sensor-vs-oar-sensor magnitude similarity, which is
// misleading. We hide the metric in that case rather than report nonsense.
function canMeasureSymmetry(cfg: BoatConfig): boolean {
  if (cfg.oarSensorMode !== "multiple") return false;
  const sensors = cfg.oarSensors ?? [];
  const hasPort = sensors.some(o => o.side === "port");
  const hasStar = sensors.some(o => o.side === "starboard");
  return hasPort && hasStar;
}

function boatConfigLabel(cfg: BoatConfig): string {
  const bc = BOAT_CLASSES.find(b => b.value === cfg.boatClass);
  const seatLabel = cfg.seatNumber === 1 ? "Stroke" :
    cfg.seatNumber === (bc?.seats ?? 1) ? "Bow" : `Seat ${cfg.seatNumber}`;
  const sideLabel = cfg.side === "sculling"
    ? `Sculling — ${cfg.scullingOar === "port" ? "Port (rower's right)" : "Starboard (rower's left)"} oar sensor`
    : `${cfg.side === "port" ? "Port" : "Starboard"} blade · ${cfg.riggerPosition === "bow" ? "Bow rigger" : "Stern rigger"}`;
  const speedLabel = cfg.speedSource === "gps" ? " · GPS speed"
    : cfg.speedSource === "impeller" ? ` · Impeller #${cfg.impellerNumber ?? "?"}`
    : "";
  const wt = cfg.weightUnit;
  const weightLabel = (cfg.boatWeight || cfg.rowerWeight)
    ? ` · ${cfg.boatWeight ?? "?"}${wt} boat + ${cfg.rowerWeight ?? "?"}${wt} rower`
    : "";
  const faLabel =
      cfg.sensorForeAft === "bow" || cfg.sensorForeAft === "bow-rigger"   ? "bow rigger"
    : cfg.sensorForeAft === "stern-rigger" || cfg.sensorForeAft === "stern" ? "stern rigger"
    : "";
  const latLabel = cfg.sensorLateral === "port" ? "port" : cfg.sensorLateral === "starboard" ? "starboard" : "centre";
  const sensorSeats = bc?.seats ?? 1;
  const sensorSeat = Math.min(cfg.sensorSeat ?? 1, sensorSeats);
  const sensorSeatLabel = sensorSeats > 1
    ? (sensorSeat === 1 ? "stroke seat"
      : sensorSeat === sensorSeats ? "bow seat"
      : `seat ${sensorSeat}`)
    : "";
  const mountParts = [faLabel, latLabel, sensorSeatLabel].filter(Boolean);
  const mountLabel = mountParts.length ? ` · sensor: ${mountParts.join(", ")}` : "";
  const accelLabel = cfg.hasBoatAccelerometer === false ? " · no boat accel." : "";
  const oarCount = cfg.oarSensorMode === "multiple" ? (cfg.oarSensors?.length ?? 0) : 1;
  const oarLabel = cfg.oarSensorMode === "multiple" && oarCount > 0
    ? ` · ${oarCount} oar sensor${oarCount > 1 ? "s" : ""}`
    : "";
  return `${bc?.label ?? cfg.boatClass} · ${seatLabel} · ${sideLabel}${accelLabel}${speedLabel}${weightLabel}${mountLabel}${oarLabel}`;
}

/** Total system mass in kg (for drift / drag calculations) */
function systemMassKg(cfg: BoatConfig): number | null {
  if (!cfg.boatWeight || !cfg.rowerWeight) return null;
  const factor = cfg.weightUnit === "lbs" ? 0.453592 : 1;
  return (cfg.boatWeight + cfg.rowerWeight) * factor;
}

interface SessionRecord {
  id: string;
  fileName: string;
  description: string;
  data: DataPoint[];
  deviceLabels: [string, string];
  boatConfig: BoatConfig;
  fitMeta?: FitMeta;
  /** Optional NK SpeedCoach / OmniSport per-stroke or per-second data,
   *  merged in when the user uploads a NK CSV alongside their accelerometer file. */
  nkMeta?: NkMeta;
  /** True when this record was loaded from the account (summary only — no raw data). */
  fromAccount?: boolean;
  /** ISO date string — populated for fromAccount sessions. */
  createdAt?: string;
  summary: {
    duration: number;
    strokeCount: number;
    avgRate: number;
    // Optional enriched fields — populated once full analysis has run.
    // Old saved sessions may not have these; UI must handle their absence.
    symmetryScore?: number;
    /** False when the boat config didn't have a sensor on both a port and a
     *  starboard oar — in that case the legacy `symmetryScore` field, if any,
     *  is just a boat-vs-oar magnitude proxy and should not be displayed. */
    symmetryMeasurable?: boolean;
    forceCV?: number;
    spmCV?: number;
    forceTrendPct?: number;        // negative = fatigue (force declined)
    popupCount?: number;
    avgArcDeg?: number;
    avgStrokeLength?: number;      // metres
    avgCatchAngle?: number;        // degrees
    avgFinishAngle?: number;       // degrees
    avgPeakForce?: number;         // mean per-stroke peak |a|
    /** Average tap-down time (s) — finish → blade extracted + feathered. */
    avgTapDownTimeS?: number;
    /** How many strokes contributed to avgTapDownTimeS — gates UI/insights (≥3). */
    tapDownTimeStrokeCount?: number;
    /** Drive as % of full stroke cycle. Reference target ≈ 40 % (Labbé et al. 2019). */
    avgDrivePct?: number;
    /** Mean per-stroke (mean force / peak force) during the drive. 1.0 = rectangular ideal. */
    avgForceFlatness?: number;
    /** How many strokes contributed to avgForceFlatness — gates UI/insights (≥3). */
    flatnessStrokeCount?: number;
    /** Feather lag (s) — time from finish to feather-complete. Positive = good. */
    avgFeatherLagS?: number;
    /** Square lead (s) — time from square-complete to next catch. Positive = good. */
    avgSquareLeadS?: number;
    /** True when ≥3 strokes had measurable feather + square crossings. */
    sequencingValid?: boolean;
    insights?: Insight[];
    /** Compact chart-ready series — lets us render past-workout charts without
     *  the raw waveform. Populated when full analysis runs. */
    series?: {
      spm:      Array<{ time: number; instantSpm: number; rollingAvgSpm: number }>;
      force:    Array<{ time: number; force: number; trend: number }>;
      symmetry: Array<{ time: number; symmetry: number; trend: number }>;
      angles:   Array<{ time: number; catchAngle: number; finishAngle: number; arcDeg: number }>;
      rest:     Array<{ start: number; end: number }>;
      drill:    Array<{ start: number; end: number }>;
    };
    /** Full dashboard snapshot — lets the past-workout viewer render the
     *  IDENTICAL dashboard as a fresh upload (KPIs, breakdown, consistency
     *  cards, pieces, popups, all charts, raw axes, sensor correlation),
     *  without storing the multi-MB raw waveform. We persist:
     *   • a `stats` snapshot (the same shape `liveStats` produces below)
     *   • downsampled `chartData` (~3000 pts) for raw-axes + force charts
     *   • downsampled `scatterData` (~1000 pts) for sensor-correlation card
     *   • deviceLabels and (if present at save time) the FIT / NK metas
     *  Older saves that pre-date this snapshot won't have `full` — those
     *  fall back to the legacy slim read-only viewer.  */
    full?: {
      // Loose typing on the snapshot itself — the real shape is the return
      // of the in-component `liveStats` useMemo; we cast at the consumer.
      stats: unknown;
      chartData: DataPoint[];
      scatterData: DataPoint[];
      deviceLabels: [string, string];
      fitMeta?: FitMeta;
      nkMeta?: NkMeta;
    };
  };
}

// Detect the active rowing window inside a raw recording. Generic auto-trim
// applied to every accelerometer upload — covers any non-rowing time at
// either end, including:
//   • phone pickup / putdown transients
//   • idling on the dock or erg before starting
//   • rowers winding down + leaving sensors recording for a while after
//   • sensors not being turned off promptly at the end
// Works by finding the first/last 3-second run where the moving sensor's
// 1-second RMS deviation sits in a "rowing-like" band (excludes both silence
// AND large transient spikes). Trim per side is capped at the smaller of
// 25% of the recording or 180 s, and the overall safety net rejects any
// trim that would drop more than half the data.
function detectActiveWindow(data: DataPoint[]): { t0: number; t1: number } {
  const last = data.length - 1;
  const total = last >= 0 ? data[last].time : 0;
  if (data.length < 50 || total < 20) return { t0: 0, t1: total };
  // Average sample interval (n-1 intervals across n samples).
  const dt = total / Math.max(1, data.length - 1);
  const half = Math.max(2, Math.round(0.5 / dt)); // half-window = 0.5 s → 1 s total
  // Use the moving sensor (s2 = oar / erg handle) as the activity signal —
  // it has the largest swing during real strokes. Fall back to s1 if s2 is
  // flat (e.g. NK-only sessions).
  const useS2 = data.some(d => d.s2mag > 0.05);
  const sig = data.map(d => useS2 ? d.s2mag : d.s1mag);
  // Prefix sums → exact centered sliding-window mean & variance, no double-count.
  const prefix = new Float64Array(sig.length + 1);
  const prefixSq = new Float64Array(sig.length + 1);
  for (let i = 0; i < sig.length; i++) {
    prefix[i + 1] = prefix[i] + sig[i];
    prefixSq[i + 1] = prefixSq[i] + sig[i] * sig[i];
  }
  const rms: number[] = new Array(data.length).fill(0);
  for (let i = 0; i < data.length; i++) {
    const s = Math.max(0, i - half);
    const e = Math.min(data.length, i + half + 1);
    const n = e - s;
    if (n < 2) continue;
    const mean = (prefix[e] - prefix[s]) / n;
    const variance = Math.max(0, (prefixSq[e] - prefixSq[s]) / n - mean * mean);
    rms[i] = Math.sqrt(variance);
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const p70 = sorted[Math.floor(sorted.length * 0.7)] || 0;
  if (p70 <= 0) return { t0: 0, t1: total };
  const lo = p70 * 0.3;   // excludes near-silent samples (rest at start/end)
  const hi = p70 * 4.0;   // excludes huge transient pickup spikes
  // Require ≥3 s of sustained "rowing-like" RMS to anchor start/end.
  const minRun = Math.max(15, Math.round(3 / dt));
  let firstActive = -1, run = 0;
  for (let i = 0; i < data.length; i++) {
    if (rms[i] >= lo && rms[i] <= hi) { run++; if (run >= minRun) { firstActive = i - run + 1; break; } }
    else run = 0;
  }
  let lastActive = -1; run = 0;
  for (let i = data.length - 1; i >= 0; i--) {
    if (rms[i] >= lo && rms[i] <= hi) { run++; if (run >= minRun) { lastActive = i + run - 1; break; } }
    else run = 0;
  }
  if (firstActive === -1 || lastActive === -1 || lastActive <= firstActive) return { t0: 0, t1: total };
  const detStart = data[firstActive].time;
  const detEnd = data[lastActive].time;
  // Per-side trim cap scales with recording length: short pieces (60 s erg
  // test) can only shed ~15 s per side, while long rows (60 min) can shed
  // up to 15 min of warm-up / cool-down. Hard ceiling at 180 s so we never
  // run away on weird sessions. 0.5 s outward pad so the first/last real
  // stroke never gets clipped.
  const cap = Math.min(180, total * 0.25);
  const startGap = Math.min(detStart, cap);
  const endGap   = Math.min(total - detEnd, cap);
  const t0 = Math.max(0, startGap - 0.5);
  const t1 = Math.min(total, total - endGap + 0.5);
  // Safety: never auto-trim more than half the recording overall.
  if (t1 - t0 < total * 0.5) return { t0: 0, t1: total };
  return { t0, t1 };
}

/**
 * Resolve device-truth metrics from an NK SpeedCoach export, restricted to the
 * analysis window [t0, t1]. Returns every metric the file actually populates:
 *
 *   ALWAYS  → strokeCount, avgSpm (used to override accel peak detection)
 *   GPS     → totalDistanceM, distancePerStroke, avgSpeedMs, avgPer500s
 *   OARLOCK → avgDriveTimeS, avgRecoveryTimeS, avgCatchAngleDeg, avgDriveLengthM
 *
 * NK rows may be per-stroke (one row per stroke) or per-second telemetry —
 * we detect per-stroke via totalStrokes ≈ points.length (±2). For
 * per-second files we extrapolate strokeCount from avgSpm × duration.
 *
 * GPS units (SpdCoach 2837094) populate the GPS row; full SpeedCoach Pro +
 * EmPower oarlock units populate the OARLOCK row too. The basic units leave
 * those fields null and we leave the corresponding accel-derived stats in
 * place — see consumer at the override site for the gate.
 */
function nkDeriveStats(nk: NkMeta, t0: number, t1: number): {
  strokeCount: number;
  avgSpm: number;
  totalDistanceM?: number;
  distancePerStroke?: number;
  avgSpeedMs?: number;
  avgPer500s?: number;
  avgDriveTimeS?: number;
  avgRecoveryTimeS?: number;
  avgCatchAngleDeg?: number;
  avgDriveLengthM?: number;
} | null {
  if (!nk.points.length) return null;
  const inWin = nk.points.filter(p => p.time >= t0 && p.time <= t1);
  if (inWin.length === 0) return null;
  const isPerStroke = nk.totalStrokes !== null && Math.abs(nk.totalStrokes - nk.points.length) <= 2;
  const validSpm = inWin.map(p => p.spm).filter((v): v is number => v !== null && v > 0);
  if (validSpm.length === 0) return null;
  const avgSpm = validSpm.reduce((a, b) => a + b, 0) / validSpm.length;
  const duration = Math.max(0, t1 - t0);
  const strokeCount = isPerStroke ? inWin.length : Math.round((avgSpm / 60) * duration);

  // Distance: end-minus-start of distanceM in the trimmed window. NK
  // distanceM is cumulative from session start, so a delta is the correct
  // way to scope it to the analysis window. Fall back to file totals only
  // when the analysis window covers (≥95%) of the recorded session.
  const withDist = inWin.filter(p => p.distanceM !== null && p.distanceM >= 0);
  let totalDistanceM: number | undefined;
  if (withDist.length >= 2) {
    const d0 = withDist[0].distanceM as number;
    const d1 = withDist[withDist.length - 1].distanceM as number;
    if (d1 > d0) totalDistanceM = d1 - d0;
  }
  if (totalDistanceM === undefined && nk.totalDistanceM && nk.totalDistanceM > 0) {
    const recordedDur = nk.totalElapsedS ?? 0;
    if (recordedDur > 0 && (t1 - t0) >= 0.95 * recordedDur) {
      totalDistanceM = nk.totalDistanceM;
    }
  }
  const distancePerStroke = totalDistanceM !== undefined && strokeCount > 0
    ? totalDistanceM / strokeCount : undefined;

  const validSpeed = inWin.map(p => p.speedMs).filter((v): v is number => v !== null && v > 0);
  const avgSpeedMs = validSpeed.length > 0
    ? validSpeed.reduce((a, b) => a + b, 0) / validSpeed.length : undefined;
  const avgPer500s = avgSpeedMs && avgSpeedMs > 0 ? 500 / avgSpeedMs : undefined;

  const meanOfField = (sel: (p: typeof inWin[number]) => number | null): number | undefined => {
    const arr = inWin.map(sel).filter((v): v is number => v !== null && v > 0);
    return arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : undefined;
  };

  return {
    strokeCount, avgSpm,
    totalDistanceM, distancePerStroke, avgSpeedMs, avgPer500s,
    avgDriveTimeS: meanOfField(p => p.driveTimeS),
    avgRecoveryTimeS: meanOfField(p => p.recoveryTimeS),
    avgCatchAngleDeg: meanOfField(p => p.catchAngle),
    avgDriveLengthM: meanOfField(p => p.driveLengthM),
  };
}

// ── Multi-file concatenation helpers ────────────────────────────────────────
// When the user drops several files of the SAME kind in one upload batch
// (e.g. two FIT files from a piece broken into laps, or a SpeedCoach that
// died mid-row plus a fresh one for the rest), we treat them as sequential
// pieces of one workout. Each helper sorts the inputs by best-available
// start-time signal, then concatenates the time series with a small offset
// so plotted time keeps marching forward instead of resetting per piece.

/** Concat a list of DataPoint arrays in order, offsetting time so each piece
 *  starts where the previous ended (+ 1 s gap to make the seam visible). */
function concatDataPoints(arrays: DataPoint[][]): DataPoint[] {
  const out: DataPoint[] = [];
  let offset = 0;
  for (const arr of arrays) {
    if (arr.length === 0) continue;
    const sorted = [...arr].sort((a, b) => a.time - b.time);
    const t0 = sorted[0].time;
    for (const p of sorted) out.push({ ...p, time: p.time - t0 + offset });
    offset += (sorted[sorted.length - 1].time - t0) + 1;
  }
  return out;
}

/** Merge multiple NK SpeedCoach exports into a single NkMeta. Useful when a
 *  unit died mid-row and the rower restarted it on a fresh recording. Files
 *  are sorted by filename (lexical) since the parser does not currently
 *  surface an absolute date. Times and distances stack with a 1 s gap. */
function concatNkMetas(metas: { meta: NkMeta; fileName: string }[]): NkMeta {
  if (metas.length === 1) return metas[0].meta;
  const sorted = [...metas].sort((a, b) => a.fileName.localeCompare(b.fileName));
  const mergedPoints: NkMeta["points"] = [];
  let timeOffset = 0;
  let distOffset = 0;
  for (const { meta } of sorted) {
    const pts = [...meta.points].sort((a, b) => a.time - b.time);
    if (pts.length === 0) continue;
    const t0 = pts[0].time;
    for (const p of pts) {
      mergedPoints.push({
        ...p,
        time: p.time - t0 + timeOffset,
        distanceM: p.distanceM !== null ? p.distanceM + distOffset : null,
      });
    }
    const last = pts[pts.length - 1];
    timeOffset += (last.time - t0) + 1;
    if (last.distanceM !== null && pts[0].distanceM !== null) {
      distOffset += last.distanceM - pts[0].distanceM;
    }
  }
  const sum = (sel: (m: NkMeta) => number | null) =>
    sorted.reduce((a, { meta }) => a + (sel(meta) ?? 0), 0);
  const weightedAvg = (sel: (m: NkMeta) => number | null, weight: (m: NkMeta) => number | null) => {
    let num = 0, den = 0;
    for (const { meta } of sorted) {
      const v = sel(meta); const w = weight(meta) ?? 0;
      if (v !== null && v > 0 && w > 0) { num += v * w; den += w; }
    }
    return den > 0 ? num / den : null;
  };
  return {
    totalDistanceM: sum(m => m.totalDistanceM) || null,
    totalElapsedS:  sum(m => m.totalElapsedS)  || null,
    totalStrokes:   sum(m => m.totalStrokes)   || null,
    avgSpm:         weightedAvg(m => m.avgSpm, m => m.totalElapsedS),
    avgSplit500:    weightedAvg(m => m.avgSplit500, m => m.totalElapsedS),
    points:         mergedPoints,
    hasGps:         sorted.some(({ meta }) => meta.hasGps),
    hasHeartRate:   sorted.some(({ meta }) => meta.hasHeartRate),
    hasPower:       sorted.some(({ meta }) => meta.hasPower),
    hasCatchAngle:  sorted.some(({ meta }) => meta.hasCatchAngle),
    source:         "NK SpeedCoach",
  };
}

/** Merge multiple FIT files (Garmin, Apple Watch, etc.) into a single
 *  FitMeta. Sorted by `startTime` when present (FIT always has it), else
 *  filename. Mixes outdoor + indoor pieces — sport flags become "Mixed"
 *  if they differ across files. */
function concatFitMetas(items: { meta: FitMeta; fileName: string }[]): FitMeta {
  if (items.length === 1) return items[0].meta;
  const sorted = [...items].sort((a, b) => {
    const ta = a.meta.startTime?.getTime() ?? 0;
    const tb = b.meta.startTime?.getTime() ?? 0;
    if (ta && tb && ta !== tb) return ta - tb;
    return a.fileName.localeCompare(b.fileName);
  });
  const gpx: FitMeta["gpxPoints"] = [];
  const pace: FitMeta["pacePoints"] = [];
  const hr: FitMeta["hrPoints"] = [];
  const spm: FitMeta["strokeRatePoints"] = [];
  let offset = 0;
  const offsetTimes = <T extends { time: number }>(arr: T[], add: number): T[] =>
    arr.map(p => ({ ...p, time: p.time + add }));
  for (const { meta } of sorted) {
    gpx.push(...offsetTimes(meta.gpxPoints, offset));
    pace.push(...offsetTimes(meta.pacePoints, offset));
    hr.push(...offsetTimes(meta.hrPoints, offset));
    spm.push(...offsetTimes(meta.strokeRatePoints, offset));
    offset += (meta.totalElapsedTime ?? 0) + 1;
  }
  const weightedAvg = (sel: (m: FitMeta) => number | undefined) => {
    let num = 0, den = 0;
    for (const { meta } of sorted) {
      const v = sel(meta); const w = meta.totalElapsedTime ?? 0;
      if (v && w > 0) { num += v * w; den += w; }
    }
    return den > 0 ? num / den : undefined;
  };
  const sumOpt = (sel: (m: FitMeta) => number | undefined) => {
    let total = 0; let any = false;
    for (const { meta } of sorted) { const v = sel(meta); if (v) { total += v; any = true; } }
    return any ? total : undefined;
  };
  const maxOpt = (sel: (m: FitMeta) => number | undefined) => {
    let m: number | undefined; for (const { meta } of sorted) { const v = sel(meta); if (v && (m === undefined || v > m)) m = v; }
    return m;
  };
  const sports = new Set(sorted.map(s => s.meta.sport).filter(Boolean));
  const subSports = new Set(sorted.map(s => s.meta.subSport).filter(Boolean));
  return {
    sport:           sports.size > 1 ? "Mixed" : sorted[0].meta.sport,
    subSport:        subSports.size > 1 ? "Mixed" : sorted[0].meta.subSport,
    startTime:       sorted[0].meta.startTime,
    totalDistance:   sumOpt(m => m.totalDistance),
    totalElapsedTime:sumOpt(m => m.totalElapsedTime),
    avgHeartRate:    weightedAvg(m => m.avgHeartRate),
    maxHeartRate:    maxOpt(m => m.maxHeartRate),
    avgSpeed:        weightedAvg(m => m.avgSpeed),
    avgCadence:      weightedAvg(m => m.avgCadence),
    hasHeartRate:    sorted.some(s => s.meta.hasHeartRate),
    hasGps:          sorted.some(s => s.meta.hasGps),
    hasStrokeRate:   sorted.some(s => s.meta.hasStrokeRate),
    gpxPoints:       gpx,
    pacePoints:      pace,
    hrPoints:        hr,
    strokeRatePoints:spm,
  };
}

// Quick summary for overview cards (lightweight stroke count, no full analysis).
// Prefers device-truth (NK SpeedCoach totals, then FIT cadence) when available.
function quickSummary(data: DataPoint[], nkMeta?: NkMeta, fitMeta?: FitMeta): SessionRecord["summary"] {
  if (data.length < 10 && !nkMeta && !fitMeta) return { duration: 0, strokeCount: 0, avgRate: 0 };
  // Auto-trim phone pickup/putdown noise before measuring.
  const win = data.length >= 10 ? detectActiveWindow(data) : { t0: 0, t1: 0 };
  const trimmed = data.length >= 10 ? data.filter(d => d.time >= win.t0 && d.time <= win.t1) : [];
  const totalDuration = trimmed.length > 0 ? trimmed[trimmed.length - 1].time - trimmed[0].time : 0;

  // Prefer NK device-truth (per-stroke or summary totals).
  if (nkMeta) {
    const nkDur = nkMeta.totalElapsedS && nkMeta.totalElapsedS > 0 ? nkMeta.totalElapsedS : totalDuration;
    const nkSpm = nkMeta.avgSpm && nkMeta.avgSpm > 0 ? nkMeta.avgSpm : 0;
    const nkStrokes = nkMeta.totalStrokes && nkMeta.totalStrokes > 0
      ? nkMeta.totalStrokes
      : Math.round((nkSpm / 60) * nkDur);
    if (nkStrokes > 0 && nkSpm > 0) {
      return { duration: nkDur, strokeCount: nkStrokes, avgRate: nkSpm };
    }
  }
  // FIT cadence fallback when no accelerometer data is present.
  if (fitMeta && trimmed.length < 10) {
    const dur = fitMeta.totalElapsedTime && fitMeta.totalElapsedTime > 0 ? fitMeta.totalElapsedTime : 0;
    const spm = fitMeta.avgCadence && fitMeta.avgCadence > 0 ? fitMeta.avgCadence : 0;
    if (dur > 0 && spm > 0) {
      return { duration: dur, strokeCount: Math.round((spm / 60) * dur), avgRate: spm };
    }
  }
  if (trimmed.length < 10) return { duration: 0, strokeCount: 0, avgRate: 0 };

  const mags = trimmed.map(d => d.s1mag);
  const mean = mags.reduce((a, v) => a + v, 0) / mags.length;
  const std  = Math.sqrt(mags.reduce((a, v) => a + (v - mean) ** 2, 0) / mags.length);
  const thr  = mean + 1.2 * std;
  let strokes = 0, lastT = -999;
  for (let i = 1; i < trimmed.length - 1; i++) {
    if (trimmed[i].s1mag > thr && trimmed[i].s1mag > trimmed[i-1].s1mag && trimmed[i].s1mag > trimmed[i+1].s1mag && trimmed[i].time - lastT > 1.5) {
      strokes++; lastT = trimmed[i].time;
    }
  }
  // Blend FIT cadence in when both are available — average resists peak-detector under/over-counting.
  if (fitMeta?.avgCadence && fitMeta.avgCadence > 0 && totalDuration > 0) {
    const accelSpm = strokes / (totalDuration / 60);
    const blendedSpm = (accelSpm + fitMeta.avgCadence) / 2;
    return { duration: totalDuration, strokeCount: Math.round((blendedSpm / 60) * totalDuration), avgRate: blendedSpm };
  }
  return { duration: totalDuration, strokeCount: strokes, avgRate: totalDuration > 0 ? strokes / (totalDuration / 60) : 0 };
}

/**
 * Build a `summary.full`-shaped dashboard snapshot from a LEGACY saved
 * summary (slim `series` + scalar KPIs only — no persisted full snapshot).
 *
 * Lets every past workout — even ones saved before we started persisting
 * the full snapshot — render the same full dashboard as a fresh upload.
 * Fields we can compute from the legacy series are populated with real
 * values; fields that need the raw waveform (oar pitch, feather, boat
 * sync, popup events, pieces, stroke-by-stroke pitch table, raw axes,
 * sensor correlation scatter) are filled with safe "no-data" sentinels
 * so the corresponding cards/charts naturally render "—" or stay empty
 * rather than crashing the page.
 *
 * The returned object satisfies the same shape guard the real saved
 * snapshot passes, so downstream code treats both paths identically.
 */
function synthesizeFullFromLegacy(
  sm: SessionRecord["summary"],
  boatConfig: BoatConfig,
): NonNullable<SessionRecord["summary"]["full"]> {
  const series = sm.series!;
  const duration = sm.duration || 0;

  const sumSeg = (segs: Array<{ start: number; end: number }>) =>
    segs.reduce((acc, s) => acc + Math.max(0, s.end - s.start), 0);
  const totalRestTime  = sumSeg(series.rest);
  const totalDrillTime = sumSeg(series.drill);
  const totalActiveTime = Math.max(0, duration - totalRestTime - totalDrillTime);

  // Arc-CV from the series (per-stroke catch/finish angles).
  const arcVals = series.angles.map(a => a.arcDeg).filter(v => v > 0);
  const arcMean = arcVals.length > 0 ? arcVals.reduce((a, b) => a + b, 0) / arcVals.length : 0;
  const arcStd  = arcVals.length > 1
    ? Math.sqrt(arcVals.reduce((a, b) => a + (b - arcMean) ** 2, 0) / arcVals.length)
    : 0;
  const arcCVPct = arcMean > 0 ? (arcStd / arcMean) * 100 : 0;

  // Synthesize per-stroke records by zipping the parallel series arrays.
  // The slim summary stores spm/force/symmetry indexed by stroke; angles
  // is filtered to strokes with `arcDeg > 0`, so we look it up by time.
  const angleByTime = new Map<number, typeof series.angles[number]>();
  for (const a of series.angles) angleByTime.set(Math.round(a.time * 100), a);
  const findAngle = (t: number) => {
    const k = Math.round(t * 100);
    if (angleByTime.has(k)) return angleByTime.get(k)!;
    let best: typeof series.angles[number] | undefined; let bestDt = Infinity;
    for (const a of series.angles) {
      const dt = Math.abs(a.time - t);
      if (dt < bestDt) { bestDt = dt; best = a; }
    }
    return bestDt < 1 ? best : undefined;
  };
  const strokes = series.spm.map((sp, i) => {
    const f = series.force[i];
    const sy = series.symmetry[i];
    const a = findAngle(sp.time);
    const next = series.spm[i + 1];
    const dur = next ? Math.max(0, next.time - sp.time) : 0;
    return {
      strokeNumber: i + 1,
      time: sp.time,
      duration: dur,
      instantSpm: sp.instantSpm,
      peakForce: f?.force ?? 0,
      symmetry: sy?.symmetry ?? 0,
      catchAngle: a?.catchAngle ?? 0,
      finishAngle: a?.finishAngle ?? 0,
      arcDeg: a?.arcDeg ?? 0,
      // Raw-waveform-dependent fields — filled with no-data sentinels.
      catchIndex: -1,
      finishIndex: -1,
      catchHeightDeg: 0,
      finishHeightDeg: 0,
      tapDownDeg: 0,
      featherDeg: -1,
      position: 0,
    };
  });

  // SPM band histogram — MUST match the live `spmDistribution` contract
  // (band/count/pct/isTarget) so the Stroke Rate Distribution chart's
  // dataKey="band" axis and tooltip pct labels render correctly.
  const SPM_BANDS = [
    { band: "< 16",  min: 0,  max: 16 },
    { band: "16–18", min: 16, max: 18 },
    { band: "18–20", min: 18, max: 20 },
    { band: "20–22", min: 20, max: 22 },
    { band: "22–24", min: 22, max: 24 },
    { band: "24–26", min: 24, max: 26 },
    { band: "> 26",  min: 26, max: 999 },
  ];
  const spmVals = series.spm.map(p => p.instantSpm).filter(v => v > 0 && v < 60);
  const spmDistribution = SPM_BANDS.map(b => {
    const count = spmVals.filter(v => v >= b.min && v < b.max).length;
    return {
      band: b.band,
      count,
      pct: spmVals.length > 0 ? Math.round((count / spmVals.length) * 100) : 0,
      isTarget: b.band === "18–20" || b.band === "20–22",
    };
  });
  const bucketSpm = series.spm.map(p => ({ time: p.time, spm: p.instantSpm }));

  const inboardM = boatConfig?.inboardCm ? boatConfig.inboardCm / 100 : 0.88;

  const stats = {
    // Real values from legacy summary
    duration,
    totalActiveTime,
    totalRestTime,
    totalDrillTime,
    strokeCount: sm.strokeCount ?? series.spm.length,
    strokeCountSource: "estimated" as const,
    avgStrokeRate: sm.avgRate ?? 0,
    avgSymmetry: sm.symmetryScore ?? 0,
    symmetryScore: sm.symmetryScore,
    symmetryMeasurable: sm.symmetryMeasurable ?? (sm.symmetryScore !== undefined),
    spmCV: sm.spmCV ?? 0,
    forceCV: sm.forceCV ?? 0,
    forceTrendPct: sm.forceTrendPct ?? 0,
    symTrendPct: 0,
    popupCount: sm.popupCount ?? 0,
    avgArcDeg: sm.avgArcDeg ?? arcMean,
    avgStrokeLength: sm.avgStrokeLength ?? 0,
    avgBladeArcM: 0,
    outboardM: 0,
    avgCatchAngle: sm.avgCatchAngle ?? 0,
    avgFinishAngle: sm.avgFinishAngle ?? 0,
    avgPeakForce: sm.avgPeakForce ?? 0,
    catchAngleFromDevice: false,
    arcCVPct,
    inboardM,
    insights: sm.insights ?? [],
    // Series → chart-ready arrays
    spmData: series.spm,
    forceByStroke: series.force,
    symByStroke: series.symmetry,
    restSegments: series.rest,
    drillSegments: series.drill,
    strokes,
    spmDistribution,
    bucketSpm,
    // Raw-waveform-only sections — empty/zero so cards show "—" or hide.
    phases: [],
    popupEvents: [],
    deviationGroups: [],
    steadyPct: 0,
    steadyStrokeCount: 0,
    // Oar pitch / feather — needs raw oar signal, not in legacy summary.
    oarHeightValid: false,
    avgCatchHeightDeg: 0,
    avgFinishHeightDeg: 0,
    avgTapDownDeg: 0,
    avgFeatherDeg: 0,
    heightCVPct: 0,
    featherCVPct: 0,
    // Drive / recovery timing — needs per-sample catch/finish indices.
    avgDriveSec: 0,
    avgRecoverySec: 0,
    driveRecoveryRatio: 0,
    driveRecoveryFromDevice: false,
    // Drive duty cycle, force flatness, feather/square sequencing — these
    // depend on the raw waveform, so legacy snapshots fall back to whatever
    // the slim summary persisted (or 0/false sentinels when missing).
    avgTapDownTimeS: sm.avgTapDownTimeS ?? 0,
    tapDownTimeStrokeCount: sm.tapDownTimeStrokeCount ?? (sm.avgTapDownTimeS ? 3 : 0),
    avgDrivePct: sm.avgDrivePct ?? 0,
    avgForceFlatness: sm.avgForceFlatness ?? 0,
    // Carry the stroke count from the slim summary so historical sessions
    // still display the Force Flatness tile (UI gates on count ≥ 3). When a
    // legacy snapshot didn't persist a count but did persist an average we
    // synthesise a "3" so the tile renders the persisted value.
    flatnessStrokeCount: sm.flatnessStrokeCount ?? (sm.avgForceFlatness ? 3 : 0),
    avgFeatherLagS: sm.avgFeatherLagS ?? 0,
    avgSquareLeadS: sm.avgSquareLeadS ?? 0,
    sequencingValid: sm.sequencingValid ?? false,
    // Boat run / sync — needs both raw boat and oar waveforms.
    boatSyncValid: false,
    avgBoatSyncR: 0,
    avgCatchImpact: 0,
    avgRecoveryCV: 0,
  };

  return {
    stats,
    // No raw waveform → raw-axes chart and sensor-correlation scatter
    // render empty. (Both already guard internally against empty data.)
    chartData: [],
    scatterData: [],
    deviceLabels: ["Sensor 1", "Sensor 2"],
  };
}

// ─── Component ───────────────────────────────────────────────────────────────

export default function Analyzer() {
  const [isDragging, setIsDragging]           = useState(false);
  // Files queued in the upload dropzone awaiting the user clicking
  // "Upload & analyze". Each entry caches its classified kind so we can render
  // a coloured badge without re-sniffing the file.
  const [stagedFiles, setStagedFiles]         = useState<{ file: File; kind: "excel" | "nk-csv" | "fit" | "unknown" }[]>([]);
  const [isStaging, setIsStaging]             = useState(false);
  const [isProcessingStaged, setIsProcessingStaged] = useState(false);
  const [sessions, setSessions]               = useState<SessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [boatConfig, setBoatConfig]           = useState<BoatConfig>(() => loadLastBoatConfig(DEFAULT_BOAT_CONFIG) ?? DEFAULT_BOAT_CONFIG);
  const [boatPresets, setBoatPresets]         = useState<BoatPreset[]>(() => listBoatPresets());
  const [selectedPresetName, setSelectedPresetName] = useState("");
  // Controlled disclosure for the advanced mounting section — initialised once from the
  // hydrated config so subsequent rerenders never override the user's expand/collapse choice.
  const [mountingOpen, setMountingOpen]       = useState<boolean>(() => {
    const c = loadLastBoatConfig(DEFAULT_BOAT_CONFIG) ?? DEFAULT_BOAT_CONFIG;
    return c.sensorForeAft !== "stern-rigger"
      || c.sensorLateral !== "center-lat"
      || (c.sensorSeat ?? 1) !== 1;
  });
  const [workoutDescription, setWorkoutDescription] = useState<string>("");
  const [uploadVisibility, setUploadVisibility] = useState<"private" | "team">("private");
  const [activeTab, setActiveTab]             = useState<"upload" | "trends" | "past" | "team" | "live" | "admin" | "profile">("upload");
  const [teamSubTab, setTeamSubTab]           = useState<"members" | "rows" | "coach">("members");
  // Symmetry time-window filter (MM:SS strings, empty = full session)
  const [symWindowStart, setSymWindowStart]   = useState("");
  const [symWindowEnd, setSymWindowEnd]       = useState("");
  // Global analysis window — when set, ALL stats & charts are restricted to this slice.
  const [analysisStart, setAnalysisStart]     = useState("");
  const [analysisEnd, setAnalysisEnd]         = useState("");
  // Per-piece targets the athlete entered for THIS workout. Keyed by piece number
  // (1-based, matching `phases[].pieceNumber`). When a target is provided, the
  // piece's rate/arc consistency is reported as RMS deviation from that target
  // (an absolute "did you hit what you planned?" metric) instead of CV around
  // the piece mean (a relative "was the rhythm steady?" metric).
  const [pieceTargets, setPieceTargets] = useState<Record<number, { targetRate?: number; targetArc?: number }>>({});
  const { toast }                             = useToast();
  const { theme, setTheme }                   = useTheme();
  const [, setLocation]                       = useLocation();

  // ── Account state ─────────────────────────────────────────────────────────
  const { isSignedIn, user: clerkUser }       = useUser();
  const queryClient                           = useQueryClient();
  const [accountUser, setAccountUser]         = useState<ApiUser | null>(null);
  const [savedIds, setSavedIds]               = useState<Set<string>>(new Set());
  const [sessionVisibility, setSessionVisibility] = useState<Map<string, "private" | "team">>(new Map());
  // Tracks which team each saved session is scoped to (null = no team). Lets multi-team
  // users re-assign a past workout to a different team without re-uploading.
  const [sessionTeamMap, setSessionTeamMap] = useState<Map<string, string | null>>(new Map());
  const [teamInfo, setTeamInfo]               = useState<ApiTeamInfo | null>(null);
  const [allTeams, setAllTeams]               = useState<ApiTeamSummary[]>([]);
  const [teamSessions, setTeamSessions]       = useState<ApiSession[]>([]);

  // Stable ref so handleFileUpload (defined before saveSessionToAccount) can call it
  const saveSessionRef = useRef<((s: SessionRecord, v?: "private" | "team") => Promise<void>) | null>(null);

  // Derived: which boat class info is selected
  const activeBCInfo = BOAT_CLASSES.find(b => b.value === boatConfig.boatClass)!;
  const isScullOnly  = !!activeBCInfo.forcedSide;

  const updateBoatClass = (cls: BoatClass) => {
    const info = BOAT_CLASSES.find(b => b.value === cls)!;
    setBoatConfig(prev => ({
      ...prev,
      boatClass: cls,
      // clamp seat to new max
      seatNumber: Math.min(prev.seatNumber, info.seats),
      // force sculling if single/double/quad
      side: info.forcedSide ?? (prev.side === "sculling" ? "port" : prev.side),
      scullingOar: info.forcedSide === "sculling" ? (prev.scullingOar ?? "port") : prev.scullingOar,
      // clamp the boat-accelerometer seat to the new max
      sensorSeat: Math.min(prev.sensorSeat ?? 1, info.seats),
      // drop oar-sensor entries that no longer exist in the new class
      oarSensors: (prev.oarSensors ?? [])
        .filter(o => o.seat >= 1 && o.seat <= info.seats)
        .sort((a, b) => a.seat - b.seat),
    }));
  };

  // Parse an Excel/XLS accelerometer file into a SessionRecord skeleton.
  // Returns null with a toast on failure.
  const readExcelFile = useCallback((file: File): Promise<{ data: DataPoint[]; deviceLabels: [string, string] } | null> => {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = (evt) => {
        try {
          const bstr = evt.target?.result;
          const wb = XLSX.read(bstr, { type: "binary" });
          const wsname = wb.SheetNames[0];
          const ws = wb.Sheets[wsname];
          const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 });
          if (raw.length < 2) { resolve(null); return; }
          const headers = (raw[0] as string[]).map(h => String(h ?? "").trim());
          let deviceColIdx = headers.findIndex(h => /devicename|device/i.test(h));
          // Headerless interleaved fallback: when row 0 has no real headers but the data
          // rows are [timestamp, deviceName, deviceId, ax, ay, az, ...], device names live
          // in column 1 of the data block.
          if (deviceColIdx === -1) {
            const nonEmpty = headers.filter(h => h !== "").length;
            const probe = raw[1] as unknown[] | undefined;
            if (nonEmpty <= 1 && probe && typeof probe[0] === "string" && typeof probe[1] === "string" && typeof probe[2] === "number") {
              deviceColIdx = 1;
            }
          }
          let detectedLabels: [string, string] = ["Sensor 1", "Sensor 2"];
          if (deviceColIdx !== -1) {
            const rows = raw.slice(1) as unknown[][];
            const names = [...new Set(rows.map(r => String(r[deviceColIdx] ?? "").trim()))]
              .filter(Boolean)
              .filter(n => !/^devicename$/i.test(n));
            // s1 = "boat" channel (stable reference). On an erg the SEAT plays that role.
            // s2 = "oar" channel (moving end). On an erg the HANDLE plays that role.
            const d1 = names.find(n => /boat|stroke.?coach|speedcoach|\bNK\b|seat/i.test(n))
              ?? names[0] ?? "Sensor 1";
            const d2 = names.find(n => n !== d1 && /oar|handle/i.test(n))
              ?? names.find(n => n !== d1)
              ?? "Sensor 2";
            detectedLabels = [d1, d2];
          }
          const parsed = parseSheet(raw as unknown[][]);
          if (parsed.length === 0) { resolve(null); return; }
          resolve({ data: parsed, deviceLabels: detectedLabels });
        } catch (err) {
          console.error(err);
          resolve(null);
        }
      };
      reader.readAsBinaryString(file);
    });
  }, []);

  // Classify a dropped file by extension + lightweight content sniff for ambiguous .csv.
  type FileKind = "excel" | "fit" | "nk-csv" | "unknown";
  const classifyFile = useCallback(async (file: File): Promise<FileKind> => {
    const name = file.name.toLowerCase();
    if (name.endsWith(".fit")) return "fit";
    if (name.endsWith(".xlsx") || name.endsWith(".xls")) return "excel";
    if (name.endsWith(".csv")) {
      try {
        const head = await file.slice(0, 4000).text();
        if (looksLikeNkCsv(head)) return "nk-csv";
      } catch { /* fall through */ }
      // Assume any other CSV is an accelerometer export — XLSX can read it.
      return "excel";
    }
    return "unknown";
  }, []);

  // Process one or many files immediately — classify, then either batch-process
  // each as its own session or merge them into one richer session. Used both by
  // the legacy "Attach Garmin" inline picker and by the staged-upload flow.
  const processFiles = useCallback(async (fileList: File[]) => {
    if (fileList.length === 0) return;

    // Classify everything first so we can split single vs merge behaviour.
    const classified = await Promise.all(
      fileList.map(async (f) => ({ file: f, kind: await classifyFile(f) })),
    );
    const unknowns = classified.filter(c => c.kind === "unknown");
    if (unknowns.length > 0) {
      toast({
        title: "Unsupported file",
        description: `${unknowns.map(u => u.file.name).join(", ")} — supported types: .xlsx, .xls, .csv, .fit`,
        variant: "destructive",
      });
      return;
    }

    const excels = classified.filter(c => c.kind === "excel").map(c => c.file);
    const nkCsvs = classified.filter(c => c.kind === "nk-csv").map(c => c.file);
    const fits   = classified.filter(c => c.kind === "fit").map(c => c.file);

    // Single file → just process it directly with no merge overhead.
    if (classified.length === 1) {
      await processSingleFile(classified[0].file, classified[0].kind);
      return;
    }

    // ── Merge mode (always, when ≥2 files staged together) ────────────────
    // The user explicitly grouped these in one upload, so we treat the whole
    // batch as a single workout — even with multiple of the same kind
    // (e.g. a SpeedCoach that died mid-row + a fresh restart, or two FIT
    // pieces from a broken-up session). Files of the same kind are
    // concatenated as sequential pieces by the concat* helpers; files of
    // different kinds attach as nkMeta / fitMeta on the same session.
    let excelParsedList: { data: DataPoint[]; deviceLabels: [string, string]; fileName: string }[] = [];
    let nkParsedList: { meta: NkMeta; fileName: string }[] = [];
    let fitParsedList: { meta: FitMeta; data: DataPoint[]; deviceLabels: [string, string]; fileName: string }[] = [];

    try {
      for (const f of excels) {
        const r = await readExcelFile(f);
        if (!r) {
          toast({ title: "Error", description: `Could not parse ${f.name}`, variant: "destructive" });
          return;
        }
        excelParsedList.push({ ...r, fileName: f.name });
      }
      for (const f of nkCsvs) nkParsedList.push(await parseNkCsvFile(f));
      for (const f of fits)   fitParsedList.push(await parseFitFile(f));
    } catch (err) {
      console.error(err);
      toast({ title: "Error parsing one of the files", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
      return;
    }

    // Build the concatenated non-primary metas first so downstream display
    // and analysis see one unified series regardless of how many files
    // contributed to it.
    const fitMeta: FitMeta | undefined = fitParsedList.length > 0
      ? concatFitMetas(fitParsedList.map(f => ({ meta: f.meta, fileName: f.fileName })))
      : undefined;
    const nkMeta: NkMeta | undefined = nkParsedList.length > 0
      ? concatNkMetas(nkParsedList.map(n => ({ meta: n.meta, fileName: n.fileName })))
      : undefined;

    // Pick primary raw-waveform series by priority excel > nk > fit. Same-
    // kind files are concatenated end-to-end with a 1 s gap so the analyzer
    // sees one continuous workout. Excel wins because only it carries the
    // raw accelerometer signal needed for symmetry, force, oar angles, etc.
    let primaryData: DataPoint[] = [];
    let deviceLabels: [string, string] = ["Sensor 1", "Sensor 2"];
    let fileName = "";
    if (excelParsedList.length > 0) {
      // Sort by filename so piece order is deterministic regardless of how
      // the user dragged the files in (Excel has no embedded start time,
      // so filename is our best chronology signal — e.g. piece1.xlsx,
      // piece2.xlsx). Same heuristic NK uses below.
      const sortedExcels = [...excelParsedList].sort((a, b) => a.fileName.localeCompare(b.fileName));
      primaryData = concatDataPoints(sortedExcels.map(e => e.data));
      deviceLabels = sortedExcels[0].deviceLabels;
      fileName = sortedExcels.length === 1
        ? sortedExcels[0].fileName
        : `${sortedExcels[0].fileName} + ${sortedExcels.length - 1} more`;
    } else if (nkMeta) {
      // Build the raw-waveform stand-in from concatenated NK points.
      primaryData = nkMeta.points.map(p => ({
        time: p.time,
        s1x: p.speedMs ?? 0, s1y: 0, s1z: 0,
        s2x: (p.spm ?? 0) / 10, s2y: (p.heartRate ?? 0) / 100, s2z: 0,
        s1mag: p.speedMs ?? 0,
        s2mag: (p.spm ?? 0) / 10,
      }));
      deviceLabels = ["NK GPS", "NK Stroke"];
      fileName = nkParsedList.length === 1
        ? nkParsedList[0].fileName
        : `${nkParsedList[0].fileName} + ${nkParsedList.length - 1} more`;
    } else if (fitParsedList.length > 0) {
      primaryData = concatDataPoints(fitParsedList.map(f => f.data));
      deviceLabels = fitParsedList[0].deviceLabels;
      fileName = fitParsedList.length === 1
        ? fitParsedList[0].fileName
        : `${fitParsedList[0].fileName} + ${fitParsedList.length - 1} more`;
    }

    if (primaryData.length === 0) {
      toast({ title: "Error", description: "No usable data found in the dropped files.", variant: "destructive" });
      return;
    }

    const newSession: SessionRecord = {
      id: crypto.randomUUID(),
      fileName,
      description: workoutDescription.trim(),
      data: primaryData,
      deviceLabels,
      boatConfig: { ...boatConfig },
      fitMeta,
      nkMeta,
      summary: quickSummary(primaryData, nkMeta, fitMeta),
    };
    setSessions(prev => [...prev, newSession]);
    setActiveSessionId(newSession.id);
    setWorkoutDescription("");
    // Build a human description showing piece counts per kind when several
    // files of the same kind were stitched together.
    const part = (n: number, singular: string) => n === 0 ? null : n === 1 ? singular : `${n}× ${singular}`;
    const sources = [
      part(excelParsedList.length, "Accelerometer"),
      part(nkParsedList.length,    "NK SpeedCoach"),
      part(fitParsedList.length,   "Garmin/FIT"),
    ].filter(Boolean).join(" + ");
    const totalFiles = excelParsedList.length + nkParsedList.length + fitParsedList.length;
    toast({
      title: `${totalFiles} files merged into one workout`,
      description: sources,
    });
    if (isSignedIn) {
      saveSessionRef.current?.(newSession, uploadVisibility).catch(() => {});
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast, workoutDescription, boatConfig, isSignedIn, uploadVisibility, classifyFile, readExcelFile]);

  // Process a single file as its own SessionRecord — used in batch mode.
  const processSingleFile = useCallback(async (file: File, kind: "excel" | "fit" | "nk-csv" | "unknown") => {
    if (kind === "fit") {
      try {
        const result = await parseFitFile(file);
        if (result.data.length === 0) {
          toast({ title: "Error", description: "FIT file contained no record data.", variant: "destructive" });
          return;
        }
        const newSession: SessionRecord = {
          id: crypto.randomUUID(),
          fileName: result.fileName,
          description: workoutDescription.trim(),
          data: result.data,
          deviceLabels: result.deviceLabels,
          boatConfig: { ...boatConfig },
          fitMeta: result.meta,
          summary: quickSummary(result.data, undefined, result.meta),
        };
        setSessions(prev => [...prev, newSession]);
        setActiveSessionId(newSession.id);
        setWorkoutDescription("");
        toast({ title: "FIT file imported", description: result.fileName });
        if (isSignedIn) saveSessionRef.current?.(newSession, uploadVisibility).catch(() => {});
      } catch (err) {
        console.error(err);
        toast({ title: "Error", description: "Could not parse FIT file.", variant: "destructive" });
      }
      return;
    }

    if (kind === "nk-csv") {
      try {
        const r = await parseNkCsvFile(file);
        const data: DataPoint[] = r.meta.points.map(p => ({
          time: p.time,
          s1x: p.speedMs ?? 0, s1y: 0, s1z: 0,
          s2x: (p.spm ?? 0) / 10, s2y: (p.heartRate ?? 0) / 100, s2z: 0,
          s1mag: p.speedMs ?? 0,
          s2mag: (p.spm ?? 0) / 10,
        }));
        const newSession: SessionRecord = {
          id: crypto.randomUUID(),
          fileName: r.fileName,
          description: workoutDescription.trim(),
          data,
          deviceLabels: ["NK GPS", "NK Stroke"],
          boatConfig: { ...boatConfig },
          nkMeta: r.meta,
          summary: quickSummary(data, r.meta),
        };
        setSessions(prev => [...prev, newSession]);
        setActiveSessionId(newSession.id);
        setWorkoutDescription("");
        toast({ title: "NK SpeedCoach file imported", description: r.fileName });
        if (isSignedIn) saveSessionRef.current?.(newSession, uploadVisibility).catch(() => {});
      } catch (err) {
        console.error(err);
        toast({ title: "Error", description: err instanceof Error ? err.message : "Could not parse NK CSV.", variant: "destructive" });
      }
      return;
    }

    // Excel / generic CSV
    const r = await readExcelFile(file);
    if (!r) {
      toast({ title: "Error", description: `Could not parse ${file.name}. Check column names.`, variant: "destructive" });
      return;
    }
    const newSession: SessionRecord = {
      id: crypto.randomUUID(),
      fileName: file.name,
      description: workoutDescription.trim(),
      data: r.data,
      deviceLabels: r.deviceLabels,
      boatConfig: { ...boatConfig },
      summary: quickSummary(r.data),
    };
    setSessions(prev => [...prev, newSession]);
    setActiveSessionId(newSession.id);
    setWorkoutDescription("");
    toast({ title: "Session loaded", description: newSession.fileName });
    if (isSignedIn) saveSessionRef.current?.(newSession, uploadVisibility).catch(() => {});
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toast, workoutDescription, boatConfig, isSignedIn, uploadVisibility, readExcelFile]);

  // ── Upload staging ────────────────────────────────────────────────────────
  // The dropzone collects files into `stagedFiles` instead of processing them
  // immediately. The user keeps adding files (xlsx + NK csv + FIT for the same
  // session) and clicks "Upload & analyze" to kick off `processFiles`. Dedupe
  // by name+size so re-dropping the same file is idempotent.
  const stageFiles = useCallback(async (incoming: File[]) => {
    if (incoming.length === 0) return;
    setIsStaging(true);
    try {
      const classified = await Promise.all(
        incoming.map(async (f) => ({ file: f, kind: await classifyFile(f) as ("excel"|"nk-csv"|"fit"|"unknown") })),
      );
      setStagedFiles(prev => {
        const seen = new Set(prev.map(p => `${p.file.name}::${p.file.size}`));
        const merged = [...prev];
        for (const c of classified) {
          const key = `${c.file.name}::${c.file.size}`;
          if (!seen.has(key)) {
            merged.push(c);
            seen.add(key);
          }
        }
        return merged;
      });
    } finally {
      setIsStaging(false);
    }
  }, [classifyFile]);

  const handleFileUpload = useCallback(async (e: React.ChangeEvent<HTMLInputElement> | React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    let fileList: File[] = [];
    if ("dataTransfer" in e) {
      if (e.dataTransfer.files?.length > 0) fileList = Array.from(e.dataTransfer.files);
    } else if ("target" in e && (e.target as HTMLInputElement).files?.length) {
      fileList = Array.from((e.target as HTMLInputElement).files as FileList);
      (e.target as HTMLInputElement).value = "";
    }
    await stageFiles(fileList);
  }, [stageFiles]);

  // Legacy direct-process handler retained for in-session pickers (e.g. the
  // "Attach Garmin" button on an existing session card) where staging would
  // just add friction.
  const handleFileUploadDirect = useCallback(async (e: React.ChangeEvent<HTMLInputElement> | React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    let fileList: File[] = [];
    if ("dataTransfer" in e) {
      if (e.dataTransfer.files?.length > 0) fileList = Array.from(e.dataTransfer.files);
    } else if ("target" in e && (e.target as HTMLInputElement).files?.length) {
      fileList = Array.from((e.target as HTMLInputElement).files as FileList);
      (e.target as HTMLInputElement).value = "";
    }
    await processFiles(fileList);
  }, [processFiles]);

  const removeStagedFile = useCallback((idx: number) => {
    setStagedFiles(prev => prev.filter((_, i) => i !== idx));
  }, []);

  const clearStagedFiles = useCallback(() => setStagedFiles([]), []);

  const processStagedFiles = useCallback(async () => {
    if (stagedFiles.length === 0) return;
    setIsProcessingStaged(true);
    try {
      await processFiles(stagedFiles.map(s => s.file));
      setStagedFiles([]);
    } finally {
      setIsProcessingStaged(false);
    }
  }, [stagedFiles, processFiles]);

  // ── Derive active session ─────────────────────────────────────────────────

  const activeSession = useMemo(() =>
    sessions.find(s => s.id === activeSessionId) ?? null,
  [sessions, activeSessionId]);

  const rawData       = activeSession?.data ?? null;
  const fileName      = activeSession?.fileName ?? null;
  // Saved full-dashboard snapshot — populated only on past workouts that
  // were saved after we started persisting the full snapshot. Drives the
  // fall-throughs for stats / chartData / scatterData / fit + nk metas
  // below, so the past-workout viewer renders the SAME dashboard as live.
  const rawSavedFull  = activeSession?.summary?.full;
  // Runtime shape guard — the persisted snapshot was JSON-round-tripped
  // and could be from an older client, hand-edited, or partially written.
  // The dashboard render dereferences ~50 deep fields on `stats`; if the
  // shape is wrong we'd crash the page. We accept the snapshot only when
  // all top-level fields the dashboard depends on are present and of the
  // right kind. Anything else (including older saves that pre-date the
  // full-snapshot feature) is synthesized from the legacy `series` +
  // scalar fields below so EVERY past workout still renders the full
  // dashboard — cards we can't populate from legacy data simply show "—".
  const savedFull = useMemo(() => {
    if (rawSavedFull) {
      const s = rawSavedFull.stats as Record<string, unknown> | null | undefined;
      if (s && typeof s === "object") {
        const required = [
          "duration", "strokeCount", "avgStrokeRate", "strokes",
          "spmData", "forceByStroke", "symByStroke", "restSegments",
          "drillSegments", "phases", "insights",
        ] as const;
        const allPresent = required.every(k => k in s);
        const arraysOk = Array.isArray(rawSavedFull.chartData) && Array.isArray(rawSavedFull.scatterData);
        if (allPresent && arraysOk) return rawSavedFull;
      }
    }
    // Legacy fallback: synthesize a full-snapshot from the slim summary
    // (series + scalar KPIs). Only applies to account-loaded past
    // workouts with no raw data but with `series` populated.
    if (!activeSession || !activeSession.fromAccount || activeSession.data.length > 0) return undefined;
    const sm = activeSession.summary;
    if (!sm.series) return undefined;
    return synthesizeFullFromLegacy(sm, activeSession.boatConfig);
  }, [rawSavedFull, activeSession]);
  // Past sessions loaded from the account get a placeholder ["Sensor 1",
  // "Sensor 2"] in syncAccount (raw waveform was never persisted, so we
  // can't re-derive labels). When viewing one, prefer the snapshot's
  // labels so the dashboard legends/cards show the ORIGINAL sensor names.
  const deviceLabels  = (savedFull?.deviceLabels && activeSession?.fromAccount && (activeSession?.data?.length ?? 0) === 0)
    ? savedFull.deviceLabels
    : (activeSession?.deviceLabels
        ?? savedFull?.deviceLabels
        ?? (["Sensor 1", "Sensor 2"] as [string, string]));
  // Effective FIT / NK metas — prefer freshly-attached on the active
  // session, fall back to the saved snapshot when viewing a past workout.
  const effectiveFitMeta = activeSession?.fitMeta ?? savedFull?.fitMeta;
  const effectiveNkMeta  = activeSession?.nkMeta  ?? savedFull?.nkMeta;

  // Parse "MM:SS" or "SS" → seconds. Returns null when input is blank/invalid.
  const parseTimeStr = (s: string): number | null => {
    if (!s.trim()) return null;
    const parts = s.trim().split(":");
    if (parts.length === 2) {
      const m = parseInt(parts[0], 10), sec = parseFloat(parts[1]);
      if (isNaN(m) || isNaN(sec)) return null;
      return m * 60 + sec;
    }
    const sec = parseFloat(s);
    return isNaN(sec) ? null : sec;
  };

  // Resolve the effective analysis window AND apply it in one pass. Manual
  // analysisStart/End always wins; otherwise we auto-trim phone pickup/putdown
  // noise from each end. Time is re-based so the window starts at t=0.
  //
  // `appliedT0` / `appliedT1` always reflect what was *actually* applied (in
  // raw-timeline coords), so downstream code that needs to map back to
  // absolute time (e.g. NK override) never sees a stale trim that was
  // rejected by the <10-sample safety check.
  const trimResult = useMemo<{
    data: DataPoint[]; appliedT0: number; appliedT1: number; auto: boolean;
  }>(() => {
    if (!rawData || rawData.length === 0) {
      return { data: rawData ?? [], appliedT0: 0, appliedT1: 0, auto: false };
    }
    const total = rawData[rawData.length - 1].time;
    const startSec = parseTimeStr(analysisStart);
    const endSec   = parseTimeStr(analysisEnd);
    const manual = startSec !== null || endSec !== null;
    let t0: number, t1: number;
    if (manual) {
      t0 = Math.max(0, startSec ?? 0);
      t1 = Math.min(total, endSec ?? total);
    } else {
      const det = detectActiveWindow(rawData);
      t0 = det.t0; t1 = det.t1;
    }
    // No-op fast paths.
    if (t1 <= t0 || (t0 <= 0 && t1 >= total)) {
      return { data: rawData, appliedT0: 0, appliedT1: total, auto: !manual };
    }
    const sliced = rawData.filter(d => d.time >= t0 && d.time <= t1);
    if (sliced.length < 10) {
      // Trim was rejected — report the un-trimmed bounds so consumers stay in sync.
      return { data: rawData, appliedT0: 0, appliedT1: total, auto: !manual };
    }
    return {
      data: sliced.map(d => ({ ...d, time: d.time - t0 })),
      appliedT0: t0, appliedT1: t1, auto: !manual,
    };
  }, [rawData, analysisStart, analysisEnd]);

  const data = trimResult.data;

  // Wall-clock anchor for charts: prefer the session's recorded start time, fall back to upload time.
  // Shifted by the effective applied trim offset so chart x-axis values stay accurate.
  const sessionStartMs = useMemo(() => {
    const createdAt = activeSession?.createdAt;
    if (!createdAt) return null;
    const parsed = Date.parse(createdAt);
    if (isNaN(parsed)) return null;
    return parsed + trimResult.appliedT0 * 1000;
  }, [activeSession?.createdAt, trimResult.appliedT0]);

  const formatClockTime = (t: number): string => {
    if (sessionStartMs === null) return formatTime(t);
    const d = new Date(sessionStartMs + t * 1000);
    return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit", second: "2-digit" });
  };

  const analysisWindowActive = useMemo(() => {
    if (!rawData || rawData.length === 0) return false;
    const startSec = parseTimeStr(analysisStart);
    const endSec   = parseTimeStr(analysisEnd);
    return startSec !== null || endSec !== null;
  }, [rawData, analysisStart, analysisEnd]);

  // ── Analysis ──────────────────────────────────────────────────────────────

  const liveStats = useMemo(() => {
    if (!data || data.length < 10) return null;

    const totalDuration = data[data.length - 1].time;
    const sampleRate    = data.length / totalDuration; // Hz

    // Smooth with ~0.3 s window
    const win = Math.max(3, Math.round(sampleRate * 0.3));
    const smoothed = data.map((d, i, arr) => {
      const s = Math.max(0, i - Math.floor(win/2));
      const e = Math.min(arr.length, i + Math.floor(win/2) + 1);
      const sl = arr.slice(s, e);
      const s1a = sl.reduce((a, v) => a + v.s1mag, 0) / sl.length;
      const s2a = sl.reduce((a, v) => a + v.s2mag, 0) / sl.length;
      return { ...d, s1magAvg: s1a, s2magAvg: s2a, combinedAvg: (s1a + s2a) / 2 };
    });

    // ── Rest + Drill detection (3 s rolling window, two thresholds) ──
    //
    // Only the BOAT sensor (s1 = stroke coach / hull accelerometer) determines rest.
    // When the boat is still, it's rest regardless of what the oar/person sensor shows.
    // Motion on s2 during rest = rower body movement or tidal/current drift.
    //
    // Reference level: 70th-percentile of s1 across the full session.
    // Using the 70th pct (rather than the median) means sessions with long rest periods
    // don't drag the threshold down and make rest harder to detect.
    //
    // REST  = boat sensor local avg < REST_FACTOR  × reference   (boat stopped)
    // DRILL = boat sensor local avg < DRILL_FACTOR × reference   (light paddle / warm-down)
    // ACTIVE = rowing
    const actWin   = Math.max(5, Math.round(sampleRate * 3));
    const s1Sorted = [...smoothed.map(d => d.s1magAvg)].sort((a, b) => a - b);
    const sessMed  = s1Sorted[Math.floor(s1Sorted.length * 0.70)]; // 70th pct of boat sensor
    const restThr  = sessMed * REST_FACTOR;
    const drillThr = sessMed * DRILL_FACTOR;

    // 0 = active, 1 = drill/light, 2 = rest
    const actLevel = smoothed.map((_, i, arr) => {
      const s = Math.max(0, i - Math.floor(actWin/2));
      const e = Math.min(arr.length, i + Math.floor(actWin/2) + 1);
      // Use ONLY boat sensor (s1) to classify activity level
      const localBoat = arr.slice(s, e).reduce((a, v) => a + v.s1magAvg, 0) / (e - s);
      return localBoat < restThr ? 2 : localBoat < drillThr ? 1 : 0;
    });

    // Helper: build and merge segments for a given minimum activity level
    const buildSegments = (minLevel: number, minDuration: number): RestSegment[] => {
      const raw: RestSegment[] = [];
      let ss: number | null = null;
      for (let i = 0; i < smoothed.length; i++) {
        if (actLevel[i] >= minLevel && ss === null) ss = smoothed[i].time;
        if (actLevel[i] < minLevel && ss !== null) {
          if (smoothed[i].time - ss >= minDuration) raw.push({ start: ss, end: smoothed[i].time });
          ss = null;
        }
      }
      if (ss !== null && smoothed[smoothed.length-1].time - ss >= minDuration)
        raw.push({ start: ss, end: smoothed[smoothed.length-1].time });
      const merged: RestSegment[] = [];
      for (const seg of raw) {
        if (merged.length > 0 && seg.start - merged[merged.length-1].end < REST_MERGE_GAP)
          merged[merged.length-1].end = seg.end;
        else merged.push({ ...seg });
      }
      return merged;
    };

    // restSegments: truly stopped (level 2)
    // drillSegments: drill/light paddle (level 1, excluding those already in restSegments)
    const restSegments  = buildSegments(2, REST_MIN_DURATION);
    const allNonActive  = buildSegments(1, DRILL_MIN_DURATION);
    const drillSegments = allNonActive.filter(
      seg => !restSegments.some(r => r.start <= seg.start && r.end >= seg.end)
    );

    const inRest  = (t: number) =>
      restSegments.some(s => t >= s.start && t <= s.end) ||
      drillSegments.some(s => t >= s.start && t <= s.end);
    // These three are recomputed later if the feather-validated rest extension
    // (below, after the stroke pass) adds segments — keep them mutable.
    let totalRestTime  = restSegments.reduce((a, s) => a + (s.end - s.start), 0);
    const totalDrillTime = drillSegments.reduce((a, s) => a + (s.end - s.start), 0);
    let totalActiveTime = totalDuration - totalRestTime - totalDrillTime;

    // ── Stroke detection ──
    const mean  = smoothed.reduce((a, d) => a + d.s1magAvg, 0) / smoothed.length;
    const stdev = Math.sqrt(smoothed.reduce((a, d) => a + (d.s1magAvg-mean)**2, 0) / smoothed.length);
    const strokeThr = mean + 1.2 * stdev;

    const strokes: Stroke[] = [];
    let lastT = -999;

    for (let i = 1; i < smoothed.length - 1; i++) {
      const d = smoothed[i];
      if (
        d.s1magAvg > strokeThr &&
        d.s1magAvg > smoothed[i-1].s1magAvg &&
        d.s1magAvg > smoothed[i+1].s1magAvg &&
        d.time - lastT > MIN_STROKE_GAP &&
        !inRest(d.time)
      ) {
        const dur      = lastT < 0 ? 0 : d.time - lastT;
        const instSpm  = dur > 0 ? 60 / dur : 0;
        const s1p = data[i].s1mag, s2p = data[i].s2mag;
        const sym = Math.max(s1p, s2p) === 0 ? 1 : Math.min(s1p, s2p) / Math.max(s1p, s2p);
        strokes.push({
          strokeNumber: strokes.length + 1,
          time: d.time, duration: dur, peakForce: d.s1magAvg,
          symmetry: sym, instantSpm: instSpm,
          catchAngle: 0, finishAngle: 0, arcDeg: 0, strokeLength: 0, bladeArcM: 0,
          catchIndex: -1, finishIndex: -1,
          catchHeightDeg: 0, finishHeightDeg: 0, tapDownDeg: 0, tapDownTimeS: -1, featherDeg: 0,
          driveSec: 0, recoverySec: 0, drivePct: 0, driveForceFlatness: -1,
          featherLagS: -999, squareLeadS: -999,
          boatSyncR: NaN, catchImpact: NaN, recoveryCV: NaN,
        });
        lastT = d.time;
      }
    }

    let avgStrokeRate = totalActiveTime > 0 ? strokes.length / (totalActiveTime / 60) : 0;
    let strokeCountOverride = strokes.length;
    // Explicit flag: set ONLY when an NK/FIT override actually executes.
    // The downstream oar-cycle override gates on this. Don't reuse
    // "strokeCountOverride !== strokes.length" as a sentinel — NK can
    // legitimately return the same count as the accelerometer detector.
    let deviceOverrideApplied = false;
    // Reusable across the function: NK-derived device-truth metrics for the
    // active analysis window. Drive/recovery, catch-angle and the NK KPI
    // panel all read from this — compute once here so we don't re-scan the
    // points array multiple times per stats recompute.
    let nkDerived: ReturnType<typeof nkDeriveStats> = null;
    // Device-truth rest gaps from NK per-stroke timestamps. When the gap
    // between consecutive NK strokes exceeds NK_REST_GAP_S, that interval is
    // unambiguously rest (no stroke was logged by the boat-mounted unit).
    // Merged into the boat-sensor restSegments below, after the oar-rest
    // union, so the rest tile reflects every reliable source.
    let nkRestGaps: RestSegment[] = [];
    // Device-truth override: when NK SpeedCoach data is attached, prefer its
    // per-stroke totals / avg SPM over accelerometer peak detection. The NK
    // unit measures stroke count + cadence directly off the rower's catch, so
    // it's the ground truth when present.
    if (activeSession?.nkMeta) {
      // Map back to NK's absolute timeline using the *applied* trim bounds —
      // never the requested ones, which can differ if the safety check
      // rejected an over-aggressive trim.
      nkDerived = nkDeriveStats(activeSession.nkMeta, trimResult.appliedT0, trimResult.appliedT1);
      if (nkDerived) {
        avgStrokeRate = nkDerived.avgSpm;
        strokeCountOverride = nkDerived.strokeCount;
        deviceOverrideApplied = true;
      }
      // Build NK rest gaps from per-stroke timestamps. We only do this for
      // per-stroke files (totalStrokes ≈ points.length); per-second telemetry
      // doesn't carry one-row-per-stroke timing, so the gap heuristic doesn't
      // apply there. A gap of > 6 s between two NK strokes is rest — at a
      // realistic low-rate of 14 spm a stroke cycle is ~4.3 s, so 6 s gives
      // ~40 % headroom before classifying as rest.
      const nk = activeSession.nkMeta;
      const isPerStroke = nk.totalStrokes !== null && Math.abs(nk.totalStrokes - nk.points.length) <= 2;
      if (isPerStroke && nk.points.length >= 2) {
        const NK_REST_GAP_S = 6;
        const inWin = nk.points.filter(p => p.time >= trimResult.appliedT0 && p.time <= trimResult.appliedT1);
        for (let i = 1; i < inWin.length; i++) {
          const gap = inWin[i].time - inWin[i - 1].time;
          if (gap > NK_REST_GAP_S) {
            nkRestGaps.push({ start: inWin[i - 1].time, end: inWin[i].time });
          }
        }
      }
    } else if (activeSession?.fitMeta?.avgCadence && activeSession.fitMeta.avgCadence > 0) {
      // FIT cadence as a softer prior — blend with accel estimate to reduce
      // under/over-count from missed/extra peaks.
      const fitSpm = activeSession.fitMeta.avgCadence;
      const blended = (avgStrokeRate + fitSpm) / 2;
      const dur = data[data.length - 1]?.time ?? 0;
      avgStrokeRate = blended;
      strokeCountOverride = dur > 0 ? Math.round((blended / 60) * dur) : strokes.length;
      deviceOverrideApplied = true;
    }

    // ── Catch / Finish angle estimation (gravity-projection method) ──────────
    // Accelerometer-only oar-angle estimation. The key physical insight: at low
    // frequencies, each axis reads the projection of gravity onto that axis. As
    // the oar swings, the gravity vector rotates within the sensor's horizontal
    // plane, so atan2() between the two horizontal axes gives the swing angle.
    //
    // Previously we used asin(v/g) on the widest-range axis. That fails because
    // (a) during a stroke the accelerometer reads gravity PLUS tangential and
    // centripetal acceleration, and (b) the widest-range axis is the most
    // dynamic one — not the one tracking gravity. Both effects produce noise
    // dominated by stroke dynamics rather than true tilt.
    {
      const ANGLE_G = 9.81;
      const s2Keys = ["s2x", "s2y", "s2z"] as const;
      type S2Key = typeof s2Keys[number];

      // 1. Identify the vertical (gravity-aligned) axis. Per the user's
      //    sensor-mounting convention, the OAR's tap-down / handle-pitch
      //    height changes happen along the Y axis — Y is the vertical axis
      //    of the oar sensor. We pin verticalKey = "s2y" so every height,
      //    tap-down, feather and feather/square sequencing computation
      //    reads the right channel regardless of which axis happens to look
      //    most gravity-like in a given file. The auto-detection (mean ≈ ±g,
      //    low std) is kept as a sanity check that surfaces in the dev
      //    console when the mounting is rotated.
      const axisInfo = s2Keys.map(k => {
        const vals = data.map(d => d[k]);
        const m = meanOf(vals);
        return { key: k, mean: m, std: stdOf(vals, m) };
      });
      const verticalScore = (a: { mean: number; std: number }) =>
        Math.abs(Math.abs(a.mean) - ANGLE_G) + a.std;
      const autoVerticalKey = [...axisInfo].sort((a, b) => verticalScore(a) - verticalScore(b))[0].key;
      const verticalKey: S2Key = "s2y";
      if (autoVerticalKey !== verticalKey) {
        // Don't override the user's mounting convention, but make it visible
        // when a sensor is rotated so the data team can spot it later.
        // eslint-disable-next-line no-console
        console.warn(`[oar] Vertical axis pinned to ${verticalKey} per mounting convention, but auto-detect would have picked ${autoVerticalKey} (mean closest to ±g).`);
      }
      const planeKeys = s2Keys.filter(k => k !== verticalKey) as [S2Key, S2Key];
      const [keyA, keyB] = planeKeys;

      // 2. Low-pass filter both horizontal axes with a ~1.5 s rolling mean.
      //    Stroke rate is typically 0.3–0.6 Hz, so a 1.5 s window keeps the
      //    swing motion but suppresses tangential/centripetal accel spikes.
      const lpWin = Math.max(5, Math.round(sampleRate * 1.5));
      const lp = (vals: number[]): number[] => {
        const out = new Array<number>(vals.length);
        let sum = 0;
        const half = Math.floor(lpWin / 2);
        for (let i = 0; i < vals.length; i++) {
          sum += vals[i];
          if (i >= lpWin) sum -= vals[i - lpWin];
          const denom = Math.min(i + 1, lpWin);
          // Centre-align by reporting the average at i - half
          const idx = Math.max(0, i - half);
          out[idx] = sum / denom;
        }
        // Tail fill
        for (let i = vals.length - half; i < vals.length; i++) {
          if (out[i] === undefined) out[i] = out[i - 1] ?? 0;
        }
        return out;
      };
      const lpA = lp(data.map(d => d[keyA]));
      const lpB = lp(data.map(d => d[keyB]));

      // 3. Swing angle per sample, centred so session mean = 0.
      const rawAngle = new Array<number>(data.length);
      for (let i = 0; i < data.length; i++) {
        rawAngle[i] = Math.atan2(lpA[i], lpB[i]) * (180 / Math.PI);
      }
      // Unwrap relative to the session-mean direction to avoid ±180° jumps.
      const meanAngleDeg = meanOf(rawAngle);
      const swingAngle = rawAngle.map(a => {
        let d = a - meanAngleDeg;
        while (d >  180) d -= 360;
        while (d < -180) d += 360;
        return d;
      });

      // 4. For each stroke, locate the swing-angle CATCH (local min, handle
      //    fully forward — the reversal from recovery back to drive) and
      //    FINISH (local max, handle fully back — the reversal from drive
      //    back to recovery).
      //
      //    Per the user's coaching model "the drive starts when the oar
      //    handle changes directions", we walk outward from the boat-peak
      //    index in each direction and stop at the FIRST swing-angle
      //    reversal we encounter. This is the most literal possible
      //    implementation of "where did the handle change direction?" and
      //    is much more accurate than the previous wide-window global
      //    min/max search, which was biased toward earlier minima sitting
      //    in the previous recovery and later maxima sitting in the next
      //    recovery — making the drive look 30–50% longer than it really
      //    was and dragging R:D toward 1:1 instead of the canonical ~1:2.
      //
      //    Each walk is hard-capped at mid-cycle on its respective side so
      //    a noisy/missing stroke can't make the catch leak into the
      //    previous stroke's drive or the finish leak into the next.
      //    `REVERSAL_EPS_DEG` (0.5°) tolerates micro-jitter on the lp'd
      //    swing-angle signal without falsely declaring a reversal — a
      //    real handle reversal swings several tens of degrees, so 0.5°
      //    is well below any genuine extremum prominence.
      const REVERSAL_EPS_DEG = 0.5;
      // Binary-search helper: map stroke.time → nearest data-array index.
      const timeToIdx = (t: number): number => {
        let lo = 0, hi = data.length - 1;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (data[mid].time < t) lo = mid + 1;
          else hi = mid;
        }
        return lo;
      };
      for (let si = 0; si < strokes.length; si++) {
        const stroke = strokes[si];
        const prevT = si > 0 ? strokes[si - 1].time : Math.max(0, stroke.time - 3.5);
        const nextT = si < strokes.length - 1 ? strokes[si + 1].time : stroke.time + (stroke.time - prevT);
        const peakIdx = timeToIdx(stroke.time);
        // Hard caps: never walk past the midpoint of the recovery on
        // either side. Those midpoints are guaranteed not to be reversals
        // of the current stroke.
        const leftLimitT  = prevT + (stroke.time - prevT) * 0.5;
        const rightLimitT = stroke.time + (nextT - stroke.time) * 0.5;
        const leftLimitIdx  = Math.max(0, timeToIdx(leftLimitT));
        const rightLimitIdx = Math.min(data.length - 1, timeToIdx(rightLimitT));

        // Catch = walk LEFT from boat-peak while swing-angle is dropping
        // (we're moving back through the drive toward the catch min).
        // Stop when the angle starts rising again (we've passed the
        // minimum) or we hit the safety cap.
        let catchIdx = peakIdx;
        for (let i = peakIdx - 1; i >= leftLimitIdx; i--) {
          if (swingAngle[i] < swingAngle[catchIdx] - REVERSAL_EPS_DEG) {
            catchIdx = i;
          } else if (swingAngle[i] > swingAngle[catchIdx] + REVERSAL_EPS_DEG) {
            break;
          }
        }
        // Finish = walk RIGHT from boat-peak while swing-angle is rising
        // (we're moving forward through the drive toward the finish max).
        // Stop when the angle starts falling again.
        let finishIdx = peakIdx;
        for (let i = peakIdx + 1; i <= rightLimitIdx; i++) {
          if (swingAngle[i] > swingAngle[finishIdx] + REVERSAL_EPS_DEG) {
            finishIdx = i;
          } else if (swingAngle[i] < swingAngle[finishIdx] - REVERSAL_EPS_DEG) {
            break;
          }
        }
        // Fallback when the walk-out never moved (boat peak sat exactly
        // on a reversal because of smoothing, or the stroke has a very
        // front-/back-loaded power profile). Instead of dropping the
        // stroke, search a small symmetric window for the local min/max
        // — still tighter than the original wide-window detector, but
        // wide enough to recover the reversal.
        const FALLBACK_SEC = 0.7;
        const fbHalf = Math.max(2, Math.round(sampleRate * FALLBACK_SEC));
        if (catchIdx === peakIdx) {
          const lo = Math.max(leftLimitIdx, peakIdx - fbHalf);
          let best = peakIdx, bestV = swingAngle[peakIdx];
          for (let i = lo; i < peakIdx; i++) {
            if (swingAngle[i] < bestV) { bestV = swingAngle[i]; best = i; }
          }
          catchIdx = best;
        }
        if (finishIdx === peakIdx) {
          const hi = Math.min(rightLimitIdx, peakIdx + fbHalf);
          let best = peakIdx, bestV = swingAngle[peakIdx];
          for (let i = peakIdx + 1; i <= hi; i++) {
            if (swingAngle[i] > bestV) { bestV = swingAngle[i]; best = i; }
          }
          finishIdx = best;
        }
        // If even the fallback couldn't move off the boat peak in BOTH
        // directions, the angle signal is too flat to trust here.
        if (finishIdx <= catchIdx) continue;

        const rawCatch  = swingAngle[catchIdx];
        const rawFinish = swingAngle[finishIdx];
        // Bow-rigged sweep boats sweep the opposite way — flip the sign so the
        // catch is always shown as the "forward" (negative) angle.
        // Per-oar rigger overrides take precedence in multi-oar mode (each seat can be
        // rigged independently); otherwise fall back to the global boat-level setting.
        const matchedOar = (boatConfig.oarSensorMode === "multiple")
          ? (boatConfig.oarSensors ?? []).find(o => o.seat === boatConfig.seatNumber && o.side === boatConfig.side)
          : undefined;
        const effectiveRigger = matchedOar?.rigger ?? boatConfig.riggerPosition;
        const isBowRigger = boatConfig.side !== "sculling" && effectiveRigger === "bow";
        strokes[si].catchAngle  = Math.round((isBowRigger ? -rawFinish : rawCatch ) * 10) / 10;
        strokes[si].finishAngle = Math.round((isBowRigger ? -rawCatch  : rawFinish) * 10) / 10;
        strokes[si].arcDeg      = Math.round(Math.abs(rawFinish - rawCatch) * 10) / 10;
        // Remember exact catch/finish sample indices so the next pass can read
        // the vertical-axis gravity component at those instants.
        strokes[si].catchIndex  = catchIdx;
        strokes[si].finishIndex = finishIdx;
      }

      // ── Oar-height fluctuation + feather/square detection ─────────────────
      // All proxies derived from the OAR sensor's vertical (gravity-aligned)
      // axis, low-pass filtered to suppress per-stroke dynamic accel spikes.
      //
      // Physics intuition (accelerometer-only, no gyro on the oar):
      //  • As the handle PITCHES (catch high → drive level → finish high →
      //    tap-down), the sensor tips and the gravity projection on its
      //    vertical axis shrinks. We invert acos(v/baseline) to recover pitch.
      //  • As the blade FEATHERS (rotates 90° around the shaft on recovery),
      //    the same axis rotates out of true vertical, so its reading drops
      //    further. Comparing drive-midpoint vs recovery-midpoint isolates
      //    the feather rotation from the pitch swing.
      // Gate the whole pass on whether the oar sensor is actually live.
      // A missing / disconnected oar sensor leaves zero-filled rows (see the
      // interleaved parse path), which would otherwise feed acos(0/g)=90°
      // into every stroke and produce confident-looking nonsense. Require
      // meaningful magnitude variation before computing height/feather.
      const s2magVals = data.map(d => d.s2mag);
      const s2magStd  = stdOf(s2magVals, meanOf(s2magVals));
      const oarHeightValid = s2magStd > 0.5;
      // The vertical-axis (pitch / feather / tap-down) signal needs a MUCH
      // shorter low-pass than the swing-angle horizontals. A full stroke
      // cycle is only 2–3 s, so the 1.5 s window above smears the squared
      // drive midpoint and the feathered recovery midpoint together —
      // |lpV[driveMid]| and |lpV[recMid]| end up nearly equal and
      // acos(ratio) collapses to ~10–20° instead of the real ~90° rotation.
      // ~0.12 s tracks the actual blade flip (which takes ~0.15–0.30 s)
      // without re-introducing dynamic-acceleration noise.
      const lpWinFast = Math.max(3, Math.round(sampleRate * 0.12));
      const lpFast = (vals: number[]): number[] => {
        const out = new Array<number>(vals.length);
        let sum = 0;
        const half = Math.floor(lpWinFast / 2);
        for (let i = 0; i < vals.length; i++) {
          sum += vals[i];
          if (i >= lpWinFast) sum -= vals[i - lpWinFast];
          const denom = Math.min(i + 1, lpWinFast);
          const idx = Math.max(0, i - half);
          out[idx] = sum / denom;
        }
        for (let i = vals.length - half; i < vals.length; i++) {
          if (out[i] === undefined) out[i] = out[i - 1] ?? 0;
        }
        return out;
      };
      const lpV = oarHeightValid ? lpFast(data.map(d => d[verticalKey])) : [];

      // ── Independent oar-cycle stroke counter ─────────────────────────────
      // The user's physical model: at the catch the handle reverses from
      // sternward (recovery) to bowward (drive); at the finish it reverses
      // back. Each catch→finish→catch sequence is exactly one stroke cycle,
      // and a reversal is a local extremum of the swing-angle signal.
      //
      // The boat-peak stroke detector at line ~1244 misses strokes during
      // light pressure (small s1mag bump) and false-fires on hard checks or
      // rough water. When the oar sensor is live we have a much cleaner
      // ground truth: count swing-angle finish-maxima with a prominence
      // filter (must rise >=10° above the prior trough) and minimum
      // separation MIN_STROKE_GAP. This becomes another tier in the override
      // chain (NK device > FIT device > oar cycles > boat peaks).
      let oarCycleCount = 0;
      if (oarHeightValid) {
        const PROMINENCE_DEG = 10;
        const halfWin = Math.max(3, Math.round(sampleRate * MIN_STROKE_GAP * 0.5));
        let lastMaxIdx = -halfWin * 2;
        for (let i = halfWin; i < swingAngle.length - halfWin; i++) {
          if (i - lastMaxIdx < halfWin * 2) continue;
          const v = swingAngle[i];
          let isMax = true;
          let localMin = Infinity;
          for (let k = i - halfWin; k <= i + halfWin; k++) {
            if (k === i) continue;
            if (swingAngle[k] > v) { isMax = false; break; }
            if (swingAngle[k] < localMin) localMin = swingAngle[k];
          }
          if (isMax && (v - localMin) >= PROMINENCE_DEG) {
            oarCycleCount++;
            lastMaxIdx = i;
          }
        }
      }
      // Stash on the strokes array so the override step downstream (after
      // the feather-rest extension) can read it without restructuring scope.
      (strokes as unknown as { oarCycleCount?: number }).oarCycleCount = oarCycleCount;

      if (oarHeightValid) {
        // Baseline = strongest absolute g seen on the vertical axis (90th
        // percentile of |lpV|). Percentile (not max) keeps a single dynamic
        // spike from inflating the reference. Floor at 1.0 m/s² so a
        // pathologically flat signal doesn't yield ratio explosions.
        const sortedAbsV = [...lpV].map(Math.abs).sort((a, b) => a - b);
        const rawBase = sortedAbsV[Math.floor(sortedAbsV.length * 0.9)] ?? 0;
        const baselineV = rawBase >= 1.0 ? rawBase : ANGLE_G;
        // Pitch in degrees from level. Uses |v| so the metric is invariant
        // to whether the sensor was mounted right-side-up or inverted (both
        // give the same gravity magnitude on the vertical axis).
        const pitchDegFrom = (v: number): number => {
          const ratio = Math.max(0, Math.min(1, Math.abs(v) / baselineV));
          const deg = Math.acos(ratio) * (180 / Math.PI);
          return Math.min(90, deg);
        };

        for (let si = 0; si < strokes.length; si++) {
          const cIdx = strokes[si].catchIndex;
          const fIdx = strokes[si].finishIndex;
          if (cIdx < 0 || fIdx < 0) continue;

          // Catch / finish handle pitch.
          const catchPitch  = pitchDegFrom(lpV[cIdx]);
          const finishPitch = pitchDegFrom(lpV[fIdx]);
          strokes[si].catchHeightDeg  = Math.round(catchPitch * 10) / 10;
          strokes[si].finishHeightDeg = Math.round(finishPitch * 10) / 10;

          // Tap-down: max additional pitch (i.e., largest extra tilt away
          // from level) in the 0.35 s after the finish. Iterate in pitch
          // space — searching the raw min of lpV is sign-dependent and
          // breaks when the sensor is mounted inverted.
          const tapWinEnd = Math.min(data.length - 1, fIdx + Math.max(2, Math.round(sampleRate * 0.35)));
          let tapMaxPitch = finishPitch;
          for (let i = fIdx; i <= tapWinEnd; i++) {
            const p = pitchDegFrom(lpV[i]);
            if (p > tapMaxPitch) tapMaxPitch = p;
          }
          strokes[si].tapDownDeg = Math.max(0, Math.round((tapMaxPitch - finishPitch) * 10) / 10);

          // Feather detection: |vertical-g| at drive midpoint (blade should be
          // SQUARED) vs recovery midpoint (FEATHERED). Ratio = cos(feather).
          // Use a sentinel of -1 to distinguish "skipped" from a real 0°
          // reading, so the session average doesn't pool legitimate squared
          // strokes with skipped ones.
          strokes[si].featherDeg = -1;
          const driveMidIdx = Math.floor((cIdx + fIdx) / 2);
          const nextCatchIdx = (si < strokes.length - 1 && strokes[si + 1].catchIndex >= 0)
            ? strokes[si + 1].catchIndex
            : Math.min(data.length - 1, fIdx + Math.max(2, Math.round(sampleRate * 1.0)));
          if (nextCatchIdx <= fIdx) continue;
          const recMidIdx = Math.floor((fIdx + nextCatchIdx) / 2);
          const vDrive = Math.abs(lpV[driveMidIdx]);
          const vRec   = Math.abs(lpV[recMidIdx]);
          if (vDrive <= 1.0) continue;
          const ratio = Math.max(0, Math.min(1, vRec / vDrive));
          const featherDeg = Math.acos(ratio) * (180 / Math.PI);
          strokes[si].featherDeg = Math.round(featherDeg * 10) / 10;

          // ── Feather / square sequencing ────────────────────────────────
          // Only meaningful when the rower is actually feathering. Below
          // 30° the rotation is too small to localise the crossing time
          // reliably (noise on the vertical-axis signal dominates).
          if (featherDeg >= 30) {
            const THRESHOLD_DEG = 45;
            const pitchAt = (idx: number): number => {
              const r = Math.max(0, Math.min(1, Math.abs(lpV[idx]) / vDrive));
              return Math.acos(r) * (180 / Math.PI);
            };
            // True threshold-crossing detection with sub-sample linear
            // interpolation. The search window extends slightly BEFORE the
            // finish (so an early feather / "washing out" shows up as a
            // negative lag) and AFTER the next catch (so a late square /
            // "washing in" shows up as a negative lead). The look-back is
            // clamped to mid-drive and the look-forward to one extra cycle
            // worth of recovery so we never bleed into adjacent strokes.
            const lookBack    = Math.max(1, Math.round(sampleRate * 0.3));
            const lookForward = Math.max(1, Math.round(sampleRate * 0.3));
            const winStart = Math.max(driveMidIdx, fIdx - lookBack);
            const winEnd   = Math.min(data.length - 1, nextCatchIdx + lookForward);
            // Crossing time between samples i-1 and i, linearly interpolated:
            //   t = t[i-1] + (THRESHOLD - p[i-1]) / (p[i] - p[i-1]) * (t[i] - t[i-1])
            const crossT = (i: number, prevP: number, currP: number): number => {
              const dp = currP - prevP;
              if (Math.abs(dp) < 1e-9) return data[i].time;
              const frac = (THRESHOLD_DEG - prevP) / dp;
              const f = Math.max(0, Math.min(1, frac));
              return data[i - 1].time + f * (data[i].time - data[i - 1].time);
            };
            // featherLagS: FIRST upward crossing (<45° → ≥45°) in the window.
            // Sign comes naturally from finishT subtraction.
            let featherCompleteT: number | null = null;
            let prevP = pitchAt(winStart);
            for (let i = winStart + 1; i <= winEnd; i++) {
              const currP = pitchAt(i);
              if (prevP < THRESHOLD_DEG && currP >= THRESHOLD_DEG) {
                featherCompleteT = crossT(i, prevP, currP);
                break;
              }
              prevP = currP;
            }
            if (featherCompleteT !== null) {
              const lag = featherCompleteT - data[fIdx].time;
              strokes[si].featherLagS = Math.round(lag * 1000) / 1000;
              // Tap-down TIME = how long the extract + 90° rotation took,
              // measured from finish to feather-complete. Only counted when
              // the crossing happened AT OR AFTER the finish (a negative
              // crossing means the rower feathered before extracting — that
              // shows up as washing-out in featherLagS, not a tap-down time).
              if (lag > 0) strokes[si].tapDownTimeS = Math.round(lag * 1000) / 1000;
            }
            // squareLeadS: LAST downward crossing (≥45° → <45°) in the window.
            // Walk forward keeping the most recent crossing; positive lead =
            // squared before the next catch, negative = still feathered at
            // the catch (washing in).
            let squareCompleteT: number | null = null;
            prevP = pitchAt(winStart);
            for (let i = winStart + 1; i <= winEnd; i++) {
              const currP = pitchAt(i);
              if (prevP >= THRESHOLD_DEG && currP < THRESHOLD_DEG) {
                squareCompleteT = crossT(i, prevP, currP);
              }
              prevP = currP;
            }
            if (squareCompleteT !== null) {
              strokes[si].squareLeadS = Math.round((data[nextCatchIdx].time - squareCompleteT) * 1000) / 1000;
            }
          }
        }
      } else {
        // Mark every stroke's feather as "unmeasured" so the averaging step
        // can tell skipped from real-zero. catchHeightDeg/finishHeightDeg/
        // tapDownDeg stay at their init value of 0 but the session-level
        // validity flag (stats.oarHeightValid) will make the UI show "—".
        for (const s of strokes) s.featherDeg = -1;
      }
      // Stash the validity flag for the stats block to pick up.
      (strokes as unknown as { oarHeightValid?: boolean }).oarHeightValid = oarHeightValid;
    }

    // ── Drive vs recovery time (catch → finish vs finish → next catch) ─────
    // Good technique: ratio of recovery to drive ≈ 2:1 (recovery should be
    // about twice as long as the drive). Higher ratio = pulling too hard on
    // the drive or rushing the recovery is fine, but a 1:1 ratio means
    // rushing the slide back to the catch — common power-leak.
    for (let si = 0; si < strokes.length; si++) {
      const st = strokes[si];
      if (st.catchIndex < 0 || st.finishIndex < 0 || st.finishIndex <= st.catchIndex) continue;
      st.driveSec = Math.round((data[st.finishIndex].time - data[st.catchIndex].time) * 100) / 100;
      const nextC = (si < strokes.length - 1) ? strokes[si + 1].catchIndex : -1;
      if (nextC > st.finishIndex) {
        st.recoverySec = Math.round((data[nextC].time - data[st.finishIndex].time) * 100) / 100;
      }
      // Drive duty cycle. Reference (Labbé et al. 2019): ~40 % drive / 60 %
      // recovery. <35 % usually means rushing the drive (under-applied force);
      // >50 % usually means rushing the recovery / not letting the boat run.
      // Gate on a real next-catch — terminal strokes (or any stroke with a
      // missing next-catch index) leave recoverySec = 0, which would otherwise
      // produce a bogus 100 % drive% and bias the session average upward.
      if (nextC > st.finishIndex && st.recoverySec > 0) {
        const cycle = st.driveSec + st.recoverySec;
        if (cycle > 0) {
          st.drivePct = Math.round((st.driveSec / cycle) * 1000) / 10;
        }
      }
      // Force-profile flatness during the drive. Paper's coaching ideal is
      // a "force profile as constant as possible" (rectangular), i.e. ratio
      // close to 1. A pure triangular spike sits near 0.5. We sample from the
      // smoothed s1magAvg signal (same one the stroke detector uses) so the
      // flatness number is comparable stroke-to-stroke. Requires ≥3 samples
      // between catch and finish — sub-3-sample drives have too few points
      // for mean/peak to mean anything.
      const driveSamples: number[] = [];
      for (let i = st.catchIndex; i <= st.finishIndex && i < smoothed.length; i++) {
        const v = smoothed[i].s1magAvg;
        if (Number.isFinite(v)) driveSamples.push(v);
      }
      if (driveSamples.length >= 3) {
        const peak = Math.max(...driveSamples);
        if (peak > 0) {
          const m = driveSamples.reduce((a, b) => a + b, 0) / driveSamples.length;
          st.driveForceFlatness = Math.max(0, Math.min(1, Math.round((m / peak) * 1000) / 1000));
        }
      }
    }

    // ── Feather-validated rest extension ───────────────────────────────────
    // When the oar sensor is live, a real stroke has either a tap-down OR a
    // feather signature. Runs of 3+ consecutive "strokes" with neither
    // (tapDown < 0.5° AND |feather| < 5°) are almost always boat sway being
    // misread as strokes during rest. Convert any such run spanning ≥3 s
    // into an additional rest segment and merge with the boat-sensor rest.
    const oarValidForRest = (strokes as unknown as { oarHeightValid?: boolean }).oarHeightValid === true;
    if (oarValidForRest && strokes.length >= 3) {
      // Require valid catch/finish indices so we know feather/tap-down were
      // actually MEASURED (default zeros on indexless strokes would otherwise
      // be classified "still" by accident). featherDeg=-1 is the explicit
      // "drive vel too low to measure" sentinel — that itself indicates a
      // non-rowing sample, so it's allowed.
      const isStill = (s: Stroke) =>
        s.catchIndex >= 0 && s.finishIndex >= 0 &&
        s.tapDownDeg < 0.5 && (s.featherDeg < 0 || s.featherDeg < 5);
      const oarRest: RestSegment[] = [];
      let runStart = -1;
      let runCount = 0;
      for (let i = 0; i < strokes.length; i++) {
        if (isStill(strokes[i])) {
          if (runStart < 0) { runStart = i; runCount = 1; } else runCount++;
        } else {
          if (runCount >= 3) {
            const t0 = strokes[runStart].time;
            const t1 = strokes[runStart + runCount - 1].time;
            if (t1 - t0 >= 3) oarRest.push({ start: t0, end: t1 });
          }
          runStart = -1; runCount = 0;
        }
      }
      if (runCount >= 3 && runStart >= 0) {
        const t0 = strokes[runStart].time;
        const t1 = strokes[runStart + runCount - 1].time;
        if (t1 - t0 >= 3) oarRest.push({ start: t0, end: t1 });
      }
      // NK device-truth rest gaps are unioned in alongside oar-rest; both are
      // additive evidence on top of the boat-sensor accel pass. Including
      // nkRestGaps here means the same downstream recompute handles all
      // three sources in a single sort/merge pass.
      if (oarRest.length > 0 || nkRestGaps.length > 0) {
        // Union with the existing boat-sensor rest segments, then sort + merge
        // overlaps so totals stay coherent.
        const all = [...restSegments, ...oarRest, ...nkRestGaps].sort((a, b) => a.start - b.start);
        const merged: RestSegment[] = [];
        for (const seg of all) {
          if (merged.length > 0 && seg.start <= merged[merged.length - 1].end + REST_MERGE_GAP) {
            merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, seg.end);
          } else merged.push({ ...seg });
        }
        restSegments.length = 0;
        for (const m of merged) restSegments.push(m);
        // Rest totals + accelerometer-derived stroke rate must be recomputed
        // now that we've expanded the rest window. Compute totalActiveTime
        // from the UNION of rest+drill segments so any drill window that now
        // sits inside a rest window isn't subtracted twice.
        totalRestTime = restSegments.reduce((a, s) => a + (s.end - s.start), 0);
        const nonActiveUnion: RestSegment[] = [...restSegments, ...drillSegments]
          .sort((a, b) => a.start - b.start)
          .reduce<RestSegment[]>((acc, seg) => {
            if (acc.length > 0 && seg.start <= acc[acc.length - 1].end) {
              acc[acc.length - 1].end = Math.max(acc[acc.length - 1].end, seg.end);
            } else acc.push({ ...seg });
            return acc;
          }, []);
        const totalNonActive = nonActiveUnion.reduce((a, s) => a + (s.end - s.start), 0);
        totalActiveTime = Math.max(0, totalDuration - totalNonActive);
        // Only recompute the accel-derived avg rate if a device-truth override
        // did NOT actually apply.
        if (!deviceOverrideApplied) {
          avgStrokeRate = totalActiveTime > 0 ? strokes.length / (totalActiveTime / 60) : 0;
        }
      }
    }

    // ── Oar-cycle override: prefer reversal-count when boat detector likely
    // miscounted ───────────────────────────────────────────────────────────
    // Priority chain: NK device > FIT device > oar reversals > boat peaks.
    // We only override when:
    //  (a) no device-truth (NK/FIT) override actually executed (flag, not
    //      sentinel — NK can legitimately produce the same count as the
    //      accel detector, in which case it IS the truth), AND
    //  (b) the oar sensor was live (oarCycleCount > 0), AND
    //  (c) the disagreement is meaningful: BOTH >5% relative AND ≥3 strokes
    //      absolute. Short sessions can cross 5% on a single noise stroke
    //      either way — the absolute floor avoids flapping there.
    //
    // Caveat: per-stroke arrays (driveSec, recoverySec, force, sync) stay
    // boat-peak-derived even when oar overrides the displayed count + rate.
    // This matches the existing NK pattern and is acceptable: drive/recovery
    // already come from swing-angle reversals inside each boat-detected
    // stroke (i.e. they ARE oar-anchored timings), so the mismatch only
    // affects HOW MANY strokes we average over, not the shape of each one.
    const oarCycleCount = (strokes as unknown as { oarCycleCount?: number }).oarCycleCount ?? 0;
    let strokeCountSource: "device" | "oar" | "boat" =
      deviceOverrideApplied ? "device" : "boat";
    if (!deviceOverrideApplied && oarCycleCount > 0) {
      const delta = Math.abs(oarCycleCount - strokes.length);
      const relative = delta / Math.max(strokes.length, 1);
      if (delta >= 3 && relative > 0.05) {
        strokeCountOverride = oarCycleCount;
        avgStrokeRate = totalActiveTime > 0 ? oarCycleCount / (totalActiveTime / 60) : 0;
        strokeCountSource = "oar";
      }
    }

    // ── Steady-state stroke filter (gates ALL consistency CVs below) ──────
    // Consistency metrics (rate CV, force CV, arc CV, pitch CV, feather CV)
    // only make sense when the rower is settled into a rhythm. Drills,
    // rest, rate ramps (warm-up build, sprint, taper) and one-off transition
    // strokes naturally produce big stroke-to-stroke deltas that have
    // nothing to do with technique. Including them makes a perfectly clean
    // session look "variable" and washes out the signal we actually care
    // about — does the rower hold a steady stroke when they're trying to?
    //
    // A stroke is "steady" iff:
    //   1. its time is NOT inside any rest segment
    //   2. its time is NOT inside any drill segment
    //   3. its instantSpm is within ±2.5 spm of the rolling-5 median rate
    //      around it (filters rate-change zones and transient outliers)
    //   4. instantSpm is in a sane rowing range (10–50)
    // If fewer than 5 strokes survive (e.g. the whole session was drills),
    // we fall back to the full active set so the cards still render
    // something rather than an empty "—".
    const steadyStrokeSet = (() => {
      if (strokes.length < 3) return new Set<number>(strokes.map(s => s.strokeNumber));
      // Rolling 5-stroke median of instantSpm centered on each stroke.
      const rollMedian = (i: number) => {
        const lo = Math.max(0, i - 2), hi = Math.min(strokes.length - 1, i + 2);
        const win = [];
        for (let k = lo; k <= hi; k++) {
          const v = strokes[k].instantSpm;
          if (v > 0 && v < 60) win.push(v);
        }
        if (win.length === 0) return 0;
        win.sort((a, b) => a - b);
        return win[Math.floor(win.length / 2)];
      };
      const out = new Set<number>();
      for (let i = 1; i < strokes.length; i++) {
        const s = strokes[i];
        if (s.instantSpm < 10 || s.instantSpm > 50) continue;
        // Skip if inside rest.
        if (restSegments.some(r => s.time >= r.start && s.time <= r.end)) continue;
        // Skip if inside drill.
        if (drillSegments.some(d => s.time >= d.start && s.time <= d.end)) continue;
        // Skip if SPM deviates from local rhythm.
        if (Math.abs(s.instantSpm - rollMedian(i)) > 2.5) continue;
        out.add(s.strokeNumber);
      }
      // Fallback so we never render empty consistency cards — but stay
      // honest: drop only the rate-stability gate (3) and keep the rest/
      // drill exclusions, since lumping those back in would defeat the
      // whole point of the filter. Only if THAT still yields nothing do
      // we fall back to every active stroke as a last resort.
      if (out.size < 5) {
        for (let i = 1; i < strokes.length; i++) {
          const s = strokes[i];
          if (s.instantSpm < 10 || s.instantSpm > 50) continue;
          if (restSegments.some(r => s.time >= r.start && s.time <= r.end)) continue;
          if (drillSegments.some(d => s.time >= d.start && s.time <= d.end)) continue;
          out.add(s.strokeNumber);
        }
      }
      if (out.size < 5) {
        for (const s of strokes) {
          if (s.instantSpm > 0 && s.instantSpm < 60) out.add(s.strokeNumber);
        }
      }
      return out;
    })();
    const isSteady = (s: Stroke) => steadyStrokeSet.has(s.strokeNumber);
    const steadyStrokes = strokes.filter(isSteady);
    const steadyStrokeCount = steadyStrokes.length;

    // ── Drive / recovery aggregates + feather consistency ──────────────────
    const driveStrokes = strokes.filter(s => s.driveSec > 0 && s.recoverySec > 0);
    let avgDriveSec    = driveStrokes.length > 0
      ? Math.round(meanOf(driveStrokes.map(s => s.driveSec))    * 100) / 100 : 0;
    let avgRecoverySec = driveStrokes.length > 0
      ? Math.round(meanOf(driveStrokes.map(s => s.recoverySec)) * 100) / 100 : 0;
    // Device-truth override: NK SpeedCoach Pro + EmPower oarlocks measure
    // drive/recovery time directly per stroke. When present we use the NK
    // averages — they're sub-100ms accurate vs. our accel-derived ones which
    // depend on peak detection. Basic NK GPS units leave these null and we
    // keep the accel-derived values.
    let driveRecoveryFromDevice = false;
    if (nkDerived?.avgDriveTimeS && nkDerived.avgDriveTimeS > 0) {
      avgDriveSec = Math.round(nkDerived.avgDriveTimeS * 100) / 100;
      driveRecoveryFromDevice = true;
    }
    if (nkDerived?.avgRecoveryTimeS && nkDerived.avgRecoveryTimeS > 0) {
      avgRecoverySec = Math.round(nkDerived.avgRecoveryTimeS * 100) / 100;
      driveRecoveryFromDevice = true;
    }
    // Recovery:Drive ratio — coaching target ≈ 2.0. <1.5 = rushing the
    // slide; >2.5 = pausing too long / drifting.
    const driveRecoveryRatio = avgDriveSec > 0
      ? Math.round((avgRecoverySec / avgDriveSec) * 100) / 100 : 0;
    // Stroke-to-stroke variability of feather angle — separate from height
    // CV because feather can be erratic while pitch is steady (and vice versa).
    // Inline filter (featherStrokes is declared further down); both use the
    // same featherDeg >= 0 sentinel so they stay in sync.
    //
    // Floor the denominator at 15° so squared-blade drills (mean feather ~ 0°)
    // don't make a small SD look like 200% CV. A typical full-feather stroke
    // is ~80–90°, so 15° is well below any real rowing reading and only
    // kicks in when the rower simply isn't feathering — exactly the regime
    // where the raw CV is meaningless anyway.
    const featherCVPct = (() => {
      // Feather TIMING consistency, normalised to stroke period. Per the
      // user's coaching brief, what matters isn't the variability of the
      // feather ANGLE (rowers are pretty consistent at "fully feathered") —
      // it's how consistently the rower starts feathering once the blade is
      // out of the water, and how that timing scales with stroke rate. At
      // 32 spm a 250 ms feather is "late"; at 18 spm it's perfectly fine.
      // So we report CV of (tapDownTimeS / cycleSec) — a unit-free ratio of
      // "fraction of the stroke cycle spent extracting + rotating" — across
      // steady-state strokes only (drills / rate ramps are excluded for the
      // same reason as the other CV metrics).
      const ratios: number[] = [];
      for (const s of steadyStrokes) {
        if (s.tapDownTimeS <= 0) continue;
        const cycle = s.driveSec + s.recoverySec;
        if (cycle <= 0) continue;
        ratios.push(s.tapDownTimeS / cycle);
      }
      if (ratios.length < 3) return 0;
      const m = meanOf(ratios);
      if (m <= 0) return 0;
      const sd = stdOf(ratios, m);
      return Math.round((sd / m) * 1000) / 10;
    })();

    // ── Boat-as-ground: rower-boat sync, catch impact, recovery smoothness ──
    // The boat accelerometer is our inertial reference frame — it moves with
    // the water (and is disturbed by it). A "good" rower moves WITH the boat:
    //   • Handle force (s2mag) and boat surge (s1mag) rise and fall together
    //     → high Pearson r over the stroke cycle = "in sync".
    //   • The catch produces a small spike in boat sensor magnitude — quieter
    //     spikes (low catchImpact) mean the rower isn't checking the boat by
    //     slamming into the catch.
    //   • During the recovery the boat should glide smoothly — low CV of
    //     s1mag during finish → next catch = the rower isn't bouncing or
    //     rushing the slide and disturbing the boat run.
    //
    // All three metrics use s1mag as the reference and need only catch/finish
    // indices, so they degrade gracefully when the oar sensor is absent
    // (sync goes to 0 then; impact and recoveryCV still work).
    for (let si = 0; si < strokes.length; si++) {
      const st = strokes[si];
      if (st.catchIndex < 0 || st.finishIndex < 0) continue;
      const nextC = (si < strokes.length - 1 && strokes[si + 1].catchIndex >= 0)
        ? strokes[si + 1].catchIndex
        : Math.min(data.length - 1, st.finishIndex + Math.round(sampleRate));

      // 1) Boat-rower sync over the full stroke cycle.
      if (nextC > st.catchIndex + 4) {
        let s1Sum = 0, s2Sum = 0, n = 0;
        for (let k = st.catchIndex; k <= nextC; k++) { s1Sum += data[k].s1mag; s2Sum += data[k].s2mag; n++; }
        if (n >= 5) {
          const m1 = s1Sum / n, m2 = s2Sum / n;
          let num = 0, d1 = 0, d2 = 0;
          for (let k = st.catchIndex; k <= nextC; k++) {
            const a = data[k].s1mag - m1, b = data[k].s2mag - m2;
            num += a * b; d1 += a * a; d2 += b * b;
          }
          const denom = Math.sqrt(d1 * d2);
          if (denom > 1e-6) {
            // Clamp to [-1, 1] — floating-point arithmetic can let a perfect
            // correlation drift to e.g. 1.0000000002.
            const r = Math.max(-1, Math.min(1, num / denom));
            st.boatSyncR = Math.round(r * 1000) / 1000;
          }
        }
      }

      // 2) Catch impact: peak s1mag in ±0.2 s around the catch minus the
      // MEDIAN s1mag over the previous recovery window. Median (not a single
      // midpoint sample) so jitter or a stray spike in the recovery doesn't
      // shift the baseline and bias every catch-impact reading.
      const halfWin = Math.max(2, Math.round(sampleRate * 0.2));
      const cs = Math.max(0, st.catchIndex - halfWin);
      const ce = Math.min(data.length - 1, st.catchIndex + halfWin);
      let catchPeak = 0;
      for (let k = cs; k <= ce; k++) if (data[k].s1mag > catchPeak) catchPeak = data[k].s1mag;
      if (si > 0) {
        const prevFin = strokes[si - 1].finishIndex;
        // Trim 2 samples off each end so the catch peak / tap-down edges
        // don't contaminate the quiet-glide baseline.
        if (prevFin >= 0 && st.catchIndex > prevFin + 8) {
          const recStart = prevFin + 2;
          const recEnd   = st.catchIndex - 2;
          const recVals: number[] = [];
          for (let k = recStart; k <= recEnd; k++) recVals.push(data[k].s1mag);
          recVals.sort((a, b) => a - b);
          const baseline = recVals[Math.floor(recVals.length / 2)];
          st.catchImpact = Math.max(0, Math.round((catchPeak - baseline) * 100) / 100);
        }
      }

      // 3) Recovery smoothness: CV of s1mag over finish → next catch.
      if (nextC > st.finishIndex + 4) {
        let sum = 0, sumSq = 0, m = 0;
        for (let k = st.finishIndex; k <= nextC; k++) { sum += data[k].s1mag; m++; }
        const mean = sum / m;
        for (let k = st.finishIndex; k <= nextC; k++) sumSq += (data[k].s1mag - mean) ** 2;
        const sd = Math.sqrt(sumSq / m);
        // Floor on the mean — if the boat sensor read essentially zero
        // (sensor unplugged or saturated) the ratio would explode. With NaN
        // sentinel, "unmeasured" stays NaN and is filtered out of the avg.
        if (mean > 0.1) st.recoveryCV = Math.round((sd / mean) * 1000) / 10;
      }
    }

    // Session-level boat-as-ground aggregates — filter by validity, NOT by
    // value. A truly-zero boatSyncR is a legitimate "totally out of sync"
    // reading; dropping it would bias the average upward. NaN = unmeasured.
    const syncStrokes     = strokes.filter(s => Number.isFinite(s.boatSyncR));
    const impactStrokes   = strokes.filter(s => Number.isFinite(s.catchImpact));
    const recoveryStrokes = strokes.filter(s => Number.isFinite(s.recoveryCV));
    const avgBoatSyncR     = syncStrokes.length > 0
      ? Math.round(meanOf(syncStrokes.map(s => s.boatSyncR))     * 1000) / 1000 : 0;
    const avgCatchImpact   = impactStrokes.length > 0
      ? Math.round(meanOf(impactStrokes.map(s => s.catchImpact)) * 100) / 100 : 0;
    const avgRecoveryCV    = recoveryStrokes.length > 0
      ? Math.round(meanOf(recoveryStrokes.map(s => s.recoveryCV)) * 10) / 10 : 0;
    // Treat sync as "valid" only if the oar sensor was actually live. Boat
    // sensor alone can't tell us anything about handle-to-boat coupling.
    const boatSyncValid = (strokes as unknown as { oarHeightValid?: boolean }).oarHeightValid === true
      && syncStrokes.length >= 3;

    // ── Stroke length (handle travel) & blade arc (water travel) ───────────
    // Pulman, "The Physics of Rowing" (Oxford 2008) frames the oar as a
    // class-1 lever in the boat frame (eq. 4: L = E × b/a, gearing = outboard
    // /inboard). Handle travel = arc_rad × inboard. Blade-tip arc through the
    // water = arc_rad × outboard — this is the physically propulsive distance
    // that transfers momentum to the water (paper eq. 9, R = ½CD ρ A v²).
    // We surface both: handle travel matches what stroke coaches display;
    // blade arc shows the actual work-doing distance for a given gearing.
    const INBOARD_M = (boatConfig.inboardCm && boatConfig.inboardCm > 0)
      ? boatConfig.inboardCm / 100
      : (boatConfig.side === "sculling" ? 0.88 : 1.14);
    const OARLEN_M = (boatConfig.oarLength && boatConfig.oarLength > 0)
      ? boatConfig.oarLength / 100
      : (boatConfig.side === "sculling" ? 2.88 : 3.74);
    // Outboard must be positive — if the user mis-entered oar < inboard we
    // fall back to a safe default outboard so the chart cards don't NaN.
    const OUTBOARD_M = (OARLEN_M - INBOARD_M) > 0
      ? (OARLEN_M - INBOARD_M)
      : (boatConfig.side === "sculling" ? 2.00 : 2.60);
    for (const s of strokes) {
      const arcRad = s.arcDeg > 0 ? s.arcDeg * Math.PI / 180 : 0;
      s.strokeLength = arcRad > 0
        ? Math.round(arcRad * INBOARD_M * 100) / 100
        : 0;
      s.bladeArcM = arcRad > 0
        ? Math.round(arcRad * OUTBOARD_M * 100) / 100
        : 0;
    }

    const validAngleStrokes = strokes.filter(s => s.arcDeg > 0);
    let avgCatchAngle  = validAngleStrokes.length > 0
      ? Math.round(meanOf(validAngleStrokes.map(s => s.catchAngle)) * 10) / 10 : 0;
    const avgFinishAngle = validAngleStrokes.length > 0
      ? Math.round(meanOf(validAngleStrokes.map(s => s.finishAngle)) * 10) / 10 : 0;
    // Device-truth override for catch angle — NK oarlock units report this
    // directly. Finish angle isn't in the NK schema (only catch + slip +
    // finish are device-reported on some firmwares, and finish isn't
    // surfaced in the parser yet), so we override only catch.
    let catchAngleFromDevice = false;
    if (nkDerived?.avgCatchAngleDeg !== undefined && nkDerived.avgCatchAngleDeg > 0) {
      avgCatchAngle = Math.round(nkDerived.avgCatchAngleDeg * 10) / 10;
      catchAngleFromDevice = true;
    }
    const avgArcDeg      = validAngleStrokes.length > 0
      ? Math.round(meanOf(validAngleStrokes.map(s => s.arcDeg)) * 10) / 10 : 0;
    const avgStrokeLength = validAngleStrokes.length > 0
      ? Math.round(meanOf(validAngleStrokes.map(s => s.strokeLength)) * 100) / 100 : 0;
    const avgBladeArcM = validAngleStrokes.length > 0
      ? Math.round(meanOf(validAngleStrokes.map(s => s.bladeArcM)) * 100) / 100 : 0;
    const arcCVPct = (() => {
      // Steady strokes only — drills (catch placement, square blades,
      // pause-at-arms-away) deliberately change arc length; lumping them
      // into "consistency" makes a clean session look noisy. We also
      // RATE-NORMALISE: arc legitimately shrinks at higher rates, so a
      // session that ramps from 18 → 32 spm shouldn't be flagged as
      // inconsistent for following the rate. See rateNormalisedArcCV.
      const steady = validAngleStrokes.filter(isSteady);
      const arcs = steady.map(s => s.arcDeg);
      const spms = steady.map(s => s.instantSpm);
      return rateNormalisedArcCV(arcs, spms);
    })();

    // ── Oar-height / feather averages across strokes that have valid indices ─
    // oarHeightValid is set on the strokes array by the height/feather pass.
    // When false (no oar signal), every per-stroke metric is meaningless and
    // the UI should render "—" instead of fake values.
    const oarHeightValid = (strokes as unknown as { oarHeightValid?: boolean }).oarHeightValid === true;
    const heightStrokes = oarHeightValid
      ? strokes.filter(s => s.catchIndex >= 0 && s.finishIndex >= 0)
      : [];
    // Feather uses -1 sentinel for "skipped" so we don't average over zeros.
    const featherStrokes = heightStrokes.filter(s => s.featherDeg >= 0);
    const avgCatchHeightDeg  = heightStrokes.length > 0
      ? Math.round(meanOf(heightStrokes.map(s => s.catchHeightDeg))  * 10) / 10 : 0;
    const avgFinishHeightDeg = heightStrokes.length > 0
      ? Math.round(meanOf(heightStrokes.map(s => s.finishHeightDeg)) * 10) / 10 : 0;
    const avgTapDownDeg      = heightStrokes.length > 0
      ? Math.round(meanOf(heightStrokes.map(s => s.tapDownDeg))      * 10) / 10 : 0;
    // Tap-down TIME: average over strokes with a measurable extract→feather
    // crossing (sentinel -1 filtered out). Reported in seconds.
    const tapTimeStrokes = strokes.filter(s => s.tapDownTimeS >= 0);
    const avgTapDownTimeS = tapTimeStrokes.length >= 3
      ? Math.round(meanOf(tapTimeStrokes.map(s => s.tapDownTimeS)) * 1000) / 1000 : 0;
    const tapDownTimeStrokeCount = tapTimeStrokes.length;
    const avgFeatherDeg      = featherStrokes.length > 0
      ? Math.round(meanOf(featherStrokes.map(s => s.featherDeg))     * 10) / 10 : 0;

    // ── Drive duty cycle + force flatness + feather/square sequencing ─────
    // Aggregates over strokes that actually have valid catch/finish indices.
    // Reference for the drive% target: Labbé et al. 2019 (Physics of rowing
    // oars), citing a ~40 % drive / 60 % recovery split for elite rowing,
    // and "a good rowing stroke corresponds to a force profile as constant
    // as possible" — i.e. mean(force)/peak(force) → 1.
    const drivePctStrokes = strokes.filter(s => s.drivePct > 0);
    const avgDrivePct = drivePctStrokes.length > 0
      ? Math.round(meanOf(drivePctStrokes.map(s => s.drivePct)) * 10) / 10 : 0;
    const flatnessStrokes = strokes.filter(s => s.driveForceFlatness >= 0);
    const avgForceFlatness = flatnessStrokes.length > 0
      ? Math.round(meanOf(flatnessStrokes.map(s => s.driveForceFlatness)) * 1000) / 1000 : 0;
    // Feather/square sequencing — only strokes where the rower is actually
    // feathering will have non-sentinel values. Sentinel = -999.
    const featherLagStrokes  = strokes.filter(s => s.featherLagS  > -900);
    const squareLeadStrokes  = strokes.filter(s => s.squareLeadS > -900);
    const avgFeatherLagS = featherLagStrokes.length > 0
      ? Math.round(meanOf(featherLagStrokes.map(s => s.featherLagS)) * 1000) / 1000 : 0;
    const avgSquareLeadS = squareLeadStrokes.length > 0
      ? Math.round(meanOf(squareLeadStrokes.map(s => s.squareLeadS)) * 1000) / 1000 : 0;
    const sequencingValid = featherLagStrokes.length >= 3 && squareLeadStrokes.length >= 3;
    // Stroke-to-stroke variability of catch height — high CV = inconsistent
    // handle height at the catch.
    const heightCVPct = (() => {
      // Steady strokes only — see steadyStrokes comment above.
      const vals = heightStrokes.filter(isSteady).map(s => s.catchHeightDeg);
      if (vals.length === 0) return 0;
      const m = meanOf(vals); const s = stdOf(vals, m);
      return m > 0 ? Math.round((s / m) * 1000) / 10 : 0;
    })();

    // ── Instantaneous SPM chart (per-stroke) ──
    // Rolling 5-stroke average for smoothness
    const spmData: { time: number; instantSpm: number; rollingAvgSpm: number }[] = strokes
      .slice(1) // first stroke has no previous → duration=0
      .map((s, i, arr) => {
        const window = arr.slice(Math.max(0, i-4), i+1);
        const rollingAvgSpm = window.reduce((a, v) => a + v.instantSpm, 0) / window.length;
        return { time: s.time, instantSpm: s.instantSpm, rollingAvgSpm };
      });

    // ── 60 s bucket SPM (for overview) ──
    const bucketSize = 60;
    const numBuckets = Math.ceil(totalDuration / bucketSize);
    const bucketSpm: { time: number; spm: number; isActive: number }[] = [];
    for (let b = 0; b < numBuckets; b++) {
      const bs = b * bucketSize, be = bs + bucketSize;
      let activeSecs = bucketSize;
      for (const rs of restSegments) {
        const ov = Math.min(be, rs.end) - Math.max(bs, rs.start);
        if (ov > 0) activeSecs -= ov;
      }
      const inB = strokes.filter(s => s.time >= bs && s.time < be).length;
      bucketSpm.push({
        time: bs + bucketSize / 2,
        spm: activeSecs > 5 ? Math.round(inB / (activeSecs / 60)) : 0,
        isActive: activeSecs > 5 ? 1 : 0,
      });
    }

    // ── Correlation ──
    const n = data.length;
    let s1=0,s2=0,s1q=0,s2q=0,p=0;
    for (const d of data) { s1+=d.s1mag; s2+=d.s2mag; s1q+=d.s1mag**2; s2q+=d.s2mag**2; p+=d.s1mag*d.s2mag; }
    const cNum = p - s1*s2/n;
    const cDen = Math.sqrt((s1q-s1**2/n)*(s2q-s2**2/n));
    const correlation = cDen===0 ? 0 : Math.max(0, Math.min(1, cNum/cDen));

    // ── Consistency & insight metrics ──
    // CV (coefficient of variation) is computed over STEADY strokes only —
    // strokes outside rest/drill windows whose SPM is within ±2.5 spm of
    // the local rolling median. This isolates "is the rower holding a
    // steady stroke?" from "is the rower deliberately changing what they're
    // doing?" (drills, rate ramps, transitions). Means and totals still use
    // the full active set so headline numbers aren't skewed.
    const activeSpmVals = strokes.slice(1).map(s => s.instantSpm).filter(v => v > 0 && v < 60);
    const steadySpmVals   = steadyStrokes.map(s => s.instantSpm).filter(v => v > 0 && v < 60);
    const steadyForceVals = steadyStrokes.map(s => s.peakForce);
    const steadySymVals   = steadyStrokes.map(s => s.symmetry * 100);
    const symVals         = strokes.map(s => s.symmetry * 100);

    const spmMean  = meanOf(steadySpmVals);
    const spmStd   = stdOf(steadySpmVals, spmMean);
    const spmCV    = spmMean > 0 ? (spmStd / spmMean) * 100 : 0;

    const forceMean = meanOf(steadyForceVals);
    const forceStd  = stdOf(steadyForceVals, forceMean);
    const forceCV   = forceMean > 0 ? (forceStd / forceMean) * 100 : 0;

    // Mean symmetry over ALL strokes (a headline number, not a CV) — drills
    // affect symmetry too but the rower wants the honest session average.
    // Only meaningful when both oars carry a sensor (see `canMeasureSymmetry`).
    const symmetryMeasurable = canMeasureSymmetry(boatConfig);
    const avgSymmetry = symmetryMeasurable ? meanOf(symVals) : 0;
    // Force-mean for piece-level deltas downstream needs to be a session-wide
    // mean, not the steady-only mean used for CV.
    const sessionForceMean = meanOf(strokes.map(s => s.peakForce));

    // Force trend (fatigue): linear regression of peakForce over time
    const forceReg = linReg(strokes.map(s => [s.time, s.peakForce] as [number, number]));
    const forceAtStart = forceReg.intercept + forceReg.slope * (strokes[0]?.time ?? 0);
    const forceAtEnd   = forceReg.intercept + forceReg.slope * (strokes[strokes.length - 1]?.time ?? 0);
    const forceTrendPct = forceAtStart > 0 ? ((forceAtEnd - forceAtStart) / forceAtStart) * 100 : 0;

    // Symmetry trend
    const symReg = linReg(strokes.map(s => [s.time, s.symmetry * 100] as [number, number]));
    const symAtStart = symReg.intercept + symReg.slope * (strokes[0]?.time ?? 0);
    const symAtEnd   = symReg.intercept + symReg.slope * (strokes[strokes.length - 1]?.time ?? 0);
    const symTrendPct = symAtStart > 0 ? symAtEnd - symAtStart : 0;

    // Per-stroke force data (for chart + trend line)
    const forceByStroke = strokes.map(s => ({
      time: s.time,
      strokeNumber: s.strokeNumber,
      force: s.peakForce,
      trend: forceReg.intercept + forceReg.slope * s.time,
    }));

    // Per-stroke symmetry data
    const symByStroke = strokes.map(s => ({
      time: s.time,
      symmetry: s.symmetry * 100,
      trend: symReg.intercept + symReg.slope * s.time,
    }));

    // Popup detection: a "popup" = 3+ consecutive strokes above 24 spm
    let popupCount = 0, popupStrokeCount = 0;
    let popupRun = 0;
    const popupEvents: { startTime: number; endTime: number; strokeCount: number; avgSpm: number; peakSpm: number }[] = [];
    let popupBuffer: Stroke[] = [];
    for (const s of strokes) {
      if (s.instantSpm > 24) { popupRun++; popupStrokeCount++; popupBuffer.push(s); }
      else {
        if (popupRun >= 3) {
          popupCount++;
          const avgSpm = popupBuffer.reduce((a, x) => a + x.instantSpm, 0) / popupBuffer.length;
          const peakSpm = Math.max(...popupBuffer.map(x => x.instantSpm));
          popupEvents.push({ startTime: popupBuffer[0].time, endTime: popupBuffer[popupBuffer.length-1].time, strokeCount: popupBuffer.length, avgSpm, peakSpm });
        }
        popupRun = 0; popupBuffer = [];
      }
    }
    if (popupRun >= 3) {
      popupCount++;
      const avgSpm = popupBuffer.reduce((a, x) => a + x.instantSpm, 0) / popupBuffer.length;
      const peakSpm = Math.max(...popupBuffer.map(x => x.instantSpm));
      popupEvents.push({ startTime: popupBuffer[0].time, endTime: popupBuffer[popupBuffer.length-1].time, strokeCount: popupBuffer.length, avgSpm, peakSpm });
    }

    // ── Session pieces: use all non-active boundaries as piece separators ──
    // allBreaks = rest + drill segments sorted by start time
    const allBreaks = [...restSegments, ...drillSegments].sort((a, b) => a.start - b.start);
    const inDrill   = (t: number) => drillSegments.some(s => t >= s.start && t <= s.end);

    const activeWindows: { start: number; end: number }[] = [];
    let cursor = 0;
    for (const br of allBreaks) {
      if (br.start - cursor > 15) activeWindows.push({ start: cursor, end: br.start });
      cursor = br.end;
    }
    if (totalDuration - cursor > 15) activeWindows.push({ start: cursor, end: totalDuration });

    const rawPieces = activeWindows.length > 0 ? activeWindows : [{ start: 0, end: totalDuration }];

    const MIN_PIECE_STROKES = 5;
    const rowingPhases = rawPieces
      .map((win) => {
        const ph = strokes.filter(s => s.time >= win.start && s.time < win.end);
        const phSpm   = ph.slice(1).map(s => s.instantSpm).filter(v => v > 0 && v < 60);
        const phArcs  = ph.map(s => s.arcDeg).filter(v => v > 0);
        const phForce = ph.map(s => s.peakForce);
        const phSym   = ph.map(s => s.symmetry * 100);
        const avgRate  = phSpm.length  > 0 ? meanOf(phSpm)   : 0;
        const avgArc   = phArcs.length  > 0 ? meanOf(phArcs)  : 0;
        const avgForce = phForce.length > 0 ? meanOf(phForce) : 0;
        const avgSym   = phSym.length  > 0 ? meanOf(phSym)   : 0;
        // Per-piece consistency around the piece mean (CV%). When the athlete
        // sets a target (consumed downstream in the UI), the table switches to
        // RMS-deviation-from-target instead — both numbers are derived here so
        // either can be displayed without re-walking the strokes.
        const spmStdP = phSpm.length  > 1 ? stdOf(phSpm,  avgRate) : 0;
        const spmCV   = avgRate > 0 ? Math.round((spmStdP / avgRate) * 1000) / 10 : 0;
        // Arc CV is RATE-NORMALISED within the piece — arcs that legitimately
        // shrink as the rate climbs don't get scored as inconsistent. Aligned
        // (arc, spm) pairs are built from the same stroke slice so a missing
        // first-stroke instantSpm doesn't desync the regression.
        const arcRatePairs = ph.slice(1)
          .map(s => ({ arc: s.arcDeg, spm: s.instantSpm }))
          .filter(p => p.arc > 0 && p.spm > 0 && p.spm < 60);
        const arcCV = rateNormalisedArcCV(
          arcRatePairs.map(p => p.arc),
          arcRatePairs.map(p => p.spm),
        );
        const forceVsSession = sessionForceMean > 0 ? ((avgForce - sessionForceMean) / sessionForceMean) * 100 : 0;
        const rateDelta = spmMean > 0 ? avgRate - spmMean : 0;
        const durationMin = (win.end - win.start) / 60;
        return {
          segType: "rowing" as const,
          label: "",
          timeRange: `${formatTime(win.start)}–${formatTime(win.end)}`,
          durationMin: Math.round(durationMin * 10) / 10,
          startTime: win.start, endTime: win.end,
          strokeCount: ph.length,
          avgRate:  Math.round(avgRate * 10) / 10,
          avgArc:   Math.round(avgArc * 10) / 10,
          spmCV, arcCV,
          // Per-piece arrays — kept so the UI can recompute RMSE-around-target
          // when the athlete enters a planned rate / arc for the piece.
          spmSamples: phSpm,
          arcSamples: phArcs,
          avgForce: Math.round(avgForce * 1000) / 1000,
          avgSym:   Math.round(avgSym * 10) / 10,
          forceVsSession: Math.round(forceVsSession * 10) / 10,
          rateDelta: Math.round(rateDelta * 10) / 10,
        };
      })
      .filter(ph => ph.strokeCount >= MIN_PIECE_STROKES);

    // Drill phases
    const drillPhases = drillSegments
      .filter(seg => (seg.end - seg.start) >= DRILL_MIN_DURATION)
      .map(seg => {
        const durationMin = (seg.end - seg.start) / 60;
        return {
          segType: "drill" as const,
          label: "",
          timeRange: `${formatTime(seg.start)}–${formatTime(seg.end)}`,
          durationMin: Math.round(durationMin * 10) / 10,
          startTime: seg.start, endTime: seg.end,
          strokeCount: 0,
          avgRate: 0, avgArc: 0, spmCV: 0, arcCV: 0,
          spmSamples: [] as number[], arcSamples: [] as number[],
          avgForce: 0, avgSym: 0, forceVsSession: 0, rateDelta: 0,
        };
      });

    // Merge and sort by start time, assign numbered labels per type
    const allPhasesSorted = [...rowingPhases, ...drillPhases]
      .sort((a, b) => a.startTime - b.startTime);

    let pieceNum = 0, drillNum = 0;
    const phases = allPhasesSorted.map(p => {
      if (p.segType === "rowing") { pieceNum++; return { ...p, label: `Piece ${pieceNum}`, pieceNumber: pieceNum }; }
      else                        { drillNum++;  return { ...p, label: `Drill ${drillNum}`,  pieceNumber: 0 }; }
    });

    // Keep inDrill in scope for use below
    void inDrill;

    // ── Deviation analysis: inside vs outside 18–22 band ──
    const bandIn    = strokes.slice(1).filter(s => s.instantSpm >= 18 && s.instantSpm <= 22);
    const bandBelow = strokes.slice(1).filter(s => s.instantSpm > 0 && s.instantSpm < 18);
    const bandAbove = strokes.slice(1).filter(s => s.instantSpm > 22);
    const deviationGroups = [
      { label: "< 18 spm", strokes: bandBelow, color: CHART_COLORS.gray },
      { label: "18–22 spm (target)", strokes: bandIn, color: CHART_COLORS.blue },
      { label: "> 22 spm", strokes: bandAbove, color: CHART_COLORS.orange },
    ].map(g => ({
      label: g.label,
      color: g.color,
      count: g.strokes.length,
      pct: activeSpmVals.length > 0 ? Math.round(g.strokes.length / activeSpmVals.length * 100) : 0,
      avgForce: g.strokes.length > 0 ? meanOf(g.strokes.map(s => s.peakForce)) : 0,
      avgSym:   g.strokes.length > 0 ? meanOf(g.strokes.map(s => s.symmetry * 100)) : 0,
      forceVsSession: g.strokes.length > 0 && sessionForceMean > 0
        ? ((meanOf(g.strokes.map(s => s.peakForce)) - sessionForceMean) / sessionForceMean) * 100 : 0,
    }));

    // SPM distribution
    const SPM_BANDS = [
      { band: "< 16",  min: 0,  max: 16 },
      { band: "16–18", min: 16, max: 18 },
      { band: "18–20", min: 18, max: 20 },
      { band: "20–22", min: 20, max: 22 },
      { band: "22–24", min: 22, max: 24 },
      { band: "24–26", min: 24, max: 26 },
      { band: "> 26",  min: 26, max: 999 },
    ];
    const spmDistribution = SPM_BANDS.map(b => ({
      band: b.band,
      count: activeSpmVals.filter(v => v >= b.min && v < b.max).length,
      pct: activeSpmVals.length > 0
        ? Math.round(activeSpmVals.filter(v => v >= b.min && v < b.max).length / activeSpmVals.length * 100)
        : 0,
      isTarget: b.min >= 18 && b.max <= 22,
    }));

    // Steady-state fraction (18–22 spm)
    const steadyPct = activeSpmVals.length > 0
      ? (activeSpmVals.filter(v => v >= 18 && v <= 22).length / activeSpmVals.length) * 100
      : 0;

    // ── Auto-generated insights ──
    const insights = generateInsights({
      // The CV-based insight now reports the steady-stroke count it was
      // actually computed over — not the larger active count — so the
      // "across N strokes" phrase matches the math.
      spmCV, activeSpmCount: steadyStrokeCount, steadyPct,
      forceCV, forceTrendPct, avgSymmetry, symTrendPct,
      symmetryMeasurable,
      popupCount, popupStrokeCount,
      avgDrivePct, avgForceFlatness, flatnessStrokeCount: flatnessStrokes.length,
      avgFeatherLagS, avgSquareLeadS, sequencingValid,
    });

    return {
      duration: totalDuration, points: data.length, sampleRate,
      strokeCount: strokeCountOverride, avgStrokeRate, strokeCountSource,
      symmetryScore: symmetryMeasurable ? correlation * 100 : undefined,
      symmetryMeasurable,
      peakAcceleration: Math.max(...data.map(d => Math.max(d.s1mag, d.s2mag))),
      strokes, spmData, bucketSpm,
      restSegments, totalRestTime, totalActiveTime,
      // consistency
      spmCV, forceCV, avgSymmetry, forceTrendPct, symTrendPct,
      forceByStroke, symByStroke, spmDistribution, steadyPct,
      popupCount, popupEvents, insights,
      phases, deviationGroups,
      drillSegments, totalDrillTime,
      avgCatchAngle, avgFinishAngle, avgArcDeg, avgStrokeLength, avgBladeArcM, arcCVPct,
      avgCatchHeightDeg, avgFinishHeightDeg, avgTapDownDeg, avgTapDownTimeS, tapDownTimeStrokeCount, avgFeatherDeg, heightCVPct,
      avgDriveSec, avgRecoverySec, driveRecoveryRatio, featherCVPct,
      avgDrivePct, avgForceFlatness, flatnessStrokeCount: flatnessStrokes.length,
      avgFeatherLagS, avgSquareLeadS, sequencingValid,
      // Device-truth metrics from NK SpeedCoach (optional — present only when
      // an NK CSV was uploaded with the session). Drives extra KPI cards and
      // the per-stroke pace/SPM charts in the NK panel.
      nkDistanceM:         nkDerived?.totalDistanceM,
      nkDistancePerStroke: nkDerived?.distancePerStroke,
      nkAvgSpeedMs:        nkDerived?.avgSpeedMs,
      nkAvgPer500s:        nkDerived?.avgPer500s,
      nkAvgDriveLengthM:   nkDerived?.avgDriveLengthM,
      driveRecoveryFromDevice, catchAngleFromDevice,
      avgBoatSyncR, avgCatchImpact, avgRecoveryCV, boatSyncValid,
      oarHeightValid,
      avgPeakForce: sessionForceMean,
      steadyStrokeCount,
      inboardM: INBOARD_M,
      outboardM: OUTBOARD_M,
    };
  }, [data, boatConfig.side, boatConfig.riggerPosition, boatConfig.inboardCm, boatConfig.oarLength, boatConfig.oarSensorMode, boatConfig.oarSensors, boatConfig.seatNumber]);

  const liveChartData   = useMemo(() => data ? downsample(data, MAX_CHART_POINTS) : [], [data]);
  const liveScatterData = useMemo(() => {
    if (!data) return [];
    const step = Math.max(1, Math.floor(data.length / 1000));
    return data.filter((_, i) => i % step === 0);
  }, [data]);

  // Effective dashboard inputs — prefer live computation (fresh upload or
  // re-uploaded past workout), fall back to the saved snapshot when viewing
  // a past workout that has no raw waveform but does have a `full` snapshot.
  const stats       = liveStats     ?? (savedFull?.stats as typeof liveStats) ?? null;
  const chartData   = liveStats     ? liveChartData   : (savedFull?.chartData   ?? []);
  const scatterData = liveStats     ? liveScatterData : (savedFull?.scatterData ?? []);

  // ── Account sync ──────────────────────────────────────────────────────────
  const syncAccount = useCallback(async () => {
    if (!isSignedIn) return;
    try {
      const [meRaw, saved, team, teams] = await Promise.all([getMe(), listSessions(), getMyTeam(), getAllMyTeams()]);
      let me = meRaw;
      // First-time users come back with an empty displayName, which makes them appear as their
      // Clerk user id (e.g. "user_3E5…") in team rosters. Auto-seed it from Clerk profile data.
      if (!me.displayName && clerkUser) {
        const seed =
          [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ").trim() ||
          clerkUser.username ||
          clerkUser.emailAddresses?.[0]?.emailAddress?.split("@")[0] ||
          "";
        if (seed) {
          try { me = await updateMe({ displayName: seed }); } catch { /* non-critical */ }
        }
      }
      setAccountUser(me);
      setSavedIds(new Set(saved.map(s => s.id)));
      setSessionVisibility(new Map(saved.map(s => [s.id, s.visibility as "private" | "team"])));
      setSessionTeamMap(new Map(saved.map(s => [s.id, s.teamId])));
      setTeamInfo(team);
      setAllTeams(teams);
      // Fetch team-shared sessions only if I'm a coach (per-team role) or head coach
      // on the active team. Account-level role is no longer used to gate this.
      const activeTeamEntry = team ? teams.find(t => t.team.id === team.team.id) : undefined;
      const canSeeTeamSessions = !!team && !!activeTeamEntry && (
        activeTeamEntry.myRole === "coach" || activeTeamEntry.team.createdBy === me.clerkUserId
      );
      if (canSeeTeamSessions) {
        const ts = await getTeamSessions();
        setTeamSessions(ts);
      } else {
        setTeamSessions([]);
      }
      // Hydrate the sessions list with saved summaries for any session not already
      // loaded in this browser tab (i.e. on page refresh the list refills).
      if (saved.length > 0) {
        setSessions(prev => {
          const existingIds = new Set(prev.map(s => s.id));
          const fromAccount: SessionRecord[] = saved
            .filter(s => !existingIds.has(s.id))
            .reverse() // newest first (DB returns oldest-first)
            .map(s => ({
              id: s.id,
              fileName: s.fileName,
              description: s.description ?? "",
              data: [],
              deviceLabels: ["Sensor 1", "Sensor 2"] as [string, string],
              boatConfig: (s.boatConfig as BoatConfig) ?? DEFAULT_BOAT_CONFIG,
              fromAccount: true,
              createdAt: s.createdAt,
              summary: s.summary,
            }));
          // Put account sessions before any locally-uploaded ones in this tab
          return [...fromAccount, ...prev];
        });
      }
    } catch { /* non-critical */ }
  }, [isSignedIn]);

  useEffect(() => { syncAccount(); }, [syncAccount]);

  // Persist last-used boat config so the next upload is pre-filled.
  useEffect(() => { saveLastBoatConfig(boatConfig); }, [boatConfig]);
  // Invalidate react-query cache when account user changes
  useEffect(() => { queryClient.invalidateQueries(); }, [accountUser?.clerkUserId, queryClient]);

  const saveSessionToAccount = useCallback(async (session: typeof sessions[number], visibility: "private" | "team" = "private") => {
    if (!isSignedIn) return;
    try {
      const saved = await apiSaveSession({
        id: session.id,
        fileName: session.fileName,
        description: session.description,
        boatConfig: session.boatConfig,
        summary: session.summary,
        visibility,
        dataPoints: session.data.length,
      });
      setSavedIds(prev => new Set([...prev, session.id]));
      setSessionVisibility(prev => new Map([...prev, [session.id, visibility]]));
      // Keep the per-session team map in sync so the Past Workouts team selector
      // appears immediately (without waiting for a full re-sync).
      setSessionTeamMap(prev => new Map([...prev, [session.id, saved.teamId]]));
      toast({ title: "Saved to account", description: session.fileName });
    } catch (e: unknown) {
      toast({ title: "Save failed", description: e instanceof Error ? e.message : "Try again", variant: "destructive" });
    }
  }, [isSignedIn, toast]);
  saveSessionRef.current = saveSessionToAccount;

  // Per-piece targets are scoped to ONE workout — clear them whenever the
  // active workout changes so a target like "24 spm for Piece 1" doesn't
  // silently carry over to a different file the user just opened.
  useEffect(() => {
    setPieceTargets({});
  }, [activeSessionId]);

  // Once the active session has full analysis stats AND is already saved, push
  // an enriched summary (including insights) back to the server and patch our
  // local sessions list so the Past Workouts tab can render per-workout insights.
  useEffect(() => {
    // Only auto-push the enriched snapshot when we have FRESH computed
    // stats — viewing a past workout (where stats came from savedFull)
    // must not overwrite the server copy with itself.
    if (!isSignedIn || !activeSessionId || !liveStats || !activeSession) return;
    if (!savedIds.has(activeSessionId)) return;
    const s = liveStats;
    const enriched: SessionRecord["summary"] = {
      duration:        s.duration,
      strokeCount:     s.strokeCount,
      avgRate:         s.avgStrokeRate,
      symmetryScore:   s.symmetryScore,
      symmetryMeasurable: s.symmetryMeasurable,
      avgTapDownTimeS: s.avgTapDownTimeS,
      tapDownTimeStrokeCount: s.tapDownTimeStrokeCount,
      avgDrivePct:     s.avgDrivePct,
      avgForceFlatness: s.avgForceFlatness,
      flatnessStrokeCount: s.flatnessStrokeCount,
      avgFeatherLagS:  s.avgFeatherLagS,
      avgSquareLeadS:  s.avgSquareLeadS,
      sequencingValid: s.sequencingValid,
      forceCV:         s.forceCV,
      spmCV:           s.spmCV,
      forceTrendPct:   s.forceTrendPct,
      popupCount:      s.popupCount,
      avgArcDeg:       s.avgArcDeg,
      avgStrokeLength: s.avgStrokeLength,
      avgCatchAngle:   s.avgCatchAngle,
      avgFinishAngle:  s.avgFinishAngle,
      avgPeakForce:    s.avgPeakForce,
      insights:        s.insights,
      series: {
        spm:      s.spmData,
        force:    s.forceByStroke,
        symmetry: s.symByStroke,
        angles:   s.strokes
          .filter(st => st.arcDeg > 0)
          .map(st => ({ time: st.time, catchAngle: st.catchAngle, finishAngle: st.finishAngle, arcDeg: st.arcDeg })),
        rest:     s.restSegments,
        drill:    s.drillSegments,
      },
      // Full dashboard snapshot — everything the dashboard render reads, so
      // re-opening this past workout shows the IDENTICAL screen. We persist
      // the downsampled chartData / scatterData (same versions the live
      // dashboard charts already render against) rather than the multi-MB
      // raw waveform.
      full: {
        stats: s,
        chartData:   liveChartData,
        scatterData: liveScatterData,
        deviceLabels,
        fitMeta: activeSession.fitMeta,
        nkMeta:  activeSession.nkMeta,
      },
    };
    const existing = activeSession.summary;
    // Only push when the snapshot is missing or stroke count changed materially.
    if (existing.full && existing.insights && existing.series && existing.strokeCount === enriched.strokeCount) return;
    const visibility = sessionVisibility.get(activeSessionId) ?? "private";
    apiSaveSession({
      id: activeSessionId,
      fileName: activeSession.fileName,
      description: activeSession.description,
      boatConfig: activeSession.boatConfig,
      summary: enriched,
      visibility,
      dataPoints: activeSession.data.length,
    }).then(() => {
      setSessions(prev => prev.map(s => s.id === activeSessionId ? { ...s, summary: enriched } : s));
    }).catch(() => { /* non-critical; will retry next render cycle */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSignedIn, activeSessionId, stats, savedIds]);

  const toggleVisibility = useCallback(async (sessionId: string) => {
    if (!isSignedIn) return;
    const current = sessionVisibility.get(sessionId) ?? "private";
    const next: "private" | "team" = current === "private" ? "team" : "private";
    try {
      await apiSetVisibility(sessionId, next);
      setSessionVisibility(prev => new Map([...prev, [sessionId, next]]));
      toast({ title: next === "team" ? "Shared with team" : "Set to private" });
    } catch { /* ignore */ }
  }, [isSignedIn, sessionVisibility, toast]);

  // Re-assign a past workout to a different team (must be one the user belongs to).
  // Server validates membership; we update local state on success.
  const changeSessionTeam = useCallback(async (sessionId: string, teamId: string | null) => {
    if (!isSignedIn) return;
    try {
      await apiSetSessionTeam(sessionId, teamId);
      setSessionTeamMap(prev => new Map([...prev, [sessionId, teamId]]));
      const teamName = teamId ? (allTeams.find(t => t.team.id === teamId)?.team.name ?? "team") : null;
      toast({ title: teamName ? `Shared with ${teamName}` : "Removed from team" });
    } catch (e: unknown) {
      toast({ title: "Couldn't change team", description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    }
  }, [isSignedIn, allTeams, toast]);

  // Attach a Garmin / FIT file to an existing accelerometer session
  const attachFitToSession = useCallback(async (sessionId: string, file: File) => {
    try {
      const result = await parseFitFile(file);
      setSessions(prev => prev.map(s => s.id === sessionId ? { ...s, fitMeta: result.meta } : s));
      const flags = [
        result.meta.hasHeartRate && "Heart rate",
        result.meta.hasGps && "GPS pace",
        result.meta.hasStrokeRate && "Stroke rate",
      ].filter(Boolean).join(", ");
      toast({ title: "Garmin data attached", description: flags || "FIT file loaded" });
    } catch {
      toast({ title: "Could not read FIT file", description: "Make sure it is a valid Garmin export.", variant: "destructive" });
    }
  }, [toast]);

  const removeSession = async (id: string) => {
    setSessions(prev => prev.filter(s => s.id !== id));
    if (activeSessionId === id) setActiveSessionId(null);
    if (savedIds.has(id) && isSignedIn) {
      await apiDeleteSession(id).catch(() => {});
      setSavedIds(prev => { const n = new Set(prev); n.delete(id); return n; });
      setSessionVisibility(prev => { const n = new Map(prev); n.delete(id); return n; });
    }
  };

  // ── Past-workout charts view ──────────────────────────────────────────────
  // When the active session is a saved past workout with no raw data but does
  // have stored chart series, render a read-only viewer with the main charts.
  if (activeSession && activeSession.fromAccount && activeSession.data.length === 0 && activeSession.summary.series && !savedFull) {
    const sm     = activeSession.summary;
    const series = sm.series!;
    const dateStr = activeSession.createdAt
      ? new Date(activeSession.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
      : null;
    return (
      <div className="container mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-4 sm:space-y-6 max-w-7xl">
        {/* Header */}
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-3 min-w-0">
            <Button variant="ghost" size="sm" onClick={() => { setActiveSessionId(null); setActiveTab("past"); }}>
              ← Past Workouts
            </Button>
            <div className="min-w-0">
              <h1 className="text-base sm:text-lg font-semibold truncate">{activeSession.fileName.replace(/\.[^/.]+$/, "")}</h1>
              {dateStr && <p className="text-xs text-muted-foreground">{dateStr}</p>}
            </div>
          </div>
          <label className="relative cursor-pointer">
            <input type="file" accept=".xlsx,.xls,.csv,.fit" className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              onChange={ev => {
                const f = ev.target.files?.[0];
                if (!f) return;
                ev.target.value = "";
                setSessions(prev => prev.filter(x => x.id !== activeSession.id));
                setActiveSessionId(null);
                setActiveTab("upload");
              }} />
            <Button variant="outline" size="sm" asChild={false}>
              <span><UploadCloud className="h-4 w-4 mr-2" /> Re-upload for full analysis</span>
            </Button>
          </label>
        </div>

        {/* Boat config summary */}
        <div className="text-xs text-muted-foreground bg-card border rounded-lg px-4 py-2.5">
          {boatConfigLabel(activeSession.boatConfig)}
          {activeSession.description && <span className="ml-2 italic">· {activeSession.description}</span>}
        </div>

        {/* KPI grid — same metrics as the past card */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-3">
          {[
            { label: "Duration",  value: formatDuration(sm.duration) },
            { label: "Strokes",   value: sm.strokeCount.toLocaleString() },
            { label: "Avg Rate",  value: `${sm.avgRate.toFixed(1)} spm` },
            { label: "Fatigue",   value: sm.forceTrendPct !== undefined ? `${sm.forceTrendPct > 0 ? "+" : ""}${sm.forceTrendPct.toFixed(0)}%` : "—" },
            { label: "Avg Arc",   value: sm.avgArcDeg ? `${sm.avgArcDeg.toFixed(1)}°` : "—" },
            { label: "Stroke Len", value: sm.avgStrokeLength ? `${Math.round(sm.avgStrokeLength * 100)} cm` : "—" },
            { label: "Avg Force", value: sm.avgPeakForce ? sm.avgPeakForce.toFixed(2) : "—" },
            { label: "Catch",     value: sm.avgCatchAngle !== undefined ? `${sm.avgCatchAngle.toFixed(1)}°` : "—" },
            { label: "Finish",    value: sm.avgFinishAngle !== undefined ? `${sm.avgFinishAngle.toFixed(1)}°` : "—" },
            ...(sm.symmetryMeasurable === false
              ? []
              : [{ label: "Symmetry",  value: sm.symmetryScore !== undefined ? `${sm.symmetryScore.toFixed(0)}%` : "—", help: "Port-vs-starboard balance. Requires a sensor on both a port and a starboard oar — hidden when only one oar is instrumented." }]),
            { label: "Force CV",  value: sm.forceCV !== undefined ? `${sm.forceCV.toFixed(1)}%` : "—", help: "Coefficient of Variation in peak drive force across strokes (std ÷ mean). Lower = more consistent power. <15% is excellent." },
            { label: "Rate CV",   value: sm.spmCV !== undefined ? `${sm.spmCV.toFixed(1)}%` : "—", help: "Coefficient of Variation in stroke rate (std ÷ mean). Lower = steadier rhythm. <8% is excellent." },
          ].map(k => (
            <Card key={k.label}>
              <CardContent className="p-3">
                <p className="text-[10px] text-muted-foreground font-medium uppercase tracking-wide" title={k.help}>{k.label}</p>
                <p className="text-sm font-bold mt-1 text-primary">{k.value}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Stroke rate chart */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Stroke Rate Per Stroke (Instantaneous SPM)</CardTitle>
            <CardDescription>Dots = individual strokes · blue line = 5-stroke rolling average. Dashed lines: 18 and 22 spm.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-[280px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={series.spm} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="time" type="number" domain={["dataMin","dataMax"]} tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                  <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" domain={[0, (m: number) => Math.max(32, Math.ceil(m / 2) * 2)]} />
                  <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid hsl(var(--border))", fontSize: 11 }}
                    labelFormatter={v => `Time: ${formatClockTime(Number(v))}`}
                    formatter={(v: number, name: string) => [`${v.toFixed(1)} spm`, name === "instantSpm" ? "Stroke" : "5-stroke avg"]} />
                  {series.rest.map((seg, i) => <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.5} strokeOpacity={0} />)}
                  {series.drill.map((seg, i) => <ReferenceArea key={`d${i}`} x1={seg.start} x2={seg.end} fill="rgb(251 146 60)" fillOpacity={0.15} strokeOpacity={0} />)}
                  <ReferenceLine y={18} stroke={CHART_COLORS.green}  strokeDasharray="5 3" strokeOpacity={0.7} />
                  <ReferenceLine y={22} stroke={CHART_COLORS.orange} strokeDasharray="5 3" strokeOpacity={0.7} />
                  <Scatter dataKey="instantSpm" name="instantSpm" fill={CHART_COLORS.blue} fillOpacity={0.35} isAnimationActive={false} />
                  <Line dataKey="rollingAvgSpm" name="rollingAvgSpm" stroke={CHART_COLORS.blue} strokeWidth={2} dot={false} isAnimationActive={false} connectNulls />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* Force fatigue + Symmetry charts side-by-side */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Force Per Stroke — Fatigue Trend</CardTitle>
              <CardDescription>Peak |a| per stroke. Orange line = linear trend.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-[240px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={series.force} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis dataKey="time" type="number" domain={["dataMin","dataMax"]} tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                    <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                    <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid hsl(var(--border))", fontSize: 11 }}
                      labelFormatter={v => `Time: ${formatClockTime(Number(v))}`}
                      formatter={(v: number, name: string) => [v.toFixed(3), name === "force" ? "Peak force" : "Trend"]} />
                    {series.rest.map((seg, i) => <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.4} strokeOpacity={0} />)}
                    <Scatter dataKey="force" name="force" fill={CHART_COLORS.blue} fillOpacity={0.3} isAnimationActive={false} />
                    <Line dataKey="trend" name="trend" stroke={CHART_COLORS.orange} strokeWidth={2} dot={false} isAnimationActive={false} connectNulls />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

          {sm.symmetryMeasurable !== false && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Symmetry Per Stroke</CardTitle>
              <CardDescription>
                Each dot = one stroke. Orange line = trend across the session.
                Reference lines at 85% (good) and 70% (threshold).
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-[240px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={series.symmetry} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis dataKey="time" type="number" domain={["dataMin","dataMax"]} tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                      label={{ value: "Session time", position: "insideBottomRight", offset: -10, fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                    <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" domain={[0, 100]}
                      label={{ value: "%", angle: -90, position: "insideLeft", offset: 14, fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                    <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid hsl(var(--border))", fontSize: 11 }}
                      labelFormatter={v => `Time: ${formatClockTime(Number(v))}`}
                      formatter={(v: number, name: string) => [`${v.toFixed(1)}%`, name === "symmetry" ? "Symmetry" : "Trend"]} />
                    {series.rest.map((seg, i) => <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.4} strokeOpacity={0} />)}
                    {series.drill.map((seg, i) => <ReferenceArea key={`d${i}`} x1={seg.start} x2={seg.end} fill="rgb(251 146 60)" fillOpacity={0.15} strokeOpacity={0} />)}
                    <ReferenceLine y={85} stroke={CHART_COLORS.green}  strokeDasharray="5 3" strokeOpacity={0.6} />
                    <ReferenceLine y={70} stroke={CHART_COLORS.orange} strokeDasharray="5 3" strokeOpacity={0.5} />
                    <Scatter dataKey="symmetry" name="symmetry" fill={CHART_COLORS.purple} fillOpacity={0.3} isAnimationActive={false} />
                    <Line    dataKey="trend"    name="trend"    stroke={CHART_COLORS.orange} strokeWidth={2} dot={false} isAnimationActive={false} connectNulls />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                <span className="flex items-center gap-1"><span className="inline-block w-3 h-0.5 bg-green-500" /> 85% (good)</span>
                <span className="flex items-center gap-1"><span className="inline-block w-3 h-0.5 bg-orange-500" /> 70% (threshold)</span>
              </div>
            </CardContent>
          </Card>
          )}
        </div>

        {/* Catch & finish angles */}
        {series.angles.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Catch &amp; Finish Angles Per Stroke</CardTitle>
              <CardDescription>Estimated swing angle at catch (blue) and finish (purple) · arc line in orange.</CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={series.angles} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis dataKey="time" type="number" domain={["dataMin","dataMax"]} tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                    <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" unit="°" />
                    <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid hsl(var(--border))", fontSize: 11 }}
                      labelFormatter={v => `Time: ${formatClockTime(Number(v))}`}
                      formatter={(v: number, name: string) => [`${v.toFixed(1)}°`, name === "catchAngle" ? "Catch" : name === "finishAngle" ? "Finish" : "Arc"]} />
                    <Legend wrapperStyle={{ fontSize: 11 }} formatter={v => v === "catchAngle" ? "Catch" : v === "finishAngle" ? "Finish" : "Arc"} />
                    <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 2" strokeOpacity={0.5} />
                    <Scatter dataKey="catchAngle"  name="catchAngle"  fill={CHART_COLORS.blue}   fillOpacity={0.45} isAnimationActive={false} />
                    <Scatter dataKey="finishAngle" name="finishAngle" fill={CHART_COLORS.purple} fillOpacity={0.45} isAnimationActive={false} />
                    <Line   dataKey="arcDeg"       name="arcDeg"      stroke={CHART_COLORS.orange} strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Insights */}
        {sm.insights && sm.insights.length > 0 && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Session Insights</CardTitle>
              <CardDescription>Auto-generated analysis from saved metrics.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="space-y-2">
                {sm.insights.map((ins, i) => (
                  <li key={i} className={`flex items-start gap-2.5 text-sm rounded-lg px-3 py-2.5 ${
                    ins.type === "good"    ? "bg-green-50 dark:bg-green-950/30 text-green-800 dark:text-green-300" :
                    ins.type === "warning" ? "bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-300" :
                                             "bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300"
                  }`}>
                    <span className="mt-0.5 shrink-0">
                      {ins.type === "good"    ? <CheckCircle className="h-4 w-4" /> :
                       ins.type === "warning" ? <AlertTriangle className="h-4 w-4" /> :
                                                <Info className="h-4 w-4" />}
                    </span>
                    <span>{ins.text}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>
        )}

        <p className="text-xs text-muted-foreground text-center">
          This is a read-only view from saved analysis. Re-upload the original file for the full diagnostics page.
        </p>
      </div>
    );
  }

  // ── Upload / Sessions overview ─────────────────────────────────────────────

  if (!activeSessionId || !stats) {

    // ── Shared sub-components ─────────────────────────────────────────────────

    const handleLoadPreset = (name: string) => {
      const p = getBoatPreset(name);
      if (p) {
        setBoatConfig(p.config);
        setSelectedPresetName(name);
        toast({ title: "Preset loaded", description: `"${name}" applied to boat setup.` });
      }
    };
    const handleAddNewPreset = () => {
      const suggested = `Setup ${boatPresets.length + 1}`;
      const name = window.prompt('Name this boat setup (e.g. "My 1x", "School 8+"):', suggested);
      if (!name) return;
      const trimmed = name.trim();
      if (!trimmed) return;
      if (presetExists(trimmed)) {
        const ok = window.confirm(`A preset named "${trimmed}" already exists. Overwrite it with the current setup?`);
        if (!ok) return;
      }
      const updated = saveBoatPreset(trimmed, boatConfig);
      setBoatPresets(updated);
      setSelectedPresetName(trimmed);
      toast({ title: "Preset saved", description: `"${trimmed}" — click it any time to load.` });
    };
    const handleUpdatePreset = () => {
      if (!selectedPresetName) return;
      const updated = saveBoatPreset(selectedPresetName, boatConfig);
      setBoatPresets(updated);
      toast({ title: "Preset updated", description: `"${selectedPresetName}" now reflects your current setup.` });
    };
    const handleDeletePreset = () => {
      if (!selectedPresetName) return;
      const name = selectedPresetName;
      if (!window.confirm(`Delete preset "${name}"? This can't be undone.`)) return;
      const updated = deleteBoatPreset(name);
      setBoatPresets(updated);
      setSelectedPresetName("");
      toast({ title: "Preset deleted", description: `"${name}" removed.` });
    };

    const BoatConfigPanel = (
      <div className="bg-card border rounded-xl p-5 space-y-4">
        <p className="text-sm font-semibold text-foreground">Boat Setup</p>

        {/* ── Presets — click a saved setup to load, or save the current one ── */}
        <div className="bg-muted/30 border rounded-lg p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <p className="text-xs font-medium text-foreground uppercase tracking-wide">Saved boat setups</p>
            <p className="text-[11px] text-muted-foreground">Click a setup to load it, then edit any field below.</p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {boatPresets.map(p => {
              const active = p.name === selectedPresetName;
              return (
                <button
                  key={p.name}
                  onClick={() => handleLoadPreset(p.name)}
                  title={`Load "${p.name}" — ${boatConfigLabel(p.config)}`}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground border-primary"
                      : "bg-background border-border text-foreground hover:border-primary/60"
                  }`}>
                  {p.name}
                </button>
              );
            })}
            <button
              onClick={handleAddNewPreset}
              title="Save the current boat setup as a new preset"
              className="px-3 py-1.5 rounded-lg text-xs font-semibold border border-dashed border-primary/60 text-primary bg-background hover:bg-primary/5 transition-colors">
              + Add new
            </button>
          </div>
          {selectedPresetName ? (
            <div className="flex flex-wrap gap-2 items-center justify-between pt-1">
              <p className="text-[11px] text-muted-foreground">
                Editing <span className="font-semibold text-foreground">"{selectedPresetName}"</span> — change any field below, then update.
              </p>
              <div className="flex gap-1.5">
                <button
                  onClick={handleUpdatePreset}
                  className="text-xs px-2.5 py-1 rounded border bg-primary text-primary-foreground border-primary hover:opacity-90">
                  Update "{selectedPresetName}"
                </button>
                <button
                  onClick={handleDeletePreset}
                  className="text-xs px-2.5 py-1 rounded border bg-background text-foreground hover:border-destructive/60 hover:text-destructive">
                  Delete
                </button>
              </div>
            </div>
          ) : boatPresets.length === 0 ? (
            <p className="text-[11px] text-muted-foreground pt-1">
              No saved setups yet. Configure the boat below, then click <span className="font-medium text-foreground">+ Add new</span> to save it.
            </p>
          ) : null}
        </div>

        <div>
          <p className="text-xs text-muted-foreground mb-2 font-medium uppercase tracking-wide">Boat class</p>
          <div className="flex flex-wrap gap-1.5">
            {BOAT_CLASSES.map(bc => (
              <button key={bc.value} onClick={() => updateBoatClass(bc.value)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  boatConfig.boatClass === bc.value
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background border-border text-foreground hover:border-primary/60"
                }`}>
                <span className="font-mono">{bc.value}</span>
                <span className="ml-1.5 text-[10px] opacity-70">{bc.label}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap gap-6">
          {activeBCInfo.seats > 1 && (
            <div>
              <p className="text-xs text-muted-foreground mb-2 font-medium uppercase tracking-wide">Seat</p>
              <select value={boatConfig.seatNumber}
                onChange={e => setBoatConfig(prev => ({ ...prev, seatNumber: Number(e.target.value) }))}
                className="text-sm border border-border rounded-lg px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40">
                {SEAT_NAMES(activeBCInfo.seats).map(s => (
                  <option key={s.value} value={s.value}>{s.label}</option>
                ))}
              </select>
            </div>
          )}
          {!isScullOnly && (
            <div>
              <p className="text-xs text-muted-foreground mb-2 font-medium uppercase tracking-wide">Blade side</p>
              <div className="flex gap-2">
                {(["port", "starboard"] as RowingSide[]).map(side => (
                  <button key={side} onClick={() => setBoatConfig(prev => ({ ...prev, side }))}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                      boatConfig.side === side
                        ? side === "port" ? "bg-red-500 text-white border-red-500" : "bg-green-600 text-white border-green-600"
                        : "bg-background border-border text-foreground hover:border-primary/60"
                    }`}>
                    {side === "port" ? "Port (rower's right)" : "Starboard (rower's left)"}
                  </button>
                ))}
              </div>
            </div>
          )}
          {!isScullOnly && (
            <div>
              <p className="text-xs text-muted-foreground mb-1 font-medium uppercase tracking-wide">Rigger type</p>
              <p className="text-xs text-muted-foreground mb-2">Affects which end of the stroke is labelled catch vs finish.</p>
              <div className="flex gap-2">
                {([
                  { value: "stern", label: "Stern rigger", desc: "Standard — oar attached to a rigger in front of the rower (toward the stern of the boat)" },
                  { value: "bow",   label: "Bow rigger",   desc: "Oar attached to a rigger behind the rower (toward the bow of the boat)" },
                ] as { value: RiggerPosition; label: string; desc: string }[]).map(opt => (
                  <button key={opt.value}
                    onClick={() => setBoatConfig(prev => ({ ...prev, riggerPosition: opt.value }))}
                    title={opt.desc}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                      boatConfig.riggerPosition === opt.value
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background border-border text-foreground hover:border-primary/60"
                    }`}>
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {(isScullOnly || boatConfig.side === "sculling") && (
            <div>
              <p className="text-xs text-muted-foreground mb-2 font-medium uppercase tracking-wide">Accelerometer on</p>
              <div className="flex gap-2">
                {(["port", "starboard"] as ScullingOar[]).map(oar => (
                  <button key={oar} onClick={() => setBoatConfig(prev => ({ ...prev, scullingOar: oar }))}
                    className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                      boatConfig.scullingOar === oar
                        ? oar === "port" ? "bg-red-500 text-white border-red-500" : "bg-green-600 text-white border-green-600"
                        : "bg-background border-border text-foreground hover:border-primary/60"
                    }`}>
                    {oar === "port" ? "Port oar (rower's right)" : "Starboard oar (rower's left)"}
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* ── 1. Stroke Coach ──────────────────────────────────────────────── */}
        <div className="border-t pt-4 space-y-3">
          <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Stroke coach</p>
          <p className="text-[11px] text-muted-foreground">
            NK SpeedCoach / Stroke Coach speed source. Choose how speed was measured (or None if no stroke coach was used).
          </p>
          <div className="flex gap-2 flex-wrap">
            {([
              { value: "impeller", label: "Impeller" },
              { value: "gps",      label: "GPS" },
              { value: "none",     label: "None" },
            ] as { value: SpeedSource; label: string }[]).map(opt => (
              <button key={opt.value}
                onClick={() => setBoatConfig(prev => ({ ...prev, speedSource: opt.value }))}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  boatConfig.speedSource === opt.value
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background border-border text-foreground hover:border-primary/60"
                }`}>
                {opt.label}
              </button>
            ))}
          </div>
          {boatConfig.speedSource === "impeller" && (
            <div className="flex items-center gap-3">
              <label className="text-xs text-muted-foreground whitespace-nowrap">Impeller number</label>
              <input
                type="number"
                min={0}
                max={9999}
                placeholder="e.g. 530"
                value={boatConfig.impellerNumber ?? ""}
                onChange={e => setBoatConfig(prev => ({ ...prev, impellerNumber: e.target.value === "" ? undefined : Number(e.target.value) }))}
                className="w-28 text-sm border border-border rounded-lg px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <span className="text-xs text-muted-foreground">NK SpeedCoach calibration constant</span>
            </div>
          )}
        </div>

        {/* ── Oar & rigging ─────────────────────────────────────────────────── */}
        <div className="border-t pt-4 space-y-3">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Oar &amp; rigging</p>
            <p className="text-[11px] text-muted-foreground">
              All in cm · used for stroke-length conversion
              {boatConfig.side === "sculling"
                ? " · typical sculling: oar 285–290, inboard 88, span 158–160"
                : " · typical sweep: oar 370–376, inboard 114–116, spread 84–86"}
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Oar length (cm)</label>
              <DecimalInput
                min={150} max={500}
                placeholder={boatConfig.side === "sculling" ? "e.g. 288" : "e.g. 374"}
                value={boatConfig.oarLength}
                onChange={v => setBoatConfig(prev => ({ ...prev, oarLength: v }))}
                className="w-full text-sm border border-border rounded-lg px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">Inboard (cm)</label>
              <DecimalInput
                min={50} max={150}
                placeholder={boatConfig.side === "sculling" ? "default 88" : "default 114"}
                value={boatConfig.inboardCm}
                onChange={v => setBoatConfig(prev => ({ ...prev, inboardCm: v }))}
                className="w-full text-sm border border-border rounded-lg px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <p className="text-[10px] text-muted-foreground">Button-to-handle-end · drives Avg Stroke Length</p>
            </div>
            <div className="space-y-1">
              <label className="text-xs text-muted-foreground">
                {boatConfig.side === "sculling" ? "Span (cm)" : "Spread (cm)"}
              </label>
              <DecimalInput
                min={40} max={200}
                placeholder={boatConfig.side === "sculling" ? "e.g. 159" : "e.g. 85"}
                value={boatConfig.spanCm}
                onChange={v => setBoatConfig(prev => ({ ...prev, spanCm: v }))}
                className="w-full text-sm border border-border rounded-lg px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
              <p className="text-[10px] text-muted-foreground">
                {boatConfig.side === "sculling" ? "Pin-to-pin" : "Pin to boat centreline"}
              </p>
            </div>
          </div>
          {boatConfig.oarLength && boatConfig.inboardCm && boatConfig.oarLength > boatConfig.inboardCm && (
            <p className="text-[11px] text-muted-foreground">
              Outboard = {(boatConfig.oarLength - boatConfig.inboardCm).toFixed(1)} cm
              · gearing ratio {(boatConfig.oarLength / boatConfig.inboardCm - 1).toFixed(2)}
            </p>
          )}
        </div>

        {/* ── Weights ─────────────────────────────────────────────────────── */}
        <div className="border-t pt-4 space-y-3">
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Weights (for drift calculation)</p>
            <div className="flex rounded-lg border border-border overflow-hidden">
              {(["kg", "lbs"] as WeightUnit[]).map(u => (
                <button key={u}
                  onClick={() => setBoatConfig(prev => ({ ...prev, weightUnit: u }))}
                  className={`px-2.5 py-1 text-xs font-semibold transition-colors ${
                    boatConfig.weightUnit === u
                      ? "bg-primary text-primary-foreground"
                      : "bg-background text-muted-foreground hover:bg-muted"
                  }`}>
                  {u}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap gap-4">
            <div className="flex items-center gap-2">
              <label className="text-xs text-muted-foreground whitespace-nowrap">Boat weight</label>
              <div className="relative">
                <DecimalInput
                  min={0}
                  placeholder="e.g. 14"
                  value={boatConfig.boatWeight}
                  onChange={v => setBoatConfig(prev => ({ ...prev, boatWeight: v }))}
                  className="w-24 text-sm border border-border rounded-lg px-3 py-1.5 pr-8 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">{boatConfig.weightUnit}</span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <label className="text-xs text-muted-foreground whitespace-nowrap">
                {activeBCInfo.seats > 1 ? "Crew weight" : "Rower weight"}
              </label>
              <div className="relative">
                <DecimalInput
                  min={0}
                  placeholder="e.g. 80"
                  value={boatConfig.rowerWeight}
                  onChange={v => setBoatConfig(prev => ({ ...prev, rowerWeight: v }))}
                  className="w-24 text-sm border border-border rounded-lg px-3 py-1.5 pr-8 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
                />
                <span className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-muted-foreground pointer-events-none">{boatConfig.weightUnit}</span>
              </div>
            </div>
            {(boatConfig.boatWeight || boatConfig.rowerWeight) && (
              <div className="flex items-center text-xs text-muted-foreground gap-1 self-center">
                <span>Total system mass:</span>
                <span className="font-semibold text-foreground">
                  {systemMassKg(boatConfig) !== null
                    ? `${systemMassKg(boatConfig)!.toFixed(1)} kg`
                    : `${(boatConfig.boatWeight ?? 0) + (boatConfig.rowerWeight ?? 0)} ${boatConfig.weightUnit}`}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* ── 2. Boat Accelerometer ───────────────────────────────────────── */}
        <div className="border-t pt-4 space-y-3">
          <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Boat accelerometer</p>
          <p className="text-[11px] text-muted-foreground">
            Is there a dedicated accelerometer (IMU) recording the hull's motion? This is separate from the stroke coach.
          </p>
          <div className="flex flex-wrap gap-2">
            {([
              { value: true,  label: "Yes" },
              { value: false, label: "No"  },
            ] as { value: boolean; label: string }[]).map(opt => (
              <button key={String(opt.value)}
                onClick={() => setBoatConfig(prev => ({ ...prev, hasBoatAccelerometer: opt.value }))}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  (boatConfig.hasBoatAccelerometer ?? true) === opt.value
                    ? "bg-primary text-primary-foreground border-primary"
                    : "bg-background border-border text-foreground hover:border-primary/60"
                }`}>
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* ── Boat accelerometer mounting position (only if Yes) ──────────── */}
        {(boatConfig.hasBoatAccelerometer ?? true) && (
        <details
          className="border-t pt-4 group"
          open={mountingOpen}
          onToggle={e => setMountingOpen((e.currentTarget as HTMLDetailsElement).open)}>
          <summary className="cursor-pointer list-none flex items-center justify-between gap-2 select-none">
            <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">
              Boat accelerometer mounting position
              <span className="ml-2 normal-case text-muted-foreground/70 font-normal">(advanced — click to expand)</span>
            </p>
            <span className="text-muted-foreground text-xs transition-transform group-open:rotate-180">▾</span>
          </summary>
          <div className="space-y-4 pt-3">

          {(() => {
            const riggerEnd: "bow-rigger" | "stern-rigger" =
              boatConfig.sensorForeAft === "bow-rigger" || boatConfig.sensorForeAft === "bow"
                ? "bow-rigger"
                : "stern-rigger";
            const seat = Math.min(boatConfig.sensorSeat ?? 1, activeBCInfo.seats);
            return (
              <div className="space-y-4">
                {/* 1. Rigger end */}
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-foreground">1. Rigger end</p>
                  <p className="text-[11px] text-muted-foreground">Which end of the boat is the rigger on?</p>
                  <div className="flex flex-wrap gap-2">
                    {([
                      { value: "bow-rigger",   label: "Bow rigger",   desc: "Oar attached to a rigger behind the rower (toward the bow)" },
                      { value: "stern-rigger", label: "Stern rigger", desc: "Standard — oar attached to a rigger in front of the rower (toward the stern)" },
                    ] as { value: SensorForeAft; label: string; desc: string }[]).map(opt => (
                      <button key={opt.value}
                        onClick={() => setBoatConfig(prev => ({ ...prev, sensorForeAft: opt.value }))}
                        title={opt.desc}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                          riggerEnd === opt.value
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-background border-border text-foreground hover:border-primary/60"
                        }`}>
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 2. Lateral side */}
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-foreground">2. Side</p>
                  <p className="text-[11px] text-muted-foreground">Port, starboard, or centre-line of the hull.</p>
                  <div className="flex flex-wrap gap-2">
                    {([
                      { value: "port",       label: "Port (rower's right)" },
                      { value: "center-lat", label: "Centre" },
                      { value: "starboard",  label: "Starboard (rower's left)" },
                    ] as { value: SensorLateral; label: string }[]).map(opt => (
                      <button key={opt.value}
                        onClick={() => setBoatConfig(prev => ({ ...prev, sensorLateral: opt.value }))}
                        className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                          boatConfig.sensorLateral === opt.value
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-background border-border text-foreground hover:border-primary/60"
                        }`}>
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* 3. Seat */}
                <div className="space-y-1.5">
                  <p className="text-xs font-medium text-foreground">3. Seat</p>
                  <p className="text-[11px] text-muted-foreground">
                    Which seat the sensor's rigger belongs to — choices match the selected boat class
                    ({activeBCInfo.seats} {activeBCInfo.seats === 1 ? "seat" : "seats"}).
                  </p>
                  {activeBCInfo.seats === 1 ? (
                    <p className="text-xs italic text-muted-foreground">
                      Singles have one seat — seat 1 is implied.
                    </p>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {SEAT_NAMES(activeBCInfo.seats).map(s => (
                        <button key={s.value}
                          onClick={() => setBoatConfig(prev => ({ ...prev, sensorSeat: s.value }))}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                            seat === s.value
                              ? "bg-primary text-primary-foreground border-primary"
                              : "bg-background border-border text-foreground hover:border-primary/60"
                          }`}>
                          {s.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Mini diagram */}
          <div className="flex gap-6 flex-wrap items-start">
            <div className="flex flex-col items-center gap-1 select-none">
              <p className="text-xs text-muted-foreground mb-0.5">Preview</p>
              {/* viewBox wider to fit arrow + labels outside hull */}
              <svg viewBox="-20 -16 120 212" width={70} height={148} className="overflow-visible">
                {/* Direction-of-travel arrow on the left */}
                <line x1="-10" y1="90" x2="-10" y2="18" stroke="hsl(var(--primary))" strokeWidth="1.5" markerEnd="url(#arr)" />
                <defs>
                  <marker id="arr" markerWidth="6" markerHeight="6" refX="3" refY="3" orient="auto">
                    <path d="M0,0 L6,3 L0,6 Z" fill="hsl(var(--primary))" />
                  </marker>
                </defs>
                <text x="-10" y="108" textAnchor="middle" fontSize="6" fill="hsl(var(--primary))">travel</text>

                {/* Boat hull — pointed at bow (top), rounded at stern (bottom) */}
                <path d="M40,8 C47,8 56,28 58,80 C58,128 54,166 40,172 C26,166 22,128 22,80 C24,28 33,8 40,8 Z"
                  fill="hsl(var(--muted)/0.3)" stroke="hsl(var(--border))" strokeWidth="1.5" />

                {/* BOW — top, finish-line end */}
                <text x="40" y="5" textAnchor="middle" fontSize="7" fontWeight="600" fill="hsl(var(--foreground))">BOW</text>
                <text x="40" y="-4" textAnchor="middle" fontSize="5.5" fill="hsl(var(--muted-foreground))">finish line →</text>

                {/* STERN — bottom, rowers face this way */}
                <text x="40" y="183" textAnchor="middle" fontSize="7" fontWeight="600" fill="hsl(var(--foreground))">STERN</text>
                <text x="40" y="191" textAnchor="middle" fontSize="5.5" fill="hsl(var(--muted-foreground))">← rowers face</text>

                {/* Port / Starboard labels */}
                <text x="10" y="88" textAnchor="middle" fontSize="6" fill="hsl(var(--muted-foreground))">P</text>
                <text x="70" y="88" textAnchor="middle" fontSize="6" fill="hsl(var(--muted-foreground))">S</text>

                {/* Rower silhouette hints — small circles at stroke/bow seats */}
                <circle cx="40" cy="130" r="3.5" fill="none" stroke="hsl(var(--muted-foreground))" strokeWidth="1" strokeDasharray="2,1" />
                <circle cx="40" cy="50"  r="3.5" fill="none" stroke="hsl(var(--muted-foreground))" strokeWidth="1" strokeDasharray="2,1" />

                {/* Sensor dot — moves with normalised rigger-end selection */}
                <circle
                  cx={boatConfig.sensorLateral === "port" ? 30 : boatConfig.sensorLateral === "starboard" ? 50 : 40}
                  cy={
                    (boatConfig.sensorForeAft === "bow" || boatConfig.sensorForeAft === "bow-rigger")
                      ? 60
                      : 130
                  }
                  r="5"
                  fill="hsl(var(--primary))"
                  stroke="hsl(var(--background))"
                  strokeWidth="1.5"
                />
              </svg>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            Bow is the narrow end that crosses the finish line first — rowers face stern (away from bow).
            Off-centre mounting introduces pitch/roll crosstalk into the surge axis; rigger mounts in particular pick up
            extra rotational motion from the oarlock. Recording the position lets the analyser flag affected data.
          </p>
          </div>
        </details>
        )}

        {/* ── 3. Oar accelerometers ────────────────────────────────────────── */}
        <div className="border-t pt-4 space-y-3">
          <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Oar accelerometers</p>
          <p className="text-[11px] text-muted-foreground">
            How many oar-mounted accelerometers were used in this session.
          </p>
          <div className="flex flex-wrap gap-2">
            {([
              { value: "single",   label: "Single oar sensor" },
              { value: "multiple", label: "Multiple oar sensors" },
            ] as { value: OarSensorMode; label: string }[]).map(opt => {
              const totalOars = activeBCInfo.seats * (boatConfig.side === "sculling" ? 2 : 1);
              const disabled = opt.value === "multiple" && totalOars < 2;
              return (
                <button key={opt.value}
                  disabled={disabled}
                  onClick={() => setBoatConfig(prev => ({ ...prev, oarSensorMode: opt.value }))}
                  title={disabled ? "Multiple oar sensors need at least two oars on the boat" : undefined}
                  className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                    disabled
                      ? "opacity-40 cursor-not-allowed bg-background border-border text-foreground"
                      : (boatConfig.oarSensorMode ?? "single") === opt.value
                        ? "bg-primary text-primary-foreground border-primary"
                        : "bg-background border-border text-foreground hover:border-primary/60"
                  }`}>
                  {opt.label}
                </button>
              );
            })}
          </div>

          {(boatConfig.oarSensorMode ?? "single") === "single" && (
            <p className="text-[11px] text-muted-foreground">
              The single oar sensor is assumed to be on the seat and side configured above
              ({boatConfig.seatNumber === 1 ? "Stroke" : boatConfig.seatNumber === activeBCInfo.seats ? "Bow" : `Seat ${boatConfig.seatNumber}`}
              {" · "}
              {boatConfig.side === "sculling"
                ? (boatConfig.scullingOar === "starboard" ? "Starboard oar" : "Port oar")
                : (boatConfig.side === "starboard" ? "Starboard" : "Port")}).
            </p>
          )}

          {(boatConfig.oarSensorMode ?? "single") === "multiple" && (activeBCInfo.seats * (boatConfig.side === "sculling" ? 2 : 1)) >= 2 && (
            <div className="space-y-2">
              <div className="flex items-baseline justify-between gap-3 flex-wrap">
                <p className="text-[11px] text-muted-foreground">
                  Add one entry per oar sensor — pick the seat and which side (port / starboard) the oar is on.
                </p>
                {(boatConfig.oarSensors?.length ?? 0) > 0 && (
                  <button
                    onClick={() => setBoatConfig(prev => ({ ...prev, oarSensors: [] }))}
                    className="text-[11px] text-muted-foreground hover:text-destructive underline-offset-2 hover:underline">
                    clear all
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                {(boatConfig.oarSensors ?? []).map((o, idx) => (
                  <div key={idx} className="flex items-center gap-2 flex-wrap">
                    <span className="text-[11px] text-muted-foreground w-4 text-right">{idx + 1}.</span>
                    <select
                      value={o.seat}
                      onChange={e => {
                        const seat = Number(e.target.value);
                        setBoatConfig(prev => ({
                          ...prev,
                          oarSensors: (prev.oarSensors ?? []).map((x, i) => i === idx ? { ...x, seat } : x),
                        }));
                      }}
                      className="text-xs border border-border rounded-lg px-2 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40">
                      {SEAT_NAMES(activeBCInfo.seats).map(s => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </select>
                    {boatConfig.side !== "sculling" && (
                      <div className="flex gap-1">
                        {([
                          { value: "stern", label: "Stern-rig" },
                          { value: "bow",   label: "Bow-rig"   },
                        ] as { value: RiggerPosition; label: string }[]).map(rp => (
                          <button key={rp.value}
                            onClick={() => setBoatConfig(prev => ({
                              ...prev,
                              oarSensors: (prev.oarSensors ?? []).map((x, i) => i === idx ? { ...x, rigger: rp.value } : x),
                            }))}
                            className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                              (o.rigger ?? boatConfig.riggerPosition) === rp.value
                                ? "bg-primary text-primary-foreground border-primary"
                                : "bg-background border-border text-foreground hover:border-primary/60"
                            }`}>
                            {rp.label}
                          </button>
                        ))}
                      </div>
                    )}
                    <div className="flex gap-1">
                      {(["port","starboard"] as OarSide[]).map(sd => (
                        <button key={sd}
                          onClick={() => setBoatConfig(prev => ({
                            ...prev,
                            oarSensors: (prev.oarSensors ?? []).map((x, i) => i === idx ? { ...x, side: sd } : x),
                          }))}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                            o.side === sd
                              ? "bg-primary text-primary-foreground border-primary"
                              : "bg-background border-border text-foreground hover:border-primary/60"
                          }`}>
                          {sd === "port" ? "Port" : "Starboard"}
                        </button>
                      ))}
                    </div>
                    <button
                      onClick={() => setBoatConfig(prev => ({
                        ...prev,
                        oarSensors: (prev.oarSensors ?? []).filter((_, i) => i !== idx),
                      }))}
                      className="text-[11px] text-muted-foreground hover:text-destructive ml-auto">
                      remove
                    </button>
                  </div>
                ))}
              </div>

              <button
                onClick={() => setBoatConfig(prev => {
                  const used = new Set((prev.oarSensors ?? []).map(o => `${o.seat}:${o.side}`));
                  let seat = 1, side: OarSide = "port";
                  for (let s = 1; s <= activeBCInfo.seats; s++) {
                    for (const sd of ["port","starboard"] as OarSide[]) {
                      if (!used.has(`${s}:${sd}`)) { seat = s; side = sd; s = activeBCInfo.seats + 1; break; }
                    }
                  }
                  return { ...prev, oarSensors: [...(prev.oarSensors ?? []), { seat, side, rigger: prev.riggerPosition }] };
                })}
                className="text-[11px] font-semibold text-primary hover:underline">
                + Add oar sensor
              </button>

              {(boatConfig.oarSensors?.length ?? 0) > 1 && (
                <p className="text-[11px] text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/30 rounded-md px-2.5 py-2 leading-snug">
                  <Info className="h-3 w-3 inline-block mr-1 -mt-0.5" />
                  Multi-rower crew-sync analysis is coming. For now, the current upload analyses one oar stream at a time —
                  tag the seat in the description and upload each rower's file separately to compare them in the Trends tab.
                </p>
              )}
            </div>
          )}
        </div>

        {/* ── 4. Rigger configuration (sweep only) ─────────────────────────── */}
        {boatConfig.side !== "sculling" && (() => {
          const mode = boatConfig.oarSensorMode ?? "single";
          const riggers: { seat: number; position: RiggerPosition; sourceIdx?: number }[] =
            mode === "multiple"
              ? (boatConfig.oarSensors ?? []).map((o, i) => ({
                  seat: o.seat,
                  position: o.rigger ?? boatConfig.riggerPosition,
                  sourceIdx: i,
                }))
              : [{ seat: boatConfig.seatNumber, position: boatConfig.riggerPosition }];
          const setRigger = (rp: RiggerPosition, sourceIdx?: number) => {
            setBoatConfig(prev => {
              if (mode === "multiple" && sourceIdx !== undefined) {
                return {
                  ...prev,
                  oarSensors: (prev.oarSensors ?? []).map((x, i) => i === sourceIdx ? { ...x, rigger: rp } : x),
                };
              }
              return { ...prev, riggerPosition: rp };
            });
          };
          return (
            <div className="border-t pt-4 space-y-3">
              <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Rigger</p>
              <p className="text-[11px] text-muted-foreground">
                Whether each rower's oar is attached to a rigger in front of them (stern-rigged, standard) or behind them
                (bow-rigged), and which seat the rigger belongs to. Rigger position flips which end of the stroke is
                labelled catch vs finish.
              </p>
              {riggers.length === 0 ? (
                <p className="text-[11px] text-muted-foreground italic">Add an oar sensor above to configure its rigger.</p>
              ) : (
                <div className="space-y-1.5">
                  {riggers.map((r, idx) => {
                    const seatLabel = r.seat === 1 ? "Stroke (seat 1)"
                      : r.seat === activeBCInfo.seats ? `Bow (seat ${r.seat})`
                      : `Seat ${r.seat}`;
                    return (
                      <div key={`${r.seat}-${idx}`} className="flex items-center gap-2 flex-wrap">
                        <span className="text-[11px] font-medium text-foreground min-w-[110px]">{seatLabel}</span>
                        <div className="flex gap-1">
                          {([
                            { value: "stern", label: "Stern rigger", desc: "Standard — oar attached to a rigger in front of the rower (toward the stern)" },
                            { value: "bow",   label: "Bow rigger",   desc: "Oar attached to a rigger behind the rower (toward the bow)" },
                          ] as { value: RiggerPosition; label: string; desc: string }[]).map(rp => (
                            <button key={rp.value}
                              onClick={() => setRigger(rp.value, r.sourceIdx)}
                              title={rp.desc}
                              className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                                r.position === rp.value
                                  ? "bg-primary text-primary-foreground border-primary"
                                  : "bg-background border-border text-foreground hover:border-primary/60"
                              }`}>
                              {rp.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}

        <p className="text-xs text-muted-foreground border-t pt-3">
          <span className="font-medium text-foreground">{boatConfigLabel(boatConfig)}</span>
        </p>
      </div>
    );

    const DropZone = (
      <div className="space-y-3">
        <div data-testid="upload-dropzone"
          className={`border-2 border-dashed rounded-xl p-8 flex flex-col items-center justify-center text-center transition-colors
            ${isDragging ? "border-primary bg-primary/5" : "border-border bg-card"}`}
          onDragOver={e => { e.preventDefault(); setIsDragging(true); }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleFileUpload}>
          <div className="h-12 w-12 bg-primary/10 text-primary rounded-full flex items-center justify-center mb-3">
            <UploadCloud className="h-6 w-6" />
          </div>
          <h3 className="text-base font-semibold mb-1">Drag and drop file(s)</h3>
          <p className="text-sm text-muted-foreground mb-4">Drop one file or several at once — accelerometer (.xlsx / .xls), NK SpeedCoach (.csv) and Garmin (.fit) get merged into a single richer session. Add as many as you need, then click <span className="font-medium text-foreground">Upload &amp; analyze</span>.</p>
          <div className="relative">
            <input data-testid="input-file" type="file" multiple className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" accept=".xlsx,.xls,.csv,.fit" onChange={handleFileUpload} />
            <Button data-testid="button-select-file" size="sm" disabled={isStaging || isProcessingStaged}>
              <UploadCloud className="h-4 w-4 mr-2" /> {stagedFiles.length > 0 ? "Add more files" : "Select File"}
            </Button>
          </div>
        </div>

        {/* Staged-files panel — files wait here until the user clicks
            "Upload & analyze". Each row shows the file name, size, and a
            coloured kind badge (or a warning for unsupported types). */}
        {stagedFiles.length > 0 && (
          <div data-testid="staged-files" className="rounded-lg border border-border bg-card p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-semibold">
                {stagedFiles.length} file{stagedFiles.length === 1 ? "" : "s"} ready
                {stagedFiles.length > 1 && stagedFiles.every(s => s.kind !== "unknown") && (
                  <span className="ml-2 text-xs font-normal text-muted-foreground">
                    → will merge into one workout (same-kind files stitched as sequential pieces)
                  </span>
                )}
              </p>
              <Button variant="ghost" size="sm" onClick={clearStagedFiles} disabled={isProcessingStaged}>Clear all</Button>
            </div>
            <ul className="space-y-1.5">
              {stagedFiles.map((s, i) => {
                const kindLabel =
                  s.kind === "excel"  ? { text: "Accelerometer", cls: "bg-primary/10 text-primary border-primary/20" } :
                  s.kind === "nk-csv" ? { text: "NK SpeedCoach", cls: "bg-blue-500/10 text-blue-600 dark:text-blue-400 border-blue-500/20" } :
                  s.kind === "fit"    ? { text: "Garmin FIT",    cls: "bg-purple-500/10 text-purple-600 dark:text-purple-400 border-purple-500/20" } :
                                        { text: "Unsupported",   cls: "bg-destructive/10 text-destructive border-destructive/20" };
                const sizeKb = s.file.size / 1024;
                const sizeLabel = sizeKb >= 1024 ? `${(sizeKb / 1024).toFixed(1)} MB` : `${Math.round(sizeKb)} KB`;
                return (
                  <li key={`${s.file.name}-${s.file.size}-${i}`} className="flex items-center gap-3 rounded-md bg-muted/40 px-3 py-2">
                    <span className={`text-[10px] font-medium uppercase tracking-wide border rounded-full px-2 py-0.5 shrink-0 ${kindLabel.cls}`}>{kindLabel.text}</span>
                    <span className="flex-1 truncate text-sm" title={s.file.name}>{s.file.name}</span>
                    <span className="text-xs text-muted-foreground tabular-nums shrink-0">{sizeLabel}</span>
                    <button
                      type="button"
                      onClick={() => removeStagedFile(i)}
                      disabled={isProcessingStaged}
                      aria-label={`Remove ${s.file.name}`}
                      className="text-muted-foreground hover:text-destructive disabled:opacity-40 shrink-0"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </li>
                );
              })}
            </ul>
            <div className="flex flex-col sm:flex-row gap-2 sm:items-center sm:justify-end pt-1">
              <Button
                data-testid="button-process-staged"
                onClick={processStagedFiles}
                disabled={isProcessingStaged || stagedFiles.every(s => s.kind === "unknown")}
                className="sm:min-w-[180px]"
              >
                {isProcessingStaged
                  ? <><Loader2 className="h-4 w-4 mr-2 animate-spin" /> Processing…</>
                  : <><UploadCloud className="h-4 w-4 mr-2" /> Upload &amp; analyze</>}
              </Button>
            </div>
          </div>
        )}
        {/* Stroke Coach / two-accelerometer setup callout */}
        <div className="bg-primary/5 border border-primary/20 rounded-lg px-4 py-3 flex gap-3 items-start">
          <Activity className="h-4 w-4 text-primary mt-0.5 shrink-0" />
          <div className="text-xs space-y-0.5">
            <p className="font-semibold text-foreground">Single with Stroke Coach + two accelerometers</p>
            <p className="text-muted-foreground">Upload your NK SpeedCoach / Stroke Coach Excel file — it is automatically detected as the <span className="font-medium text-foreground">boat sensor (s1)</span> and used for stroke rate and rest detection. The oar accelerometer (s2) drives catch/finish angle analysis.</p>
            <p className="text-muted-foreground pt-0.5">After uploading, use <span className="font-medium text-foreground">Attach Garmin data</span> on the session card to overlay heart rate and GPS pace from your watch.</p>
          </div>
        </div>
        {/* FIT format hint */}
        <div className="bg-muted/50 rounded-lg px-4 py-3 flex gap-3 items-start">
          <Watch className="h-4 w-4 text-primary mt-0.5 shrink-0" />
          <div className="text-xs text-muted-foreground space-y-0.5">
            <p className="font-medium text-foreground">Garmin sync</p>
            <p>Export a <span className="font-medium">.fit</span> file from Garmin Connect (Activities → your row → Export FIT) and attach it to any session. Heart rate, GPS pace, and stroke rate overlay on top of the accelerometer analysis.</p>
            <p className="pt-0.5">Wahoo, Concept2 ErgData, Polar, and any ANT+/BLE device also work. Strava automatic sync coming soon.</p>
          </div>
        </div>
      </div>
    );

    // ── Session card ──────────────────────────────────────────────────────────
    const SessionCard = ({ s }: { s: SessionRecord }) => {
      const hasSavedCharts = !!s.summary.series;
      const isSummaryOnly  = s.fromAccount && s.data.length === 0 && !hasSavedCharts;
      return (
      <Card
        className={`transition-colors group ${isSummaryOnly ? "cursor-default opacity-80 hover:border-border" : "cursor-pointer hover:border-primary/60"}`}
        onClick={() => { if (!isSummaryOnly) { setActiveSessionId(s.id); } }}>
        <CardHeader className="pb-2">
          <div className="flex items-start justify-between gap-2">
            <CardTitle className="text-sm font-semibold truncate group-hover:text-primary transition-colors">
              {s.fileName.replace(/\.[^/.]+$/, "")}
            </CardTitle>
            <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0 opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive"
              onClick={ev => { ev.stopPropagation(); removeSession(s.id); }}>
              <RotateCcw className="h-3.5 w-3.5" />
            </Button>
          </div>
          <CardDescription className="text-xs">{s.deviceLabels[0]} / {s.deviceLabels[1]}</CardDescription>
          <p className="text-xs text-muted-foreground mt-0.5 truncate">{boatConfigLabel(s.boatConfig)}</p>
        </CardHeader>
        <CardContent className="pt-0">
          {s.description && (
            <p className="text-xs text-muted-foreground italic leading-relaxed mb-3 line-clamp-2 border-l-2 border-primary/30 pl-2">
              {s.description}
            </p>
          )}
          <div className="grid grid-cols-3 gap-2 text-center mt-2">
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Duration</p>
              <p className="font-bold text-primary text-sm mt-0.5">{formatDuration(s.summary.duration)}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Strokes</p>
              <p className="font-bold text-primary text-sm mt-0.5">{s.summary.strokeCount.toLocaleString()}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Avg Rate</p>
              <p className="font-bold text-primary text-sm mt-0.5">{s.summary.avgRate.toFixed(1)} spm</p>
            </div>
          </div>
          <div className="mt-3 pt-3 border-t flex items-center justify-between">
            <div className="flex items-center gap-2">
              {isSummaryOnly ? (
                <span className="flex items-center gap-1 text-xs text-sky-600 dark:text-sky-400">
                  <CloudCheck className="h-3 w-3" /> Saved to account
                </span>
              ) : (
                <>
                  {s.fitMeta && (
                    <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-400 font-medium">
                      <Watch className="h-3 w-3" />
                      {[s.fitMeta.hasHeartRate && "HR", s.fitMeta.hasGps && "GPS"].filter(Boolean).join(" · ")}
                    </span>
                  )}
                  {s.nkMeta && (
                    <span className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400 font-medium">
                      <Gauge className="h-3 w-3" />
                      NK{[s.nkMeta.hasGps && " · GPS", s.nkMeta.hasHeartRate && " · HR", s.nkMeta.hasPower && " · W"].filter(Boolean).join("")}
                    </span>
                  )}
                </>
              )}
            </div>
            {isSummaryOnly ? (
              <label className="relative flex items-center gap-1 text-xs text-muted-foreground hover:text-primary transition-colors cursor-pointer" onClick={ev => ev.stopPropagation()}>
                <input type="file" accept=".xlsx,.xls,.csv,.fit" className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  onChange={ev => {
                    const f = ev.target.files?.[0];
                    if (!f) return;
                    ev.target.value = "";
                    // Remove the summary-only placeholder then trigger upload
                    setSessions(prev => prev.filter(x => x.id !== s.id));
                    setActiveTab("upload");
                    toast({ title: "Re-uploading", description: `Drop ${f.name} or use the Upload tab to re-analyse.` });
                  }} />
                <UploadCloud className="h-3.5 w-3.5" /> Re-upload to analyse
              </label>
            ) : (
              <span className="text-xs text-primary font-medium group-hover:underline">Open →</span>
            )}
          </div>
          {/* Attach Garmin row — only for sessions with raw data loaded */}
          {!isSummaryOnly && !s.fitMeta && (
            <div className="mt-2" onClick={ev => ev.stopPropagation()}>
              <label className="relative flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary transition-colors cursor-pointer w-fit">
                <input type="file" accept=".fit" className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  onChange={ev => { const f = ev.target.files?.[0]; if (f) attachFitToSession(s.id, f); ev.target.value = ""; }} />
                <Paperclip className="h-3.5 w-3.5" /> Attach Garmin data
              </label>
            </div>
          )}
          {/* Account actions row */}
          {isSignedIn && (
            <div className="flex items-center gap-2 mt-3 pt-3 border-t border-border/50" onClick={ev => ev.stopPropagation()}>
              {!savedIds.has(s.id) ? (
                <button
                  onClick={() => saveSessionToAccount(s, "private")}
                  className="flex items-center gap-1.5 text-xs text-muted-foreground hover:text-sky-500 transition-colors"
                >
                  <Cloud className="h-3.5 w-3.5" /> Save to account
                </button>
              ) : (
                <>
                  <span className="flex items-center gap-1 text-xs text-sky-600 dark:text-sky-400">
                    <CloudCheck className="h-3.5 w-3.5" /> Saved
                  </span>
                  <span className="text-muted-foreground/40">·</span>
                  <button
                    onClick={() => toggleVisibility(s.id)}
                    className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors"
                  >
                    {sessionVisibility.get(s.id) === "team"
                      ? <><Globe className="h-3.5 w-3.5 text-green-500" /> Shared with team</>
                      : <><Lock className="h-3.5 w-3.5" /> Private</>
                    }
                  </button>
                </>
              )}
            </div>
          )}
        </CardContent>
      </Card>
    );
    };

    // ── Tab content definitions ───────────────────────────────────────────────
    const pastSessions  = sessions.filter(s =>  s.fromAccount);

    // ── Past Workouts tab ─────────────────────────────────────────────────────
    const PastWorkoutsTab = (
      <div className="space-y-6">
        {!isSignedIn ? (
          <div className="flex flex-col items-center justify-center text-center py-20 gap-4">
            <div className="h-16 w-16 bg-muted rounded-full flex items-center justify-center">
              <Cloud className="h-8 w-8 text-muted-foreground" />
            </div>
            <p className="font-semibold text-foreground">Sign in to see your history</p>
            <p className="text-sm text-muted-foreground">Past workouts are saved to your account and available across all devices.</p>
          </div>
        ) : pastSessions.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center py-20 gap-4">
            <div className="h-16 w-16 bg-muted rounded-full flex items-center justify-center">
              <CloudCheck className="h-8 w-8 text-muted-foreground" />
            </div>
            <div>
              <p className="font-semibold text-foreground">No saved workouts yet</p>
              <p className="text-sm text-muted-foreground mt-1">Upload a session and save it to your account — it will appear here on every visit.</p>
            </div>
            <Button onClick={() => setActiveTab("upload")}><UploadCloud className="h-4 w-4 mr-2" /> Upload Workout</Button>
          </div>
        ) : (
          <>
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-lg font-semibold">{pastSessions.length} saved workout{pastSessions.length !== 1 ? "s" : ""}</h2>
                <p className="text-xs text-muted-foreground mt-0.5">Re-upload a file to view its full analysis. Summaries are always shown below.</p>
              </div>
              <Button variant="outline" size="sm" onClick={() => setActiveTab("upload")}>
                <UploadCloud className="h-4 w-4 mr-2" /> Upload New
              </Button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {pastSessions.map(s => {
                const dateStr = s.createdAt
                  ? new Date(s.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })
                  : null;
                const canOpen = !!s.summary.series;
                return (
                  <Card key={s.id}
                    className={`flex flex-col group transition-colors ${canOpen ? "cursor-pointer hover:border-primary/60" : ""}`}
                    onClick={canOpen ? () => { setActiveSessionId(s.id); setActiveTab("past"); } : undefined}>
                    <CardHeader className="pb-2">
                      <div className="flex items-start justify-between gap-2">
                        <CardTitle className="text-sm font-semibold truncate">
                          {s.fileName.replace(/\.[^/.]+$/, "")}
                        </CardTitle>
                        <Button variant="ghost" size="icon" className="h-6 w-6 shrink-0 opacity-0 group-hover:opacity-100 text-muted-foreground hover:text-destructive"
                          onClick={(e) => { e.stopPropagation(); removeSession(s.id); }}>
                          <RotateCcw className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      {dateStr && <p className="text-xs text-muted-foreground">{dateStr}</p>}
                      {s.description && (
                        <p className="text-xs text-muted-foreground italic leading-relaxed line-clamp-2 border-l-2 border-primary/30 pl-2 mt-1">
                          {s.description}
                        </p>
                      )}
                    </CardHeader>
                    <CardContent className="pt-0 flex-1">
                      <div className="grid grid-cols-3 gap-2 text-center mt-1">
                        <div>
                          <p className="text-xs text-muted-foreground uppercase tracking-wide">Duration</p>
                          <p className="font-bold text-primary text-sm mt-0.5">{formatDuration(s.summary.duration)}</p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground uppercase tracking-wide">Strokes</p>
                          <p className="font-bold text-primary text-sm mt-0.5">{s.summary.strokeCount.toLocaleString()}</p>
                        </div>
                        <div>
                          <p className="text-xs text-muted-foreground uppercase tracking-wide">Avg Rate</p>
                          <p className="font-bold text-primary text-sm mt-0.5">{s.summary.avgRate.toFixed(1)} spm</p>
                        </div>
                      </div>
                      {/* Optional enriched metric grid — only when full analysis has run */}
                      {(s.summary.symmetryScore !== undefined
                        || s.summary.avgStrokeLength !== undefined
                        || s.summary.forceCV !== undefined
                        || s.summary.avgCatchAngle !== undefined
                        || s.summary.avgFinishAngle !== undefined
                        || s.summary.avgPeakForce !== undefined
                        || s.summary.forceTrendPct !== undefined
                        || s.summary.avgArcDeg !== undefined) && (
                        <div className="grid grid-cols-3 gap-x-2 gap-y-2 text-center mt-3 pt-3 border-t">
                          {s.summary.forceTrendPct !== undefined && (
                            <div>
                              <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Fatigue</p>
                              <p className={`font-semibold text-xs mt-0.5 ${
                                s.summary.forceTrendPct <= -15 ? "text-red-500"
                                : s.summary.forceTrendPct < 0  ? "text-orange-500"
                                : "text-green-600 dark:text-green-400"
                              }`}>
                                {s.summary.forceTrendPct > 0 ? "+" : ""}{s.summary.forceTrendPct.toFixed(0)}%
                              </p>
                            </div>
                          )}
                          {s.summary.avgArcDeg !== undefined && s.summary.avgArcDeg > 0 && (
                            <div>
                              <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Arc</p>
                              <p className="font-semibold text-foreground text-xs mt-0.5">{s.summary.avgArcDeg.toFixed(1)}°</p>
                            </div>
                          )}
                          {s.summary.avgStrokeLength !== undefined && s.summary.avgStrokeLength > 0 && (
                            <div>
                              <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Stroke Len</p>
                              <p className="font-semibold text-foreground text-xs mt-0.5">{Math.round(s.summary.avgStrokeLength * 100)} cm</p>
                            </div>
                          )}
                          {s.summary.avgPeakForce !== undefined && s.summary.avgPeakForce > 0 && (
                            <div>
                              <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Avg Force</p>
                              <p className="font-semibold text-foreground text-xs mt-0.5">{s.summary.avgPeakForce.toFixed(2)}</p>
                            </div>
                          )}
                          {s.summary.avgCatchAngle !== undefined && (
                            <div>
                              <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Catch</p>
                              <p className="font-semibold text-foreground text-xs mt-0.5">{s.summary.avgCatchAngle.toFixed(1)}°</p>
                            </div>
                          )}
                          {s.summary.avgFinishAngle !== undefined && (
                            <div>
                              <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Finish</p>
                              <p className="font-semibold text-foreground text-xs mt-0.5">{s.summary.avgFinishAngle.toFixed(1)}°</p>
                            </div>
                          )}
                          {s.summary.symmetryScore !== undefined && s.summary.symmetryMeasurable !== false && (
                            <div title="Port-vs-starboard balance. Only computed when sensors are mounted on both a port and a starboard oar.">
                              <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Symmetry</p>
                              <p className="font-semibold text-foreground text-xs mt-0.5">{s.summary.symmetryScore.toFixed(0)}%</p>
                            </div>
                          )}
                          {s.summary.forceCV !== undefined && (
                            <div title="Coefficient of Variation in peak drive force across strokes (std ÷ mean). Lower = more consistent power. <15% is excellent.">
                              <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Force CV</p>
                              <p className="font-semibold text-foreground text-xs mt-0.5">{s.summary.forceCV.toFixed(1)}%</p>
                            </div>
                          )}
                          {s.summary.spmCV !== undefined && (
                            <div title="Coefficient of Variation in stroke rate across the piece (std ÷ mean). Lower = steadier rhythm. <8% is excellent.">
                              <p className="text-[10px] text-muted-foreground uppercase tracking-wide">Rate CV</p>
                              <p className="font-semibold text-foreground text-xs mt-0.5">{s.summary.spmCV.toFixed(1)}%</p>
                            </div>
                          )}
                        </div>
                      )}
                      {/* Per-workout insights */}
                      {s.summary.insights && s.summary.insights.length > 0 ? (
                        <div className="mt-3 pt-3 border-t">
                          <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">Insights</p>
                          <ul className="space-y-1">
                            {s.summary.insights.slice(0, 3).map((ins, i) => (
                              <li key={i} className={`flex items-start gap-1.5 text-[11px] leading-snug rounded-md px-2 py-1.5 ${
                                ins.type === "good"    ? "bg-green-50 dark:bg-green-950/30 text-green-800 dark:text-green-300" :
                                ins.type === "warning" ? "bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-300" :
                                                         "bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300"
                              }`}>
                                <span className="mt-0.5 shrink-0">
                                  {ins.type === "good"    ? <CheckCircle className="h-3 w-3" /> :
                                   ins.type === "warning" ? <AlertTriangle className="h-3 w-3" /> :
                                                            <Info className="h-3 w-3" />}
                                </span>
                                <span className="line-clamp-2">{ins.text}</span>
                              </li>
                            ))}
                          </ul>
                          {s.summary.insights.length > 3 && (
                            <p className="text-[10px] text-muted-foreground mt-1.5 italic">
                              + {s.summary.insights.length - 3} more — re-upload for full report
                            </p>
                          )}
                        </div>
                      ) : (
                        <div className="mt-3 pt-3 border-t">
                          <p className="text-[11px] text-muted-foreground italic">
                            Re-upload the file to generate insights for this workout.
                          </p>
                        </div>
                      )}
                      <div className="mt-3 pt-3 border-t flex items-center justify-between gap-2 flex-wrap">
                        <span className="flex items-center gap-1 text-xs text-sky-600 dark:text-sky-400">
                          <CloudCheck className="h-3 w-3" /> Saved
                        </span>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {/* Team selector — only meaningful when the user belongs to multiple teams.
                              Picks which team's coaches will see this workout (when visibility = public). */}
                          {sessionTeamMap.has(s.id) && allTeams.length >= 2 && (() => {
                            const current = sessionTeamMap.get(s.id) ?? "";
                            return (
                              <select
                                value={current}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => {
                                  e.stopPropagation();
                                  const next = e.target.value || null;
                                  changeSessionTeam(s.id, next);
                                }}
                                title="Choose which team this workout is shared with"
                                className="text-xs rounded-md border border-border bg-background text-foreground px-1.5 py-1 max-w-[140px] truncate focus:outline-none focus:ring-2 focus:ring-primary/40">
                                <option value="">No team</option>
                                {allTeams.map(t => (
                                  <option key={t.team.id} value={t.team.id}>{t.team.name}</option>
                                ))}
                              </select>
                            );
                          })()}
                          {/* Visibility toggle — click to flip between "shared with coaches" and "private". */}
                          {sessionVisibility.has(s.id) && (() => {
                            const isTeam = sessionVisibility.get(s.id) === "team";
                            return (
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); toggleVisibility(s.id); }}
                                title={isTeam
                                  ? "Public — visible to your team's head coach and coaches. Click to make private."
                                  : "Private — only you can see it. Click to share with your team's coaches."}
                                className={`text-xs font-medium flex items-center gap-1 rounded-md border px-2 py-1 transition-colors ${
                                  isTeam
                                    ? "border-green-500/40 bg-green-500/10 text-green-700 dark:text-green-300 hover:bg-green-500/20"
                                    : "border-border bg-muted/50 text-muted-foreground hover:bg-muted"
                                }`}>
                                {isTeam
                                  ? <><Globe className="h-3 w-3" /> Public to coaches</>
                                  : <><Lock className="h-3 w-3" /> Private</>}
                              </button>
                            );
                          })()}
                        </div>
                      </div>
                      <div className="mt-2 flex items-center gap-3 flex-wrap">
                        {canOpen && (
                          <span className="text-xs font-semibold text-primary hover:underline">
                            View charts →
                          </span>
                        )}
                        <label className="relative flex items-center gap-1.5 text-xs text-muted-foreground hover:text-primary transition-colors cursor-pointer"
                          onClick={(e) => e.stopPropagation()}>
                          <input type="file" accept=".xlsx,.xls,.csv,.fit" className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                            onChange={ev => {
                              const f = ev.target.files?.[0];
                              if (!f) return;
                              ev.target.value = "";
                              setSessions(prev => prev.filter(x => x.id !== s.id));
                              setActiveTab("upload");
                            }} />
                          <UploadCloud className="h-3.5 w-3.5" /> Re-upload
                        </label>
                      </div>
                    </CardContent>
                  </Card>
                );
              })}
            </div>
          </>
        )}
      </div>
    );

    const UploadTab = (
      <div className="max-w-xl mx-auto space-y-4">
        <div className="text-center pb-2">
          <p className="text-muted-foreground text-sm">Set up your boat configuration, then upload an accelerometer file.</p>
        </div>
        {BoatConfigPanel}
        {/* AI practice scribe — available to every visitor (signed-in or not)
            so anyone can sketch out today's row before uploading. The chat
            never touches admin data; it just streams Gemini responses and
            extracts a structured plan that flows into the workout-description
            field. For signed-in users that field is persisted with each
            uploaded session; for anonymous users it's a local convenience. */}
        <WorkoutCoachChat
          currentDescription={workoutDescription}
          onApplyPlan={(text) => {
            setWorkoutDescription(text);
            toast({ title: "Added to workout description", description: isSignedIn ? "The captured plan will be saved with each upload." : "Sign in to persist it with your uploads." });
          }}
        />

        {/* Workout description */}
        <div className="bg-card border rounded-xl p-5 space-y-2">
          <label className="text-sm font-semibold text-foreground" htmlFor="workout-desc">
            Workout description <span className="text-xs font-normal text-muted-foreground">(optional)</span>
          </label>
          <textarea
            id="workout-desc"
            rows={3}
            placeholder="e.g. 3×10 min steady state, light wind, felt strong off the catch. Focus: blade depth."
            value={workoutDescription}
            onChange={e => setWorkoutDescription(e.target.value)}
            className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none"
          />
          <p className="text-xs text-muted-foreground">{workoutDescription.length > 0 ? `${workoutDescription.length} characters` : "Describe the session, conditions, or coaching focus, or use the practice scribe above."}</p>
        </div>

        {/* Visibility chooser */}
        {isSignedIn && (
          <div className="bg-card border rounded-xl p-5 space-y-3">
            <div>
              <p className="text-sm font-semibold text-foreground">Who can see this workout?</p>
              <p className="text-xs text-muted-foreground mt-0.5">You can change this later from "Past Workouts".</p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setUploadVisibility("private")}
                className={`text-left rounded-lg border p-3 transition-colors ${
                  uploadVisibility === "private"
                    ? "border-primary bg-primary/5 ring-1 ring-primary/40"
                    : "border-border bg-background hover:border-primary/40"
                }`}>
                <p className="text-sm font-semibold flex items-center gap-1.5">
                  <Lock className="h-3.5 w-3.5 text-amber-600" /> Private
                  {uploadVisibility === "private" && <CheckCircle className="h-3.5 w-3.5 text-primary ml-auto" />}
                </p>
                <p className="text-[11px] text-muted-foreground mt-1">Only you can see it. Coaches and teammates won't.</p>
              </button>
              <button
                type="button"
                onClick={() => teamInfo && setUploadVisibility("team")}
                disabled={!teamInfo}
                className={`text-left rounded-lg border p-3 transition-colors ${
                  !teamInfo
                    ? "border-border bg-muted/40 opacity-60 cursor-not-allowed"
                    : uploadVisibility === "team"
                      ? "border-primary bg-primary/5 ring-1 ring-primary/40"
                      : "border-border bg-background hover:border-primary/40"
                }`}>
                <p className="text-sm font-semibold flex items-center gap-1.5">
                  <Users className="h-3.5 w-3.5 text-sky-600" /> Share with team
                  {uploadVisibility === "team" && <CheckCircle className="h-3.5 w-3.5 text-primary ml-auto" />}
                </p>
                <p className="text-[11px] text-muted-foreground mt-1">
                  {teamInfo
                    ? <>Visible to everyone on <span className="font-medium text-foreground">{teamInfo.team.name}</span> (your active team).</>
                    : "Join or create a team first to share workouts."}
                </p>
              </button>
            </div>
          </div>
        )}

        {DropZone}
        <p className="text-xs text-muted-foreground text-center">Raw waveform data is processed in your browser only. If you're signed in, session summaries (not raw data) are saved to your account.</p>
      </div>
    );

    const TrendsTab = (
      <div className="space-y-6">
        {sessions.length < 2 ? (
          <div className="flex flex-col items-center justify-center text-center py-20 gap-4">
            <div className="h-16 w-16 bg-muted rounded-full flex items-center justify-center">
              <Activity className="h-8 w-8 text-muted-foreground" />
            </div>
            <div>
              <p className="font-semibold text-foreground">Not enough data yet</p>
              <p className="text-sm text-muted-foreground mt-1">Upload at least 2 workouts to see trends and comparisons.</p>
            </div>
            <Button onClick={() => setActiveTab("upload")}><UploadCloud className="h-4 w-4 mr-2" /> Upload Workout</Button>
          </div>
        ) : (
          <>
            {/* Comparison table */}
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Session Comparison</CardTitle>
                <CardDescription>Key metrics across all uploaded sessions. Click a row to open that session's full analysis.</CardDescription>
              </CardHeader>
              <CardContent className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-xs text-muted-foreground uppercase tracking-wide">
                      <th className="text-left py-2 pr-4 font-medium">Session</th>
                      <th className="text-left py-2 px-3 font-medium">Boat</th>
                      <th className="text-center py-2 px-3 font-medium">Duration</th>
                      <th className="text-center py-2 px-3 font-medium">Strokes</th>
                      <th className="text-right py-2 px-3 font-medium">Avg Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sessions.map(s => (
                      <tr key={s.id} className="border-b border-border/50 hover:bg-muted/30 cursor-pointer transition-colors"
                        onClick={() => setActiveSessionId(s.id)}>
                        <td className="py-2.5 pr-4 font-medium truncate max-w-[180px]">{s.fileName.replace(/\.[^/.]+$/, "")}</td>
                        <td className="py-2.5 px-3 text-xs text-muted-foreground whitespace-nowrap">
                          {BOAT_CLASSES.find(b => b.value === s.boatConfig.boatClass)?.label ?? s.boatConfig.boatClass}
                        </td>
                        <td className="text-center py-2.5 px-3 text-muted-foreground">{formatDuration(s.summary.duration)}</td>
                        <td className="text-center py-2.5 px-3">{s.summary.strokeCount.toLocaleString()}</td>
                        <td className="text-right py-2.5 px-3 font-medium text-primary">{s.summary.avgRate.toFixed(1)} spm</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </CardContent>
            </Card>

            {/* Trend charts */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Stroke Rate Trend</CardTitle>
                  <CardDescription className="text-xs">Average rate per session</CardDescription>
                </CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={160}>
                    <ComposedChart data={sessions.map((s, i) => ({
                      name: s.fileName.replace(/\.[^/.]+$/, "").slice(0, 14),
                      rate: Math.round(s.summary.avgRate * 10) / 10,
                      idx: i + 1,
                    }))}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                      <XAxis dataKey="name" tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                      <YAxis tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" unit=" spm" domain={["auto","auto"]} />
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                        formatter={(v: number) => [`${v} spm`, "Avg rate"]} />
                      <Bar dataKey="rate" fill="hsl(var(--chart-1))" fillOpacity={0.7} radius={[3,3,0,0]} isAnimationActive={false} />
                      <Line dataKey="rate" stroke="hsl(var(--chart-1))" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Session Duration Trend</CardTitle>
                  <CardDescription className="text-xs">Total duration per session</CardDescription>
                </CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={160}>
                    <ComposedChart data={sessions.map(s => ({
                      name: s.fileName.replace(/\.[^/.]+$/, "").slice(0, 14),
                      mins: Math.round(s.summary.duration / 60 * 10) / 10,
                    }))}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                      <XAxis dataKey="name" tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                      <YAxis tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" unit=" min" domain={["auto","auto"]} />
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                        formatter={(v: number) => [`${v} min`, "Duration"]} />
                      <Bar dataKey="mins" fill="hsl(var(--chart-3))" fillOpacity={0.7} radius={[3,3,0,0]} isAnimationActive={false} />
                      <Line dataKey="mins" stroke="hsl(var(--chart-3))" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Total Stroke Volume</CardTitle>
                  <CardDescription className="text-xs">Strokes per session</CardDescription>
                </CardHeader>
                <CardContent>
                  <ResponsiveContainer width="100%" height={160}>
                    <ComposedChart data={sessions.map(s => ({
                      name: s.fileName.replace(/\.[^/.]+$/, "").slice(0, 14),
                      strokes: s.summary.strokeCount,
                    }))}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                      <XAxis dataKey="name" tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                      <YAxis tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" domain={["auto","auto"]} />
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                        formatter={(v: number) => [v.toLocaleString(), "Strokes"]} />
                      <Bar dataKey="strokes" fill="hsl(var(--chart-2))" fillOpacity={0.7} radius={[3,3,0,0]} isAnimationActive={false} />
                      <Line dataKey="strokes" stroke="hsl(var(--chart-2))" strokeWidth={2} dot={{ r: 3 }} isAnimationActive={false} />
                    </ComposedChart>
                  </ResponsiveContainer>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm">Diagnostics</CardTitle>
                  <CardDescription className="text-xs">Patterns across your sessions</CardDescription>
                </CardHeader>
                <CardContent className="space-y-2">
                  {(() => {
                    const rates = sessions.map(s => s.summary.avgRate);
                    const rateAvg = rates.reduce((a, v) => a + v, 0) / rates.length;
                    const rateRange = Math.max(...rates) - Math.min(...rates);
                    const totalStrokes = sessions.reduce((a, s) => a + s.summary.strokeCount, 0);
                    const totalMins = sessions.reduce((a, s) => a + s.summary.duration, 0) / 60;
                    const tips: { type: "good" | "info" | "warn"; text: string }[] = [];
                    if (rateRange < 2) tips.push({ type: "good", text: `Very consistent stroke rate across sessions (range: ${rateRange.toFixed(1)} spm).` });
                    else if (rateRange > 5) tips.push({ type: "warn", text: `Large rate variation across sessions (${rateRange.toFixed(1)} spm range) — training conditions may differ.` });
                    tips.push({ type: "info", text: `Session average rate: ${rateAvg.toFixed(1)} spm across ${sessions.length} sessions.` });
                    tips.push({ type: "info", text: `Total volume: ${totalStrokes.toLocaleString()} strokes over ${totalMins.toFixed(0)} minutes.` });
                    return tips.map((t, i) => (
                      <div key={i} className={`flex gap-2 text-xs p-2 rounded-lg ${
                        t.type === "good" ? "bg-green-50 dark:bg-green-950/20 text-green-700 dark:text-green-300" :
                        t.type === "warn" ? "bg-orange-50 dark:bg-orange-950/20 text-orange-700 dark:text-orange-300" :
                        "bg-muted/50 text-muted-foreground"
                      }`}>
                        <span>{t.type === "good" ? "✓" : t.type === "warn" ? "⚠" : "·"}</span>
                        <span>{t.text}</span>
                      </div>
                    ));
                  })()}
                </CardContent>
              </Card>
            </div>
          </>
        )}
      </div>
    );

    // ── Tab bar shell ─────────────────────────────────────────────────────────
    const tabs = [
      { id: "live"     as const, label: "Live Row" },
      { id: "upload"   as const, label: "Upload Row Data" },
      { id: "trends"   as const, label: "Trends & Diagnostics" },
      { id: "past"     as const, label: "Past Workouts",       count: isSignedIn ? pastSessions.length : undefined },
      { id: "team"     as const, label: "Teams" },
      ...(isSignedIn ? [{ id: "profile" as const, label: "Profile" }] : []),
      ...(accountUser?.isCreator ? [{ id: "admin" as const, label: "Admin" }] : []),
    ];

    return (
      <div className="min-h-screen bg-background">
        <header className="border-b bg-card sticky top-0 z-10">
          <div className="container mx-auto px-4 h-14 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 shrink-0">
              <Activity className="text-primary h-5 w-5" />
              <span className="font-semibold text-base">House Cat Rowing</span>
            </div>
            {/* Tab nav */}
            <nav className="flex items-center gap-1 flex-1 justify-center">
              {tabs.map(tab => (
                <button key={tab.id} onClick={() => setActiveTab(tab.id)}
                  className={`px-3 py-1.5 rounded-lg text-sm font-medium transition-colors flex items-center gap-1.5 ${
                    activeTab === tab.id
                      ? "bg-primary/10 text-primary"
                      : "text-muted-foreground hover:text-foreground hover:bg-muted/50"
                  }`}>
                  {tab.label}
                  {tab.count !== undefined && tab.count > 0 && (
                    <span className={`text-xs px-1.5 py-0.5 rounded-full font-semibold ${
                      activeTab === tab.id ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"
                    }`}>{tab.count}</span>
                  )}
                </button>
              ))}
            </nav>
            <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => setLocation("/about")} title="How to use House Cat Rowing — includes the full metric methodology">
              <HelpCircle className="h-4 w-4 mr-1.5" /> <span className="hidden sm:inline">Help &amp; Methodology</span>
            </Button>
            {isSignedIn && accountUser && (
              <UserMenu
                role={accountUser.role}
                displayName={accountUser.displayName}
                isCreator={accountUser.isCreator}
                creatorBadgeVisible={accountUser.creatorBadgeVisible}
                onProfileUpdate={(name, role, creatorBadgeVisible) => setAccountUser(prev => prev ? { ...prev, displayName: name, role, ...(creatorBadgeVisible !== undefined ? { creatorBadgeVisible } : {}) } : prev)}
              />
            )}
            <Button data-testid="button-theme-toggle" variant="ghost" size="icon" className="shrink-0"
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}>
              <Sun className="h-[1.2rem] w-[1.2rem] rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
              <Moon className="absolute h-[1.2rem] w-[1.2rem] rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
              <span className="sr-only">Toggle theme</span>
            </Button>
          </div>
        </header>

        <main className="container mx-auto px-4 py-8">
          {activeTab === "admin"    && accountUser?.isCreator && <AdminPanel />}
          {activeTab === "profile"  && isSignedIn && accountUser && (
            <ProfilePanel
              accountUser={accountUser}
              onAccountUpdate={patch => setAccountUser(prev => prev ? { ...prev, ...patch } : prev)}
              allTeams={allTeams}
              onTeamRoleChanged={syncAccount}
            />
          )}
          {activeTab === "upload"   && UploadTab}
          {activeTab === "live"     && (
            <LiveRowPanel
              boatConfig={boatConfig}
              onSaveRecording={rec => {
                toast({
                  title: "Live row captured",
                  description: `Saved a JSON file with ${rec.packets.length.toLocaleString()} packets from ${rec.devices.length} device(s) over ${Math.round(rec.durationMs / 1000)}s. Decoding into a full session will land in a follow-up.`,
                });
              }}
            />
          )}
          {activeTab === "trends"   && TrendsTab}
          {activeTab === "past"     && PastWorkoutsTab}
          {activeTab === "team" && (
            !isSignedIn
              ? <div className="flex flex-col items-center justify-center py-20 gap-3 text-center">
                  <Users className="h-10 w-10 text-muted-foreground/40" />
                  <p className="font-semibold">Sign in to use teams</p>
                  <p className="text-sm text-muted-foreground">Create or join a team, share sessions with your coach, and compare crew timing.</p>
                </div>
              : <div className="space-y-4">
                  {/* Sub-tab toggle: Members / Team Rows / Coach (coach-only) */}
                  <div className="inline-flex rounded-lg border bg-muted/40 p-0.5">
                    {([
                      { id: "members" as const, label: "Members" },
                      { id: "rows"    as const, label: "Team Rows" },
                      ...(accountUser && allTeams.some(t => t.myRole === "coach" || t.team.createdBy === accountUser.clerkUserId)
                        ? [{ id: "coach" as const, label: "Coach" }]
                        : []),
                    ]).map(t => (
                      <button
                        key={t.id}
                        onClick={() => setTeamSubTab(t.id)}
                        className={`px-3.5 py-1.5 text-sm font-medium rounded-md transition-colors ${
                          teamSubTab === t.id
                            ? "bg-background text-foreground shadow-sm"
                            : "text-muted-foreground hover:text-foreground"
                        }`}>
                        {t.label}
                      </button>
                    ))}
                  </div>

                  {teamSubTab === "members" && (
                    <TeamPanel
                      teamInfo={teamInfo}
                      allTeams={allTeams}
                      teamSessions={teamSessions}
                      userRole={
                        (teamInfo && allTeams.find(t => t.team.id === teamInfo.team.id)?.myRole)
                        ?? accountUser?.role
                        ?? "athlete"
                      }
                      myUserId={accountUser?.clerkUserId ?? ""}
                      onTeamChanged={syncAccount}
                      formatDuration={formatDuration}
                      onJumpToSync={() => setTeamSubTab("rows")}
                    />
                  )}

                  {teamSubTab === "rows" && (
                    accountUser
                      ? <CrewRowsPanel
                          myUserId={accountUser.clerkUserId}
                          teamInfo={teamInfo}
                          allTeams={allTeams}
                          mySessions={pastSessions.map(s => ({
                            id: s.id,
                            userId: accountUser.clerkUserId,
                            teamId: teamInfo?.team.id ?? null,
                            fileName: s.fileName,
                            description: s.description ?? "",
                            boatConfig: s.boatConfig,
                            summary: s.summary as unknown as ApiSession["summary"],
                            visibility: sessionVisibility.get(s.id) ?? "private",
                            dataPoints: s.data.length,
                            createdAt: s.createdAt ?? new Date().toISOString(),
                          }))}
                          formatDuration={formatDuration}
                          onTeamChanged={syncAccount}
                        />
                      : <div className="flex flex-col items-center justify-center py-12 gap-2 text-center text-sm text-muted-foreground">
                          Loading your account…
                        </div>
                  )}

                  {teamSubTab === "coach" && accountUser && (
                    <CoachPanel
                      myUserId={accountUser.clerkUserId}
                      allTeams={allTeams}
                      teamSessions={teamSessions}
                      formatDuration={formatDuration}
                    />
                  )}
                </div>
          )}
        </main>
      </div>
    );
  }

  // ── Dashboard ─────────────────────────────────────────────────────────────

  const [label1, label2] = deviceLabels;

  return (
    <div className="min-h-screen bg-background pb-12">
      <header className="border-b bg-card">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2 min-w-0">
            <Button variant="ghost" size="sm" className="shrink-0 text-muted-foreground hover:text-foreground"
              onClick={() => { setActiveSessionId(null); setActiveTab("past"); }}>
              ← Past Workouts
            </Button>
            <div className="w-px h-5 bg-border shrink-0" />
            <Activity className="text-primary h-4 w-4 shrink-0" />
            <span className="font-medium text-sm truncate hidden sm:block max-w-[200px]" title={fileName ?? ""}>{fileName?.replace(/\.[^/.]+$/, "") ?? "Session"}</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative hidden sm:block">
              <input type="file" className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" accept=".xlsx,.xls,.fit" onChange={handleFileUploadDirect} />
              <Button variant="outline" size="sm"><UploadCloud className="h-4 w-4 mr-2" /> Add Session</Button>
            </div>
            {/* Attach Garmin FIT to the active session */}
            {activeSessionId && !effectiveFitMeta && (
              <div className="relative hidden sm:block">
                <input type="file" accept=".fit" className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                  onChange={ev => { const f = ev.target.files?.[0]; if (f && activeSessionId) attachFitToSession(activeSessionId, f); ev.target.value = ""; }} />
                <Button variant="outline" size="sm"><Watch className="h-4 w-4 mr-2" /> Attach Garmin</Button>
              </div>
            )}
            {effectiveFitMeta && (
              <span className="hidden sm:flex items-center gap-1.5 text-xs text-green-600 dark:text-green-400 font-medium bg-green-500/10 px-2.5 py-1 rounded-full">
                <Watch className="h-3.5 w-3.5" /> Garmin attached
              </span>
            )}
            <CSVLink data={stats.strokes} filename={`${fileName?.replace(/\.[^/.]+$/, "") ?? "session"}-strokes.csv`} data-testid="button-export-csv">
              <Button variant="outline" size="sm" className="hidden sm:flex">
                <FileDown className="h-4 w-4 mr-2" /> Export CSV
              </Button>
            </CSVLink>
            <Button variant="ghost" size="sm" onClick={() => removeSession(activeSessionId!)} data-testid="button-reset">
              <RotateCcw className="h-4 w-4" />
            </Button>
            <div className="w-px h-6 bg-border mx-1" />
            <Button data-testid="button-theme-toggle" variant="ghost" size="icon"
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}>
              <Sun className="h-[1.2rem] w-[1.2rem] rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
              <Moon className="absolute h-[1.2rem] w-[1.2rem] rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
              <span className="sr-only">Toggle theme</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 pt-8 space-y-6">

        {/* Boat config badge */}
        {activeSession?.boatConfig && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {(() => {
              const cfg = activeSession.boatConfig;
              const bc  = BOAT_CLASSES.find(b => b.value === cfg.boatClass);
              return (
                <>
                  <span className="font-semibold bg-primary/10 text-primary px-2.5 py-1 rounded-full">
                    {bc?.label ?? cfg.boatClass}
                  </span>
                  <span className="text-muted-foreground">·</span>
                  <span className="text-muted-foreground">
                    {cfg.seatNumber === 1 ? "Stroke (seat 1)" :
                      cfg.seatNumber === (bc?.seats ?? 1) ? `Bow (seat ${cfg.seatNumber})` :
                      `Seat ${cfg.seatNumber}`}
                  </span>
                  <span className="text-muted-foreground">·</span>
                  {cfg.side === "sculling" ? (
                    <span className={`px-2 py-0.5 rounded-full font-medium ${
                      cfg.scullingOar === "port"
                        ? "bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300"
                        : "bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300"
                    }`}>
                      Sculling — {cfg.scullingOar === "port" ? "Port" : "Starboard"} oar sensor
                    </span>
                  ) : (
                    <span className={`px-2 py-0.5 rounded-full font-medium ${
                      cfg.side === "port"
                        ? "bg-red-100 dark:bg-red-900/30 text-red-700 dark:text-red-300"
                        : "bg-green-100 dark:bg-green-900/30 text-green-700 dark:text-green-300"
                    }`}>
                      {cfg.side === "port" ? "Port" : "Starboard"} blade
                    </span>
                  )}
                </>
              );
            })()}
          </div>
        )}

        {/* Workout description */}
        {activeSession?.description && (
          <p className="text-sm text-muted-foreground italic border-l-2 border-primary/30 pl-3 leading-relaxed">
            {activeSession.description}
          </p>
        )}

        {/* FIT data overlay — shown only for .fit imports */}
        {effectiveFitMeta && (() => {
          const fm = effectiveFitMeta;
          const nm = effectiveNkMeta;
          // When NK SpeedCoach is also attached, NK wins on overlapping
          // metrics because it's mounted on the boat and reports per-stroke
          // truth from the oarlock. Hide redundant FIT cards/charts to avoid
          // two conflicting "Distance" tiles, then show a cross-check footer
          // so the watch numbers are still visible for sanity checking.
          const nkHasGps = !!nm?.hasGps;
          const nkHasSpm = !!(nm?.avgSpm && nm.avgSpm > 0);
          const nkHasDistance = !!(nm?.totalDistanceM && nm.totalDistanceM > 0);
          const showFitPaceKpi   = !!(fm.avgSpeed && fm.avgSpeed > 0) && !nkHasGps;
          const showFitSpmKpi    = !!(fm.hasStrokeRate && fm.avgCadence) && !nkHasSpm;
          const showFitDistKpi   = !!(fm.totalDistance && fm.totalDistance > 0) && !nkHasDistance;
          const showFitPaceChart = fm.pacePoints.length > 1 && !nkHasGps;
          const showFitSpmChart  = fm.hasStrokeRate && fm.strokeRatePoints.length > 1 && !nkHasSpm;
          // Cross-check note when both sources reported GPS distance — kept as
          // a single muted line within the unified workout view so the rower
          // can sanity-check NK vs Garmin GPS without seeing two parallel
          // dashboards.
          let crossCheckNote: string | null = null;
          if (nkHasDistance && fm.totalDistance && fm.totalDistance > 0) {
            const nkKm = (nm!.totalDistanceM as number) / 1000;
            const fitKm = fm.totalDistance / 1000;
            const diffPct = Math.abs(fitKm - nkKm) / Math.max(nkKm, 0.001) * 100;
            const agreement = diffPct < 3 ? "agrees within 3%" : diffPct < 8 ? `differs by ${diffPct.toFixed(0)}%` : `differs by ${diffPct.toFixed(0)}% — possible GPS quality issue`;
            crossCheckNote = `Garmin GPS distance: ${fitKm.toFixed(2)} km (${agreement} of the boat-mounted NK reading used above).`;
          }
          const formatPace = (per500: number) => {
            if (!per500 || per500 <= 0) return "—";
            const m = Math.floor(per500 / 60);
            const s = Math.round(per500 % 60);
            return `${m}:${String(s).padStart(2, "0")} /500m`;
          };
          // If everything in this block would be hidden, render nothing.
          const hasAnyContent = fm.hasHeartRate || showFitPaceChart || showFitSpmChart || crossCheckNote;
          if (!hasAnyContent) return null;
          return (
            <div className="space-y-4">
              {crossCheckNote && (
                <p className="text-xs text-muted-foreground italic px-1">{crossCheckNote}</p>
              )}

              {/* HR over time chart */}
              {fm.hasHeartRate && fm.hrPoints.length > 1 && (
                <Card>
                  <CardHeader className="pb-2 pt-4 px-5">
                    <CardTitle className="text-sm flex items-center gap-1.5"><HeartPulse className="h-4 w-4 text-red-500" /> Heart Rate</CardTitle>
                  </CardHeader>
                  <CardContent className="px-2 pb-4">
                    <ResponsiveContainer width="100%" height={140}>
                      <AreaChart data={fm.hrPoints.filter((_, i) => i % Math.max(1, Math.floor(fm.hrPoints.length / 600)) === 0)}>
                        <defs>
                          <linearGradient id="gHr" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#ef4444" stopOpacity={0.25} />
                            <stop offset="95%" stopColor="#ef4444" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="time" tickFormatter={v => formatClockTime(v)} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                        <YAxis domain={["auto", "auto"]} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" unit=" bpm" width={55} />
                        <Tooltip formatter={(v: number) => [`${Math.round(v)} bpm`, "Heart Rate"]} labelFormatter={v => formatDuration(Number(v))} />
                        <Area type="monotone" dataKey="hr" stroke="#ef4444" fill="url(#gHr)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              )}

              {/* Pace over time chart */}
              {showFitPaceChart && (
                <Card>
                  <CardHeader className="pb-2 pt-4 px-5">
                    <CardTitle className="text-sm flex items-center gap-1.5"><MapPin className="h-4 w-4 text-blue-500" /> Pace (per 500 m)</CardTitle>
                  </CardHeader>
                  <CardContent className="px-2 pb-4">
                    <ResponsiveContainer width="100%" height={140}>
                      <AreaChart data={fm.pacePoints.filter((_, i) => i % Math.max(1, Math.floor(fm.pacePoints.length / 600)) === 0)}>
                        <defs>
                          <linearGradient id="gPace" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.25} />
                            <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="time" tickFormatter={v => formatClockTime(v)} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                        <YAxis reversed domain={["auto", "auto"]} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" tickFormatter={v => formatPace(v)} width={70} />
                        <Tooltip formatter={(v: number) => [formatPace(v), "Pace"]} labelFormatter={v => formatDuration(Number(v))} />
                        <Area type="monotone" dataKey="per500s" stroke="#3b82f6" fill="url(#gPace)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              )}

              {/* Stroke rate over time chart */}
              {showFitSpmChart && (
                <Card>
                  <CardHeader className="pb-2 pt-4 px-5">
                    <CardTitle className="text-sm flex items-center gap-1.5"><Gauge className="h-4 w-4 text-green-600" /> Stroke Rate</CardTitle>
                  </CardHeader>
                  <CardContent className="px-2 pb-4">
                    <ResponsiveContainer width="100%" height={140}>
                      <AreaChart data={fm.strokeRatePoints.filter((_, i) => i % Math.max(1, Math.floor(fm.strokeRatePoints.length / 600)) === 0)}>
                        <defs>
                          <linearGradient id="gSpm" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#16a34a" stopOpacity={0.25} />
                            <stop offset="95%" stopColor="#16a34a" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="time" tickFormatter={v => formatClockTime(v)} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                        <YAxis domain={["auto", "auto"]} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" unit=" spm" width={52} />
                        <Tooltip formatter={(v: number) => [`${Math.round(v)} spm`, "Stroke Rate"]} labelFormatter={v => formatDuration(Number(v))} />
                        <Area type="monotone" dataKey="spm" stroke="#16a34a" fill="url(#gSpm)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              )}
            </div>
          );
        })()}

        {/* NK SpeedCoach data overlay — shown only when an NK CSV is attached.
            Mirrors the FIT block structure: KPI badges + KPI grid + per-stroke
            pace and stroke-rate charts. Device-truth metrics that aren't
            derivable from the accelerometer alone: GPS distance, GPS speed /
            500m split, distance-per-stroke. */}
        {effectiveNkMeta && (() => {
          const nm = effectiveNkMeta;
          const formatPace = (per500: number) => {
            if (!per500 || per500 <= 0) return "—";
            const m = Math.floor(per500 / 60);
            const s = (per500 % 60);
            // Tenths matter at race pace (e.g. 1:42.3 vs 1:42.9).
            return `${m}:${s.toFixed(1).padStart(4, "0")} /500m`;
          };
          // Resample for chart performance — NK is per-stroke so usually
          // small (≤500 rows), but a long row could push 1000+.
          const strideFor = (n: number) => Math.max(1, Math.floor(n / 600));
          const pacePts = nm.points
            .filter(p => p.per500s !== null && p.per500s > 0 && p.per500s < 600)
            .map(p => ({ time: p.time, per500s: p.per500s as number }));
          const spmPts = nm.points
            .filter(p => p.spm !== null && p.spm > 0)
            .map(p => ({ time: p.time, spm: p.spm as number }));
          const distM = stats.nkDistanceM ?? nm.totalDistanceM ?? 0;
          const distPerStroke = stats.nkDistancePerStroke
            ?? (distM > 0 && stats.strokeCount > 0 ? distM / stats.strokeCount : 0);
          const avgPer500 = stats.nkAvgPer500s
            ?? (nm.avgSplit500 && nm.avgSplit500 > 0 ? nm.avgSplit500 : 0);
          // NK is now part of the unified workout view — its headline KPIs
          // (distance, avg pace, distance/stroke, avg rate) are already in
          // the main top KPI row, so we only render the per-stroke charts
          // here. No section header, no badges, no duplicate KPI grid.
          return (
            <div className="space-y-4">
              {pacePts.length > 1 && (
                <Card>
                  <CardHeader className="pb-2 pt-4 px-5">
                    <CardTitle className="text-sm flex items-center gap-1.5"><MapPin className="h-4 w-4 text-blue-500" /> Pace per stroke (500 m split)</CardTitle>
                  </CardHeader>
                  <CardContent className="px-2 pb-4">
                    <ResponsiveContainer width="100%" height={140}>
                      <AreaChart data={pacePts.filter((_, i) => i % strideFor(pacePts.length) === 0)}>
                        <defs>
                          <linearGradient id="gNkPace" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.25} />
                            <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="time" tickFormatter={v => formatClockTime(v)} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                        <YAxis reversed domain={["auto", "auto"]} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" tickFormatter={v => formatPace(v)} width={80} />
                        <Tooltip formatter={(v: number) => [formatPace(v), "Split"]} labelFormatter={v => formatDuration(Number(v))} />
                        <Area type="monotone" dataKey="per500s" stroke="#3b82f6" fill="url(#gNkPace)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              )}

              {spmPts.length > 1 && (
                <Card>
                  <CardHeader className="pb-2 pt-4 px-5">
                    <CardTitle className="text-sm flex items-center gap-1.5"><Gauge className="h-4 w-4 text-green-600" /> Stroke rate per stroke</CardTitle>
                  </CardHeader>
                  <CardContent className="px-2 pb-4">
                    <ResponsiveContainer width="100%" height={140}>
                      <AreaChart data={spmPts.filter((_, i) => i % strideFor(spmPts.length) === 0)}>
                        <defs>
                          <linearGradient id="gNkSpm" x1="0" y1="0" x2="0" y2="1">
                            <stop offset="5%" stopColor="#16a34a" stopOpacity={0.25} />
                            <stop offset="95%" stopColor="#16a34a" stopOpacity={0} />
                          </linearGradient>
                        </defs>
                        <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                        <XAxis dataKey="time" tickFormatter={v => formatClockTime(v)} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" />
                        <YAxis domain={["auto", "auto"]} tick={{ fontSize: 10 }} stroke="hsl(var(--muted-foreground))" unit=" spm" width={52} />
                        <Tooltip formatter={(v: number) => [`${v.toFixed(1)} spm`, "Stroke Rate"]} labelFormatter={v => formatDuration(Number(v))} />
                        <Area type="monotone" dataKey="spm" stroke="#16a34a" fill="url(#gNkSpm)" strokeWidth={1.5} dot={false} isAnimationActive={false} />
                      </AreaChart>
                    </ResponsiveContainer>
                  </CardContent>
                </Card>
              )}
            </div>
          );
        })()}

        {/* Analysis time window — restricts every stat & chart below to a slice */}
        {rawData && rawData.length > 0 && (() => {
          const total = rawData[rawData.length - 1].time;
          return (
            <Card className={analysisWindowActive ? "border-primary/60" : ""}>
              <CardContent className="p-3 flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2 mr-2">
                  <span className={`text-xs font-semibold uppercase tracking-wide ${analysisWindowActive ? "text-primary" : "text-muted-foreground"}`}>
                    Analysis window
                  </span>
                  {analysisWindowActive && (
                    <span className="text-[10px] uppercase tracking-wide font-bold px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/30">
                      Active
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5">
                  <label className="text-xs text-muted-foreground">From</label>
                  <input
                    type="text" placeholder="0:00"
                    value={analysisStart}
                    onChange={e => setAnalysisStart(e.target.value)}
                    className="w-20 text-xs border border-border rounded px-2 py-1 bg-background text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/40 font-mono"
                  />
                </div>
                <div className="flex items-center gap-1.5">
                  <label className="text-xs text-muted-foreground">To</label>
                  <input
                    type="text" placeholder={formatDuration(total)}
                    value={analysisEnd}
                    onChange={e => setAnalysisEnd(e.target.value)}
                    className="w-20 text-xs border border-border rounded px-2 py-1 bg-background text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/40 font-mono"
                  />
                </div>
                {/* Quick presets */}
                <div className="flex items-center gap-1">
                  {[
                    { label: "First 5 min",  s: 0, e: Math.min(300, total) },
                    { label: "Last 5 min",   s: Math.max(0, total - 300), e: total },
                    { label: "Middle half",  s: total * 0.25, e: total * 0.75 },
                  ].map(p => (
                    <button key={p.label}
                      onClick={() => { setAnalysisStart(formatDuration(p.s)); setAnalysisEnd(formatDuration(p.e)); }}
                      className="text-[11px] px-2 py-1 rounded border border-border bg-background text-muted-foreground hover:text-foreground hover:border-primary/50">
                      {p.label}
                    </button>
                  ))}
                </div>
                {analysisWindowActive && (
                  <button
                    onClick={() => { setAnalysisStart(""); setAnalysisEnd(""); }}
                    className="text-xs text-muted-foreground hover:text-foreground underline ml-auto">
                    Show full session
                  </button>
                )}
                <p className="basis-full text-[11px] text-muted-foreground">
                  Format <code className="bg-muted px-1 rounded">M:SS</code> (e.g. <code className="bg-muted px-1 rounded">3:30</code>) or seconds. Full session is {formatDuration(total)}.
                  {analysisWindowActive && " All stats, charts and exports below reflect just this slice."}
                </p>
              </CardContent>
            </Card>
          );
        })()}

        {/* KPIs */}
        <div className="grid grid-cols-4 md:grid-cols-8 gap-3">
          {([
            { label: "Total",    value: formatDuration(stats.duration),              color: "text-primary" },
            { label: "Active",   value: formatDuration(stats.totalActiveTime),       color: "text-[hsl(var(--chart-3))]" },
            { label: "Rest",     value: formatDuration(stats.totalRestTime),         color: "text-muted-foreground",
              sub: stats.totalDrillTime > 0 ? `+ ${formatDuration(stats.totalDrillTime)} drill` : `${stats.restSegments.length} segs` },
            { label: "Strokes",  value: stats.strokeCount.toLocaleString(),          color: "text-primary",
              sub: stats.strokeCountSource === "device" ? "from device"
                 : stats.strokeCountSource === "oar"    ? "oar reversals"
                 : undefined },
            { label: "Avg Rate", value: `${stats.avgStrokeRate.toFixed(1)} spm`,     color: "text-primary",
              sub: effectiveNkMeta ? "from NK" : undefined },
            // Distance and Pace tiles only appear when NK SpeedCoach GPS data
            // was attached — they're device-truth from the boat-mounted unit
            // so we surface them in the headline row rather than buried in
            // the NK panel below. Hidden entirely when no GPS source exists.
            ...(stats.nkDistanceM && stats.nkDistanceM > 0 ? [{
              label: "Distance",
              value: `${(stats.nkDistanceM / 1000).toFixed(2)} km`,
              color: "text-primary",
              sub: stats.nkDistancePerStroke ? `${stats.nkDistancePerStroke.toFixed(1)} m/stroke · from NK` : "from NK",
            }] : []),
            ...(stats.nkAvgPer500s && stats.nkAvgPer500s > 0 ? [{
              label: "Avg Pace",
              value: (() => {
                const p = stats.nkAvgPer500s; const m = Math.floor(p / 60); const s = Math.round(p % 60);
                return `${m}:${String(s).padStart(2, "0")}/500m`;
              })(),
              color: "text-blue-500",
              sub: "from NK",
            }] : []),
            ...(stats.symmetryMeasurable && stats.symmetryScore !== undefined
              ? [{ label: "Symmetry", value: `${stats.symmetryScore.toFixed(1)}%`, color: "text-primary" }]
              : []),
          ] as { label: string; value: string; color: string; sub?: string }[]).map(({ label, value, color, sub }) => (
            <Card key={label} className="col-span-2 md:col-span-1">
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">{label}</p>
                <p className={`text-lg font-bold mt-1 leading-tight ${color}`} data-testid={`kpi-${label.toLowerCase().replace(" ","-")}`}>{value}</p>
                {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
              </CardContent>
            </Card>
          ))}
        </div>

        {/* ── Workout Breakdown — time rowing / resting / drilling ── */}
        {(() => {
          const total  = Math.max(stats.duration, 1);
          const active = Math.max(0, stats.totalActiveTime);
          const rest   = Math.max(0, stats.totalRestTime);
          const drill  = Math.max(0, stats.totalDrillTime);
          const pct    = (v: number) => (v / total) * 100;
          const rows = [
            { key: "row",   label: "Rowing",  time: active, pctVal: pct(active), barClass: "bg-[hsl(var(--chart-3))]", dot: "bg-[hsl(var(--chart-3))]",
              sub: `${stats.strokeCount.toLocaleString()} strokes · avg ${stats.avgStrokeRate.toFixed(1)} spm` },
            { key: "rest", label: "Resting", time: rest,   pctVal: pct(rest),   barClass: "bg-muted-foreground/60", dot: "bg-muted-foreground",
              sub: `${stats.restSegments.length} segment${stats.restSegments.length !== 1 ? "s" : ""} — boat stopped` },
            { key: "drill",label: "Drills",  time: drill,  pctVal: pct(drill),  barClass: "bg-orange-400", dot: "bg-orange-400",
              sub: `${stats.drillSegments.length} segment${stats.drillSegments.length !== 1 ? "s" : ""} — low-rate / light paddle` },
          ];
          return (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base">Workout Breakdown</CardTitle>
                <CardDescription>
                  Estimated time spent rowing, resting, and doing drills — based on boat motion and stroke rate.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* Stacked proportional bar */}
                <div className="h-3 w-full rounded-full overflow-hidden bg-muted flex">
                  {rows.filter(r => r.time > 0).map(r => (
                    <div key={r.key} className={r.barClass} style={{ width: `${r.pctVal}%` }} title={`${r.label}: ${formatDuration(r.time)}`} />
                  ))}
                </div>
                {/* Per-row breakdown */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {rows.map(r => (
                    <div key={r.key} className="rounded-lg border border-border bg-card/40 p-3">
                      <div className="flex items-center gap-2">
                        <span className={`inline-block h-2.5 w-2.5 rounded-full ${r.dot}`} />
                        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{r.label}</p>
                      </div>
                      <p className="text-lg font-bold mt-1 leading-tight text-foreground">{formatDuration(r.time)}</p>
                      <p className="text-xs text-muted-foreground">{r.pctVal.toFixed(0)}% of session</p>
                      <p className="text-[11px] text-muted-foreground mt-1.5 leading-snug">{r.sub}</p>
                    </div>
                  ))}
                </div>
                <p className="text-[11px] text-muted-foreground">
                  Total session: <span className="font-medium text-foreground">{formatDuration(stats.duration)}</span>.
                  Rowing = active stroking · Resting = boat stationary · Drills = sustained low-rate paddle.
                </p>
              </CardContent>
            </Card>
          );
        })()}

        {/* ── Consistency Score Cards ── */}
        <div className="space-y-2">
          <p className="text-[11px] text-muted-foreground">
            <span className="font-semibold text-foreground">CV</span> = Coefficient of Variation (standard deviation ÷ mean, as %).
            Lower means more consistent stroke-to-stroke. Rate CV under 8% and Force CV under 15% are excellent.
            {stats.steadyStrokeCount > 0 && stats.steadyStrokeCount < stats.strokeCount && (
              <>
                {" "}Evaluated over <span className="font-semibold text-foreground">{stats.steadyStrokeCount}</span> steady strokes
                {" "}(of {stats.strokeCount} total) — drills, rest, and rate-change zones are excluded so the score reflects
                rhythm-holding, not deliberate variation.
              </>
            )}
          </p>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            {[
              {
                label: "Rate Consistency",
                value: `${stats.spmCV.toFixed(1)}% CV`,
                sub: stats.spmCV < 8 ? "Excellent" : stats.spmCV < 15 ? "Moderate" : "Variable",
                color: stats.spmCV < 8 ? "text-green-600 dark:text-green-400" : stats.spmCV < 15 ? "text-orange-500" : "text-red-500",
                help: "Coefficient of Variation in stroke rate (std ÷ mean). Lower = steadier rhythm.",
              },
              {
                label: "Force Consistency",
                value: `${stats.forceCV.toFixed(1)}% CV`,
                sub: stats.forceCV < 15 ? "Excellent" : stats.forceCV < 28 ? "Moderate" : "Variable",
                color: stats.forceCV < 15 ? "text-green-600 dark:text-green-400" : stats.forceCV < 28 ? "text-orange-500" : "text-red-500",
                help: "Coefficient of Variation in peak drive force (std ÷ mean). Lower = more repeatable power.",
              },
              ...(stats.symmetryMeasurable ? [{
                label: "Avg Symmetry",
                value: `${stats.avgSymmetry.toFixed(1)}%`,
                sub: stats.avgSymmetry > 85 ? "Balanced" : stats.avgSymmetry > 70 ? "Slight imbalance" : "Imbalanced",
                color: stats.avgSymmetry > 85 ? "text-green-600 dark:text-green-400" : stats.avgSymmetry > 70 ? "text-orange-500" : "text-red-500",
                help: "Left/right balance of the stroke. 100% = perfectly even.",
              }] : []),
              {
                label: "Fatigue Trend",
                value: `${stats.forceTrendPct > 0 ? "+" : ""}${stats.forceTrendPct.toFixed(1)}%`,
                sub: Math.abs(stats.forceTrendPct) < 5 ? "Stable" : stats.forceTrendPct < 0 ? "Declining" : "Improving",
                color: Math.abs(stats.forceTrendPct) < 5 ? "text-green-600 dark:text-green-400" : stats.forceTrendPct < -10 ? "text-red-500" : "text-orange-500",
                help: "Change in average peak force from the first half of the piece to the second half.",
                icon: Math.abs(stats.forceTrendPct) < 5
                  ? <Minus className="h-4 w-4 inline-block mb-0.5 mr-0.5" />
                  : stats.forceTrendPct < 0
                    ? <TrendingDown className="h-4 w-4 inline-block mb-0.5 mr-0.5" />
                    : <TrendingUp className="h-4 w-4 inline-block mb-0.5 mr-0.5" />,
              },
            ].map(({ label, value, sub, color, icon, help }) => (
              <Card key={label}>
                <CardContent className="p-4">
                  <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide" title={help}>{label}</p>
                  <p className={`text-xl font-bold mt-1 leading-tight ${color}`}>{icon}{value}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        {/* ── Catch / Finish Angle Cards ── */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          {[
            {
              label: "Avg Catch Angle",
              value: `${stats.avgCatchAngle.toFixed(1)}°`,
              sub: stats.catchAngleFromDevice ? "from device · NK oarlock" : "Oar angle at blade entry",
              color: "text-[hsl(var(--chart-1))]",
            },
            {
              label: "Avg Finish Angle",
              value: `${stats.avgFinishAngle.toFixed(1)}°`,
              sub: "Oar angle at blade exit",
              color: "text-[hsl(var(--chart-2))]",
            },
            {
              label: "Avg Arc",
              value: `${stats.avgArcDeg.toFixed(1)}°`,
              sub: "Total sweep per stroke",
              color: "text-primary",
            },
            {
              label: "Avg Stroke Length",
              value: `${(stats.avgStrokeLength * 100).toFixed(0)} cm`,
              sub: `Handle travel · ${(stats.inboardM * 100).toFixed(0)} cm inboard`,
              color: "text-primary",
            },
            {
              label: "Blade Arc",
              value: stats.avgBladeArcM > 0 ? `${(stats.avgBladeArcM * 100).toFixed(0)} cm` : "—",
              sub: stats.avgBladeArcM > 0
                ? `Through water · gearing ${(stats.outboardM / Math.max(stats.inboardM, 0.01)).toFixed(2)}×`
                : "Needs oar arc data",
              color: "text-primary",
            },
            {
              label: "Arc Consistency",
              value: `${stats.arcCVPct.toFixed(1)}% CV`,
              sub: stats.arcCVPct < 8 ? "Very consistent" : stats.arcCVPct < 15 ? "Moderate" : "Variable",
              color: stats.arcCVPct < 8 ? "text-green-600 dark:text-green-400" : stats.arcCVPct < 15 ? "text-orange-500" : "text-red-500",
            },
          ].map(({ label, value, sub, color }) => (
            <Card key={label}>
              <CardContent className="p-4">
                <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">{label}</p>
                <p className={`text-xl font-bold mt-1 leading-tight ${color}`}>{value}</p>
                <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* ── Oar Height & Feather Cards ── */}
        {/* All values are accelerometer-derived proxies (degrees of handle
            pitch from a level baseline). Without a gyro on the oar we can't
            report absolute heights, only relative tilt. When the oar sensor
            wasn't connected/active for the session, stats.oarHeightValid is
            false and every card shows "—" rather than fabricated readings. */}
        <div className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h3 className="text-sm font-semibold text-foreground">Oar Handle Pitch & Feather</h3>
            <p className="text-xs text-muted-foreground">Relative tilt in degrees · proxy from oar sensor gravity</p>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3">
            {(() => {
              const v = stats.oarHeightValid;
              const fmt = (n: string, suffix: string) => v ? `${n}${suffix}` : "—";
              // Drive / recovery don't depend on oar pitch — catch and finish
              // indices come from the boat sensor and are always available.
              const dr = stats.driveRecoveryRatio;
              return [
                {
                  label: "Drive Time",
                  value: stats.avgDriveSec > 0 ? `${stats.avgDriveSec.toFixed(2)}s` : "—",
                  sub: stats.avgDriveSec > 0
                    ? (stats.driveRecoveryFromDevice ? "from device · NK" : "Catch → finish")
                    : "Need stroke detection",
                  color: "text-[hsl(var(--chart-3))]",
                },
                {
                  label: "Recovery Time",
                  value: stats.avgRecoverySec > 0 ? `${stats.avgRecoverySec.toFixed(2)}s` : "—",
                  sub: stats.avgRecoverySec > 0
                    ? (stats.driveRecoveryFromDevice ? "from device · NK" : "Finish → next catch")
                    : "Need stroke detection",
                  color: "text-[hsl(var(--chart-4))]",
                },
                {
                  label: "R:D Ratio",
                  value: dr > 0 ? `${dr.toFixed(2)} : 1` : "—",
                  sub: dr === 0 ? "Need stroke detection"
                    : dr >= 1.8 && dr <= 2.4 ? "On target (≈ 2:1)"
                    : dr < 1.8 ? "Rushing the slide"
                    : "Long recovery / drifting",
                  color: dr === 0 ? "text-muted-foreground"
                    : dr >= 1.8 && dr <= 2.4 ? "text-green-600 dark:text-green-400"
                    : dr < 1.5 || dr > 2.8 ? "text-red-500"
                    : "text-orange-500",
                },
                {
                  label: "Catch Pitch",
                  value: fmt(stats.avgCatchHeightDeg.toFixed(1), "°"),
                  sub: v ? "Handle tilt at blade entry" : "No oar sensor signal",
                  color: "text-[hsl(var(--chart-1))]",
                },
                {
                  label: "Finish Pitch",
                  value: fmt(stats.avgFinishHeightDeg.toFixed(1), "°"),
                  sub: v ? "Handle tilt at blade exit" : "No oar sensor signal",
                  color: "text-[hsl(var(--chart-2))]",
                },
                {
                  label: "Tap-down",
                  value: fmt(stats.avgTapDownDeg.toFixed(1), "°"),
                  sub: !v ? "No oar sensor signal"
                    : stats.avgTapDownDeg > 4 ? "Crisp extraction"
                    : stats.avgTapDownDeg > 1.5 ? "Moderate tap"
                    : "Soft / no tap",
                  color: !v ? "text-muted-foreground"
                    : stats.avgTapDownDeg > 4 ? "text-green-600 dark:text-green-400"
                    : stats.avgTapDownDeg > 1.5 ? "text-primary"
                    : "text-orange-500",
                },
                (() => {
                  const t = stats.avgTapDownTimeS;
                  const n = stats.tapDownTimeStrokeCount;
                  return {
                    label: "Tap-down Time",
                    value: (n >= 3 && t > 0) ? `${(t * 1000).toFixed(0)} ms` : "—",
                    sub: (n < 3 || t <= 0) ? "Need feathered strokes"
                      : t <= 0.25 ? "Quick extract + rotate"
                      : t <= 0.4  ? "Moderate extract + rotate"
                      : "Slow extract + rotate",
                    color: (n < 3 || t <= 0) ? "text-muted-foreground"
                      : t <= 0.25 ? "text-green-600 dark:text-green-400"
                      : t <= 0.4  ? "text-primary"
                      : "text-orange-500",
                  };
                })(),
                {
                  label: "Feather",
                  value: fmt(stats.avgFeatherDeg.toFixed(0), "°"),
                  sub: !v ? "No oar sensor signal"
                    : stats.avgFeatherDeg > 60 ? "Full feather"
                    : stats.avgFeatherDeg > 30 ? "Partial feather"
                    : "Squared / drill",
                  color: !v ? "text-muted-foreground"
                    : stats.avgFeatherDeg > 60 ? "text-green-600 dark:text-green-400"
                    : stats.avgFeatherDeg > 30 ? "text-primary"
                    : "text-orange-500",
                },
                {
                  label: "Pitch Consistency",
                  value: fmt(stats.heightCVPct.toFixed(1), "% CV"),
                  sub: !v ? "No oar sensor signal"
                    : stats.heightCVPct < 10 ? "Very consistent"
                    : stats.heightCVPct < 20 ? "Moderate"
                    : "Variable",
                  color: !v ? "text-muted-foreground"
                    : stats.heightCVPct < 10 ? "text-green-600 dark:text-green-400"
                    : stats.heightCVPct < 20 ? "text-orange-500"
                    : "text-red-500",
                },
                {
                  label: "Feather Consistency",
                  value: (v && stats.featherCVPct > 0) ? `${stats.featherCVPct.toFixed(1)}% CV` : "—",
                  sub: !v ? "No oar sensor signal"
                    : stats.featherCVPct === 0 ? "Need feathered strokes"
                    : stats.featherCVPct < 12 ? "Very consistent feather timing"
                    : stats.featherCVPct < 25 ? "Moderate timing variability"
                    : "Erratic feather timing",
                  color: !v || stats.featherCVPct === 0 ? "text-muted-foreground"
                    : stats.featherCVPct < 12 ? "text-green-600 dark:text-green-400"
                    : stats.featherCVPct < 25 ? "text-orange-500"
                    : "text-red-500",
                },
                // ── Labbé et al. 2019 derived metrics ─────────────────────
                (() => {
                  const dp = stats.avgDrivePct;
                  return {
                    label: "Drive %",
                    value: dp > 0 ? `${dp.toFixed(0)}%` : "—",
                    sub: dp === 0 ? "Need stroke detection"
                      : dp >= 35 && dp <= 45 ? "On target (~40% ref)"
                      : dp < 35 ? "Drive short / rushed"
                      : "Recovery short / rushing",
                    color: dp === 0 ? "text-muted-foreground"
                      : dp >= 35 && dp <= 45 ? "text-green-600 dark:text-green-400"
                      : dp < 30 || dp > 55 ? "text-red-500"
                      : "text-orange-500",
                  };
                })(),
                (() => {
                  const f = stats.avgForceFlatness;
                  const n = stats.flatnessStrokeCount;
                  return {
                    label: "Force Flatness",
                    value: (n >= 3 && f > 0) ? `${(f * 100).toFixed(0)}%` : "—",
                    sub: (n < 3 || f <= 0) ? "Need 3+ strokes"
                      : f >= 0.7 ? "Well-distributed power"
                      : f >= 0.55 ? "Moderately peaky"
                      : "Very peaky / spiked",
                    color: (n < 3 || f <= 0) ? "text-muted-foreground"
                      : f >= 0.7 ? "text-green-600 dark:text-green-400"
                      : f >= 0.55 ? "text-orange-500"
                      : "text-red-500",
                  };
                })(),
                (() => {
                  const fl = stats.avgFeatherLagS;
                  const ok = stats.sequencingValid;
                  return {
                    label: "Feather Lag",
                    value: ok ? `${(fl * 1000).toFixed(0)} ms` : "—",
                    sub: !ok ? "No feathering detected"
                      : fl < 0 ? "Feathering before finish"
                      : fl >= 0.05 && fl <= 0.25 ? "Clean release"
                      : fl > 0.25 ? "Late feather"
                      : "Very early feather",
                    color: !ok ? "text-muted-foreground"
                      : fl < 0 ? "text-red-500"
                      : fl >= 0.05 && fl <= 0.25 ? "text-green-600 dark:text-green-400"
                      : "text-orange-500",
                  };
                })(),
                (() => {
                  const sl = stats.avgSquareLeadS;
                  const ok = stats.sequencingValid;
                  return {
                    label: "Square Lead",
                    value: ok ? `${(sl * 1000).toFixed(0)} ms` : "—",
                    sub: !ok ? "No feathering detected"
                      : sl < 0 ? "Squaring after catch"
                      : sl >= 0.1 ? "Well-timed square-up"
                      : "Last-moment square",
                    color: !ok ? "text-muted-foreground"
                      : sl < 0 ? "text-red-500"
                      : sl >= 0.1 ? "text-green-600 dark:text-green-400"
                      : "text-orange-500",
                  };
                })(),
              ];
            })().map(({ label, value, sub, color }) => (
              <Card key={label}>
                <CardContent className="p-4">
                  <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">{label}</p>
                  <p className={`text-xl font-bold mt-1 leading-tight ${color}`}>{value}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        {/* ── Boat Run & Rower-Boat Sync ─────────────────────────────────── */}
        {/* Boat accelerometer = inertial reference ("ground"). These metrics
            describe how well the rower moves WITH the boat instead of
            disturbing its motion. Catch Impact and Recovery Smoothness work
            from the boat sensor alone; Sync needs the oar sensor too. */}
        <div className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h3 className="text-sm font-semibold text-foreground">Boat Run & Rower-Boat Sync</h3>
            <p className="text-xs text-muted-foreground">Boat sensor as inertial reference · move with the boat</p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {(() => {
              const sv = stats.boatSyncValid;
              const r  = stats.avgBoatSyncR;
              const ci = stats.avgCatchImpact;
              const rc = stats.avgRecoveryCV;
              // Each metric is "available" when its session aggregate is a
              // finite number — the per-stroke pass writes NaN for unmeasured
              // strokes and the averages skip them, so a >0 average means
              // we have at least one valid reading.
              const ciOK = Number.isFinite(ci) && ci > 0;
              const rcOK = Number.isFinite(rc) && rc > 0;
              return [
                {
                  label: "Rower-Boat Sync",
                  value: sv ? r.toFixed(2) : "—",
                  sub: !sv ? "Needs both boat + oar sensors"
                    : r >= 0.7 ? "In sync — moving with the boat"
                    : r >= 0.4 ? "Partially in sync"
                    : r >= 0   ? "Out of phase — fighting the boat"
                    : "Anti-correlated motion",
                  color: !sv ? "text-muted-foreground"
                    : r >= 0.7 ? "text-green-600 dark:text-green-400"
                    : r >= 0.4 ? "text-orange-500"
                    : "text-red-500",
                },
                {
                  label: "Catch Impact",
                  value: ciOK ? `${ci.toFixed(2)} m/s²` : "—",
                  sub: !ciOK ? "Need stroke detection"
                    : ci < 1.5 ? "Quiet catch — minimal boat check"
                    : ci < 3.5 ? "Moderate catch check"
                    : "Hard check — slamming the catch",
                  color: !ciOK ? "text-muted-foreground"
                    : ci < 1.5 ? "text-green-600 dark:text-green-400"
                    : ci < 3.5 ? "text-orange-500"
                    : "text-red-500",
                },
                {
                  label: "Recovery Smoothness",
                  value: rcOK ? `${rc.toFixed(1)}% CV` : "—",
                  sub: !rcOK ? "Need stroke detection"
                    : rc < 8  ? "Smooth glide — boat is set"
                    : rc < 15 ? "Some variability in the slide"
                    : "Choppy recovery — disturbing boat run",
                  color: !rcOK ? "text-muted-foreground"
                    : rc < 8  ? "text-green-600 dark:text-green-400"
                    : rc < 15 ? "text-orange-500"
                    : "text-red-500",
                },
              ];
            })().map(({ label, value, sub, color }) => (
              <Card key={label}>
                <CardContent className="p-4">
                  <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">{label}</p>
                  <p className={`text-xl font-bold mt-1 leading-tight ${color}`}>{value}</p>
                  <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        {/* ── Insights Panel ── */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Session Insights</CardTitle>
            <CardDescription>Auto-generated analysis based on stroke detection and force/rate metrics</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-2">
              {stats.insights.map((ins, i) => (
                <li key={i} className={`flex items-start gap-2.5 text-sm rounded-lg px-3 py-2.5 ${
                  ins.type === "good"    ? "bg-green-50 dark:bg-green-950/30 text-green-800 dark:text-green-300" :
                  ins.type === "warning" ? "bg-red-50 dark:bg-red-950/30 text-red-800 dark:text-red-300" :
                                          "bg-blue-50 dark:bg-blue-950/30 text-blue-800 dark:text-blue-300"
                }`}>
                  <span className="mt-0.5 shrink-0">
                    {ins.type === "good"    ? <CheckCircle className="h-4 w-4" /> :
                     ins.type === "warning" ? <AlertTriangle className="h-4 w-4" /> :
                                             <Info className="h-4 w-4" />}
                  </span>
                  <span>{ins.text}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>

        {(stats.restSegments.length > 0 || stats.drillSegments.length > 0) && (
          <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground bg-card border rounded-lg px-4 py-2.5">
            {stats.restSegments.length > 0 && (
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-3 h-3 rounded-sm bg-muted border shrink-0" />
                <strong>{stats.restSegments.length} rest segment{stats.restSegments.length !== 1 ? "s" : ""}</strong>
                ({formatDuration(stats.totalRestTime)}) — boat stopped
              </span>
            )}
            {stats.drillSegments.length > 0 && (
              <span className="flex items-center gap-1.5">
                <span className="inline-block w-3 h-3 rounded-sm bg-orange-200 dark:bg-orange-900/40 border border-orange-300 dark:border-orange-700 shrink-0" />
                <strong>{stats.drillSegments.length} drill segment{stats.drillSegments.length !== 1 ? "s" : ""}</strong>
                ({formatDuration(stats.totalDrillTime)}) — low-rate / light paddle
              </span>
            )}
            <span className="text-muted-foreground/60">Strokes within both are excluded from performance metrics.</span>
          </div>
        )}

        {/* ── Session Phase Breakdown ── */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Session Breakdown</CardTitle>
            <CardDescription>
              {stats.phases.filter(p => p.segType === "rowing").length} rowing piece{stats.phases.filter(p => p.segType === "rowing").length !== 1 ? "s" : ""}
              {stats.phases.filter(p => p.segType === "drill").length > 0 ? ` + ${stats.phases.filter(p => p.segType === "drill").length} drill segment${stats.phases.filter(p => p.segType === "drill").length !== 1 ? "s" : ""}` : ""} detected.
              Force is the deviation from your session average. Rate consistency requires a target rate per piece — without one, holding the wrong rate steadily would look "perfect" and a clean rate ramp would look "bad". Arc consistency is rate-normalised so legitimate arc-shrinks-with-rate doesn't get punished.
            </CardDescription>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            <p className="text-xs text-muted-foreground mb-3">
              Tip: enter the rate you were trying to hold in the <span className="font-medium text-foreground">Target spm</span> cell — Rate vs target then reports RMS deviation from plan plus the % of strokes within ±1 spm of target. Target arc is optional (it switches the Arc cons. column from rate-normalised residual CV to RMS-vs-plan).
            </p>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground uppercase tracking-wide">
                  <th className="text-left py-2 pr-3 font-medium">Segment</th>
                  <th className="text-left py-2 px-3 font-medium">Time</th>
                  <th className="text-center py-2 px-3 font-medium">Duration</th>
                  <th className="text-center py-2 px-3 font-medium">Strokes</th>
                  <th className="text-center py-2 px-3 font-medium">Avg Rate</th>
                  <th className="text-center py-2 px-3 font-medium" title="The rate you were trying to hold for this piece (spm). Required for the Rate cons. column to render.">Target spm</th>
                  <th className="text-center py-2 px-3 font-medium" title="Rate consistency: RMS deviation of stroke rate from your target spm, plus the % of strokes that landed within ±1 spm of target. Requires a target — there is no meaningful 'consistency' number without one.">Rate vs target</th>
                  <th className="text-center py-2 px-3 font-medium">Avg Arc</th>
                  <th className="text-center py-2 px-3 font-medium" title="Optional planned arc in degrees. Leave blank to fall back to rate-normalised residual CV inside the piece.">Target arc</th>
                  <th className="text-center py-2 px-3 font-medium" title="Arc consistency: RMS deviation from target arc if set, otherwise rate-normalised residual CV (variability left after subtracting the arc-vs-rate slope inside the piece).">Arc cons.</th>
                  <th className="text-center py-2 px-3 font-medium">Force vs avg</th>
                  {stats.symmetryMeasurable && (
                    <th className="text-center py-2 px-3 font-medium" title="Port-vs-starboard balance per piece. Only shown when both oars carry a sensor.">Symmetry</th>
                  )}
                </tr>
              </thead>
              <tbody>
                {stats.phases.map((ph, i) => (
                  <tr key={i} className={`border-b border-border/50 transition-colors ${
                    ph.segType === "drill"
                      ? "bg-orange-50/50 dark:bg-orange-950/10 hover:bg-orange-50 dark:hover:bg-orange-950/20"
                      : "hover:bg-muted/30"
                  }`}>
                    <td className="py-2.5 pr-3 whitespace-nowrap">
                      <span className={`inline-flex items-center gap-1.5 text-xs font-semibold px-2 py-0.5 rounded-full ${
                        ph.segType === "drill"
                          ? "bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-300"
                          : "bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300"
                      }`}>
                        {ph.segType === "drill" ? "⚙" : "🚣"} {ph.label}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-xs text-muted-foreground whitespace-nowrap">{ph.timeRange}</td>
                    <td className="py-2.5 px-3 text-center font-medium">{ph.durationMin} min</td>
                    <td className="text-center py-2.5 px-3">{ph.strokeCount > 0 ? ph.strokeCount : "—"}</td>
                    <td className="text-center py-2.5 px-3 font-medium">{ph.avgRate > 0 ? `${ph.avgRate} spm` : "—"}</td>
                    {/* Target spm — inline editable per piece */}
                    <td className="text-center py-2.5 px-3">
                      {ph.segType === "rowing" && ph.pieceNumber > 0 ? (
                        <input
                          type="number" min={10} max={50} step={0.5}
                          value={pieceTargets[ph.pieceNumber]?.targetRate ?? ""}
                          onChange={(e) => {
                            const v = e.target.value === "" ? undefined : Number(e.target.value);
                            setPieceTargets(prev => ({
                              ...prev,
                              [ph.pieceNumber]: { ...prev[ph.pieceNumber], targetRate: Number.isFinite(v as number) ? v : undefined },
                            }));
                          }}
                          placeholder="—"
                          className="w-16 px-2 py-0.5 text-xs text-center rounded border border-input bg-background hover:border-primary/50 focus:border-primary focus:outline-none"
                        />
                      ) : "—"}
                    </td>
                    {/* Rate consistency — REQUIRES a target rate. Per the user's
                        coaching brief, rate CV around the piece mean is not a
                        meaningful technical metric: a rower doing a clean rate
                        ramp gets a "bad" CV for following the plan, and a rower
                        holding 22 spm when asked for 20 gets a "perfect" CV
                        for missing the call. The honest question is always
                        "how often were you ON the target rate" — RMS deviation
                        from the planned spm, plus % of strokes inside ±1 spm. */}
                    <td className="text-center py-2.5 px-3">
                      {(() => {
                        if (ph.segType !== "rowing" || ph.avgRate <= 0) return <span className="text-muted-foreground">—</span>;
                        const tgt = pieceTargets[ph.pieceNumber]?.targetRate;
                        const samples = ph.spmSamples ?? [];
                        if (!tgt || tgt <= 0 || samples.length === 0) {
                          return <span className="text-muted-foreground text-xs italic" title="Rate consistency is only meaningful against a planned rate — e.g. 20 min @ 20 spm. Enter the target spm you were trying to hold in the Target column.">Set target</span>;
                        }
                        const rmse = Math.sqrt(samples.reduce((a, v) => a + (v - tgt) ** 2, 0) / samples.length);
                        const pctOff = (rmse / tgt) * 100;
                        const onRate = samples.filter(v => Math.abs(v - tgt) <= 1).length;
                        const onRatePct = (onRate / samples.length) * 100;
                        const color = pctOff < 4 ? "text-green-600 dark:text-green-400" : pctOff < 10 ? "text-orange-500" : "text-red-500";
                        return (
                          <span className={`text-xs font-medium ${color}`} title={`Avg ${ph.avgRate} vs target ${tgt} spm. RMS deviation: ±${rmse.toFixed(2)} spm. ${onRate} of ${samples.length} strokes (${onRatePct.toFixed(0)}%) were within ±1 spm of target.`}>
                            ±{rmse.toFixed(1)} <span className="text-muted-foreground">({onRatePct.toFixed(0)}% on)</span>
                          </span>
                        );
                      })()}
                    </td>
                    {/* Avg Arc — arc tooltip uses rate-normalised wording */}
                    <td className="text-center py-2.5 px-3 font-medium">{(ph.avgArc ?? 0) > 0 ? `${ph.avgArc}°` : "—"}</td>
                    {/* Target arc */}
                    <td className="text-center py-2.5 px-3">
                      {ph.segType === "rowing" && ph.pieceNumber > 0 && (ph.avgArc ?? 0) > 0 ? (
                        <input
                          type="number" min={30} max={140} step={1}
                          value={pieceTargets[ph.pieceNumber]?.targetArc ?? ""}
                          onChange={(e) => {
                            const v = e.target.value === "" ? undefined : Number(e.target.value);
                            setPieceTargets(prev => ({
                              ...prev,
                              [ph.pieceNumber]: { ...prev[ph.pieceNumber], targetArc: Number.isFinite(v as number) ? v : undefined },
                            }));
                          }}
                          placeholder="—"
                          className="w-16 px-2 py-0.5 text-xs text-center rounded border border-input bg-background hover:border-primary/50 focus:border-primary focus:outline-none"
                        />
                      ) : "—"}
                    </td>
                    {/* Arc consistency */}
                    <td className="text-center py-2.5 px-3">
                      {(() => {
                        if (ph.segType !== "rowing" || (ph.avgArc ?? 0) <= 0) return <span className="text-muted-foreground">—</span>;
                        const tgt = pieceTargets[ph.pieceNumber]?.targetArc;
                        const samples = ph.arcSamples ?? [];
                        if (tgt && tgt > 0 && samples.length > 0) {
                          const rmse = Math.sqrt(samples.reduce((a, v) => a + (v - tgt) ** 2, 0) / samples.length);
                          const pctOff = (rmse / tgt) * 100;
                          const color = pctOff < 5 ? "text-green-600 dark:text-green-400" : pctOff < 12 ? "text-orange-500" : "text-red-500";
                          return (
                            <span className={`text-xs font-medium ${color}`} title={`Avg ${ph.avgArc}° vs target ${tgt}°. RMS deviation: ±${rmse.toFixed(2)}° (${pctOff.toFixed(1)}%).`}>
                              ±{rmse.toFixed(1)}° <span className="text-muted-foreground">({pctOff.toFixed(1)}%)</span>
                            </span>
                          );
                        }
                        const cv = ph.arcCV;
                        if (cv === undefined || cv === null || !Number.isFinite(cv)) return <span className="text-muted-foreground" title="Per-piece arc CV wasn't stored with this past workout. Re-upload the original file to see it.">—</span>;
                        const color = cv < 8 ? "text-green-600 dark:text-green-400" : cv < 15 ? "text-orange-500" : "text-red-500";
                        return <span className={`text-xs font-medium ${color}`} title="Rate-normalised residual CV — variability left in the arc after removing the slope of arc-vs-rate inside this piece. Set a target to switch to deviation-from-plan.">{cv.toFixed(1)}% CV</span>;
                      })()}
                    </td>
                    <td className="text-center py-2.5 px-3 font-mono text-xs">{ph.avgForce > 0 ? ph.avgForce.toFixed(3) : "—"}</td>
                    <td className="text-center py-2.5 px-3">
                      {ph.forceVsSession !== 0 && ph.avgForce > 0 ? (
                        <span className={`text-xs font-medium px-1.5 py-0.5 rounded ${
                          Math.abs(ph.forceVsSession) < 3  ? "text-muted-foreground" :
                          ph.forceVsSession > 0 ? "text-green-600 dark:text-green-400 bg-green-50 dark:bg-green-950/30" :
                                                  "text-red-500 bg-red-50 dark:bg-red-950/30"
                        }`}>{ph.forceVsSession > 0 ? "+" : ""}{ph.forceVsSession.toFixed(1)}%</span>
                      ) : "—"}
                    </td>
                    {stats.symmetryMeasurable && (
                      <td className="text-center py-2.5 px-3">
                        {ph.avgSym > 0 ? (
                          <span className={`text-xs font-medium ${
                            ph.avgSym >= 85 ? "text-green-600 dark:text-green-400" :
                            ph.avgSym >= 70 ? "text-orange-500" : "text-red-500"
                          }`}>{ph.avgSym.toFixed(1)}%</span>
                        ) : "—"}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </CardContent>
        </Card>

        {/* ── Deviation Analysis + Popup Log ── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

          {/* Deviation Analysis */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">What Changes When You Leave the Band</CardTitle>
              <CardDescription>
                Force and symmetry compared between strokes inside and outside 18–22 spm.
                Are your popups more powerful? Do slow strokes hurt your balance?
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="space-y-3">
                {stats.deviationGroups.map(g => (
                  <div key={g.label} className="rounded-lg border p-4">
                    <div className="flex items-center justify-between mb-3">
                      <span className="text-sm font-semibold">{g.label}</span>
                      <span className="text-xs text-muted-foreground bg-muted rounded px-2 py-0.5">{g.count} strokes ({g.pct}%)</span>
                    </div>
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <p className="text-xs text-muted-foreground mb-0.5">Avg Force</p>
                        <p className="font-mono text-sm font-medium">{g.avgForce > 0 ? g.avgForce.toFixed(3) : "—"}</p>
                        {g.avgForce > 0 && (
                          <p className={`text-xs mt-0.5 font-medium ${
                            Math.abs(g.forceVsSession) < 2 ? "text-muted-foreground" :
                            g.forceVsSession > 0 ? "text-green-600 dark:text-green-400" : "text-red-500"
                          }`}>
                            {g.forceVsSession > 0 ? "+" : ""}{g.forceVsSession.toFixed(1)}% vs session avg
                          </p>
                        )}
                      </div>
                      <div>
                        <p className="text-xs text-muted-foreground mb-0.5">Avg Symmetry</p>
                        <p className={`text-sm font-medium ${
                          !stats.symmetryMeasurable ? "text-muted-foreground" :
                          g.avgSym >= 85 ? "text-green-600 dark:text-green-400" :
                          g.avgSym >= 70 ? "text-orange-500" : "text-red-500"
                        }`} title={!stats.symmetryMeasurable ? "Requires sensors on both a port and a starboard oar." : undefined}>{stats.symmetryMeasurable && g.avgSym > 0 ? `${g.avgSym.toFixed(1)}%` : "—"}</p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          {/* Popup Log */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Popup Log</CardTitle>
              <CardDescription>
                {stats.popupEvents.length === 0
                  ? "No popup sequences detected (3+ consecutive strokes above 24 spm)."
                  : `${stats.popupEvents.length} popup sequence${stats.popupEvents.length !== 1 ? "s" : ""} detected — exact timing and intensity.`}
              </CardDescription>
            </CardHeader>
            <CardContent>
              {stats.popupEvents.length === 0 ? (
                <div className="text-center py-8 text-muted-foreground text-sm">
                  No popups in this session.
                </div>
              ) : (
                <div className="rounded-md border overflow-auto max-h-[320px]">
                  <table className="w-full text-sm">
                    <thead className="sticky top-0 bg-card z-10">
                      <tr className="border-b text-xs text-muted-foreground uppercase tracking-wide">
                        <th className="text-left py-2 px-3 font-medium">#</th>
                        <th className="text-left py-2 px-3 font-medium">Start</th>
                        <th className="text-center py-2 px-3 font-medium">Duration</th>
                        <th className="text-center py-2 px-3 font-medium">Strokes</th>
                        <th className="text-center py-2 px-3 font-medium">Avg spm</th>
                        <th className="text-right py-2 px-3 font-medium">Peak spm</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.popupEvents.map((ev, i) => (
                        <tr key={i} className="border-b border-border/50 hover:bg-muted/30 transition-colors">
                          <td className="py-2.5 px-3 text-muted-foreground">{i + 1}</td>
                          <td className="py-2.5 px-3 font-medium">{formatTime(ev.startTime)}</td>
                          <td className="py-2.5 px-3 text-center text-muted-foreground">
                            {(ev.endTime - ev.startTime).toFixed(1)}s
                          </td>
                          <td className="py-2.5 px-3 text-center">{ev.strokeCount}</td>
                          <td className="py-2.5 px-3 text-center">
                            <span className="font-medium text-orange-500">{ev.avgSpm.toFixed(1)}</span>
                          </td>
                          <td className="py-2.5 px-3 text-right">
                            <span className="font-bold text-red-500">{ev.peakSpm.toFixed(1)}</span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

        </div>

        {/* ── STROKE RATE PER MINUTE — primary chart ── */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Stroke Rate — Per Stroke (Instantaneous SPM)</CardTitle>
            <CardDescription>
              Each dot = one stroke. Blue line = 5-stroke rolling average. Dashed lines mark 18 and 22 spm.
              Popups visible as spikes above the band.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={stats.spmData} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="time" type="number" domain={["dataMin", "dataMax"]}
                    tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                    label={{ value: "Session time", position: "insideBottomRight", offset: -10, fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                  />
                  <YAxis
                    tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                    domain={[0, (dataMax: number) => Math.max(32, Math.ceil(dataMax / 2) * 2)]}
                    label={{ value: "spm", angle: -90, position: "insideLeft", offset: 14, fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                  />
                  <Tooltip
                    contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                    labelFormatter={v => `Time: ${formatClockTime(Number(v))}`}
                    formatter={(v: number, name: string) => [
                      `${v.toFixed(1)} spm`,
                      name === "instantSpm" ? "Stroke" : "5-stroke avg",
                    ]}
                  />
                  {stats.restSegments.map((seg, i) => (
                    <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.5} strokeOpacity={0} />
                  ))}
                  {stats.drillSegments.map((seg, i) => (
                    <ReferenceArea key={`d${i}`} x1={seg.start} x2={seg.end} fill="rgb(251 146 60)" fillOpacity={0.15} strokeOpacity={0} />
                  ))}
                  <ReferenceLine y={18} stroke={CHART_COLORS.green}  strokeDasharray="5 3" strokeOpacity={0.7} />
                  <ReferenceLine y={22} stroke={CHART_COLORS.orange} strokeDasharray="5 3" strokeOpacity={0.7} />
                  <ReferenceLine y={26} stroke={CHART_COLORS.red}    strokeDasharray="3 4" strokeOpacity={0.4} />
                  <Scatter dataKey="instantSpm" name="instantSpm" fill={CHART_COLORS.blue} fillOpacity={0.35} isAnimationActive={false} />
                  <Line
                    dataKey="rollingAvgSpm" name="rollingAvgSpm"
                    stroke={CHART_COLORS.blue} strokeWidth={2} dot={false}
                    isAnimationActive={false} connectNulls
                  />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
            <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
              <span className="flex items-center gap-1"><span className="inline-block w-3 h-0.5 bg-green-500" /> 18 spm</span>
              <span className="flex items-center gap-1"><span className="inline-block w-3 h-0.5 bg-orange-500" /> 22 spm</span>
              <span className="flex items-center gap-1"><span className="inline-block w-3 h-0.5 bg-red-500 opacity-50" /> 26 spm (popup zone)</span>
            </div>
          </CardContent>
        </Card>

        {/* ── Force Trend (Fatigue) + SPM Distribution ── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Force Per Stroke — Fatigue Trend</CardTitle>
              <CardDescription>
                Peak force for each stroke. Orange line = linear trend.
                {stats.forceTrendPct < -5 ? ` Declining ${Math.abs(stats.forceTrendPct).toFixed(0)}% over session.` :
                 stats.forceTrendPct > 5  ? ` Rising ${stats.forceTrendPct.toFixed(0)}% — good progression.` :
                                             " Stable output throughout."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={stats.forceByStroke} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis
                      dataKey="time" type="number" domain={["dataMin","dataMax"]}
                      tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                      label={{ value: "Session time", position: "insideBottomRight", offset: -10, fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                    />
                    <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                      label={{ value: "Force (g)", angle: -90, position: "insideLeft", offset: 14, fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                    />
                    <Tooltip
                      contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                      labelFormatter={v => `Time: ${formatClockTime(Number(v))}`}
                      formatter={(v: number, name: string) => [v.toFixed(3), name === "force" ? "Peak force" : "Trend"]}
                    />
                    {stats.restSegments.map((seg, i) => (
                      <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.4} strokeOpacity={0} />
                    ))}
                    {stats.drillSegments.map((seg, i) => (
                      <ReferenceArea key={`d${i}`} x1={seg.start} x2={seg.end} fill="rgb(251 146 60)" fillOpacity={0.15} strokeOpacity={0} />
                    ))}
                    <Scatter dataKey="force" name="force" fill={CHART_COLORS.blue} fillOpacity={0.3} isAnimationActive={false} />
                    <Line dataKey="trend" name="trend" stroke={CHART_COLORS.orange} strokeWidth={2} dot={false} isAnimationActive={false} connectNulls />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Stroke Rate Distribution</CardTitle>
              <CardDescription>
                How many strokes fell in each rate band. Target 18–22 spm highlighted.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={stats.spmDistribution} layout="vertical" margin={{ top: 5, right: 40, left: 10, bottom: 5 }}>
                    <CartesianGrid strokeDasharray="3 3" horizontal={false} stroke="hsl(var(--border))" />
                    <XAxis type="number" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                      label={{ value: "Strokes", position: "insideBottomRight", offset: -5, fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                    />
                    <YAxis type="category" dataKey="band" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" width={44} />
                    <Tooltip
                      contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                      formatter={(v: number, _name: string, props) => [
                        `${v} strokes (${props.payload.pct}%)`,
                        "Count",
                      ]}
                    />
                    <Bar dataKey="count" isAnimationActive={false} radius={[0,3,3,0]}
                      label={{ position: "right", fontSize: 10, fill: "hsl(var(--muted-foreground))",
                        formatter: (_v: unknown, entry: { payload?: { pct: number } }) => entry?.payload?.pct ? `${entry.payload.pct}%` : "" }}
                      fill={CHART_COLORS.blue}
                      fillOpacity={0.7}
                    />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <p className="text-xs text-muted-foreground text-center mt-1">
                {stats.steadyPct.toFixed(0)}% of strokes in the 18–22 spm steady-state band
              </p>
            </CardContent>
          </Card>
        </div>

        {/* ── Symmetry Over Time ── */}
        {/* Only shown when sensors are mounted on both a port AND a starboard
            oar — without contralateral data this would just be boat-vs-oar
            magnitude similarity wearing a "symmetry" label. */}
        {stats.symmetryMeasurable && (() => {
          // Parse MM:SS or SS string → seconds
          const parseMmSs = (s: string): number | null => {
            if (!s.trim()) return null;
            const parts = s.trim().split(":");
            if (parts.length === 2) {
              const m = parseInt(parts[0], 10), sec = parseFloat(parts[1]);
              if (isNaN(m) || isNaN(sec)) return null;
              return m * 60 + sec;
            }
            const sec = parseFloat(s);
            return isNaN(sec) ? null : sec;
          };
          const winStart = parseMmSs(symWindowStart);
          const winEnd   = parseMmSs(symWindowEnd);
          const hasWindow = winStart !== null || winEnd !== null;
          const wStart = winStart ?? 0;
          const wEnd   = winEnd   ?? stats.duration;

          const windowStrokes = hasWindow
            ? stats.strokes.filter(s => s.time >= wStart && s.time <= wEnd)
            : stats.strokes;
          const windowAvgSym = windowStrokes.length > 0
            ? meanOf(windowStrokes.map(s => s.symmetry * 100))
            : null;

          // Rate buckets for the symmetry-by-rate chart
          const RATE_BUCKETS = [
            { label: "<18",   min: 0,   max: 18 },
            { label: "18–20", min: 18,  max: 20 },
            { label: "20–22", min: 20,  max: 22 },
            { label: "22–24", min: 22,  max: 24 },
            { label: "24–26", min: 24,  max: 26 },
            { label: "≥26",   min: 26,  max: Infinity },
          ];
          const rateSymData = RATE_BUCKETS
            .map(b => {
              const bucket = stats.strokes.filter(s => s.instantSpm >= b.min && s.instantSpm < b.max);
              if (bucket.length === 0) return null;
              const avg = meanOf(bucket.map(s => s.symmetry * 100));
              return { rate: b.label, avgSym: Math.round(avg * 10) / 10, count: bucket.length, delta: avg - stats.avgSymmetry };
            })
            .filter(Boolean) as { rate: string; avgSym: number; count: number; delta: number }[];

          return (
            <>
              <Card>
                <CardHeader className="pb-2">
                  <CardTitle className="text-base">Boat/Oar Symmetry Per Stroke</CardTitle>
                  <CardDescription>
                    Per-stroke balance between {label1} and {label2}. Orange trend line shows drift over session.
                    {stats.symTrendPct < -5 ? ` Symmetry declined ${Math.abs(stats.symTrendPct).toFixed(1)} pp — technique may deteriorate under fatigue.` :
                     stats.symTrendPct >  5 ? ` Symmetry improved ${stats.symTrendPct.toFixed(1)} pp over the session.` :
                                               ""}
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="h-[240px] w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={stats.symByStroke} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                        <XAxis
                          dataKey="time" type="number" domain={["dataMin","dataMax"]}
                          tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                          label={{ value: "Session time", position: "insideBottomRight", offset: -10, fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                        />
                        <YAxis
                          tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                          domain={[0, 100]}
                          label={{ value: "%", angle: -90, position: "insideLeft", offset: 14, fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                        />
                        <Tooltip
                          contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                          labelFormatter={v => `Time: ${formatClockTime(Number(v))}`}
                          formatter={(v: number, name: string) => [`${v.toFixed(1)}%`, name === "symmetry" ? "Symmetry" : "Trend"]}
                        />
                        {stats.restSegments.map((seg, i) => (
                          <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.4} strokeOpacity={0} />
                        ))}
                        {stats.drillSegments.map((seg, i) => (
                          <ReferenceArea key={`d${i}`} x1={seg.start} x2={seg.end} fill="rgb(251 146 60)" fillOpacity={0.15} strokeOpacity={0} />
                        ))}
                        {hasWindow && (
                          <ReferenceArea x1={wStart} x2={wEnd} fill="hsl(var(--primary))" fillOpacity={0.08} stroke="hsl(var(--primary))" strokeOpacity={0.4} strokeDasharray="4 3" />
                        )}
                        <ReferenceLine y={85} stroke={CHART_COLORS.green}  strokeDasharray="5 3" strokeOpacity={0.6} />
                        <ReferenceLine y={70} stroke={CHART_COLORS.orange} strokeDasharray="5 3" strokeOpacity={0.5} />
                        <Scatter dataKey="symmetry" name="symmetry" fill={CHART_COLORS.purple} fillOpacity={0.3} isAnimationActive={false} />
                        <Line dataKey="trend" name="trend" stroke={CHART_COLORS.orange} strokeWidth={2} dot={false} isAnimationActive={false} connectNulls />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="flex items-center gap-4 mt-2 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1"><span className="inline-block w-3 h-0.5 bg-green-500" /> 85% (good)</span>
                    <span className="flex items-center gap-1"><span className="inline-block w-3 h-0.5 bg-orange-500" /> 70% (threshold)</span>
                  </div>

                  {/* Time-window filter */}
                  <div className="mt-4 pt-4 border-t">
                    <p className="text-xs font-medium text-foreground mb-2">Analyse a time window</p>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="flex items-center gap-1.5">
                        <label className="text-xs text-muted-foreground w-8">From</label>
                        <input
                          type="text" placeholder="0:00"
                          value={symWindowStart}
                          onChange={e => setSymWindowStart(e.target.value)}
                          className="w-20 text-xs border border-border rounded px-2 py-1 bg-background text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/40"
                        />
                      </div>
                      <div className="flex items-center gap-1.5">
                        <label className="text-xs text-muted-foreground w-4">To</label>
                        <input
                          type="text" placeholder={formatTime(stats.duration)}
                          value={symWindowEnd}
                          onChange={e => setSymWindowEnd(e.target.value)}
                          className="w-20 text-xs border border-border rounded px-2 py-1 bg-background text-foreground placeholder:text-muted-foreground/50 focus:outline-none focus:ring-2 focus:ring-primary/40"
                        />
                      </div>
                      {hasWindow && (
                        <button
                          onClick={() => { setSymWindowStart(""); setSymWindowEnd(""); }}
                          className="text-xs text-muted-foreground hover:text-foreground underline">
                          Clear
                        </button>
                      )}
                      {hasWindow && windowAvgSym !== null && (
                        <div className="flex items-center gap-2 ml-auto bg-muted/50 rounded-lg px-3 py-1.5">
                          <span className="text-xs text-muted-foreground">{windowStrokes.length} strokes · Avg symmetry:</span>
                          <span className={`text-sm font-bold ${
                            windowAvgSym >= 85 ? "text-green-600 dark:text-green-400" :
                            windowAvgSym >= 70 ? "text-orange-500" : "text-red-500"
                          }`}>{windowAvgSym.toFixed(1)}%</span>
                          <span className={`text-xs font-medium ${
                            windowAvgSym - stats.avgSymmetry > 1 ? "text-green-600 dark:text-green-400" :
                            windowAvgSym - stats.avgSymmetry < -1 ? "text-red-500" : "text-muted-foreground"
                          }`}>
                            ({windowAvgSym - stats.avgSymmetry > 0 ? "+" : ""}{(windowAvgSym - stats.avgSymmetry).toFixed(1)} pp vs session)
                          </span>
                        </div>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mt-1.5">Enter times as MM:SS (e.g. 4:30). The selected range highlights on the chart above.</p>
                  </div>
                </CardContent>
              </Card>

              {/* ── Symmetry by Stroke Rate ── */}
              {rateSymData.length >= 2 && (
                <Card>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-base">Symmetry by Stroke Rate</CardTitle>
                    <CardDescription>
                      Average boat/oar balance at each rate range. Shows whether higher rates compromise your balance.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="h-[220px] w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={rateSymData} margin={{ top: 5, right: 16, left: 0, bottom: 5 }}>
                          <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                          <XAxis dataKey="rate" tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                            label={{ value: "Stroke rate (spm)", position: "insideBottomRight", offset: -10, fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                          <YAxis domain={[0, 100]} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                            label={{ value: "%", angle: -90, position: "insideLeft", offset: 14, fontSize: 11, fill: "hsl(var(--muted-foreground))" }} />
                          <Tooltip
                            contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                            formatter={(v: number, _n: string, entry) => [
                              `${v.toFixed(1)}%  (${(entry.payload as { count: number }).count} strokes)`,
                              "Avg symmetry"
                            ]}
                          />
                          <ReferenceLine y={stats.avgSymmetry} stroke={CHART_COLORS.orange} strokeDasharray="5 3" strokeOpacity={0.7}
                            label={{ value: `Session avg ${stats.avgSymmetry.toFixed(0)}%`, position: "insideTopLeft", fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                          <ReferenceLine y={85} stroke={CHART_COLORS.green} strokeDasharray="5 3" strokeOpacity={0.5} />
                          <Bar dataKey="avgSym" name="avgSym" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                            {rateSymData.map((entry, i) => (
                              <Cell key={i}
                                fill={entry.avgSym >= 85 ? CHART_COLORS.green : entry.avgSym >= 70 ? CHART_COLORS.orange : CHART_COLORS.red}
                                fillOpacity={0.8}
                              />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {rateSymData.map(b => (
                        <div key={b.rate} className="flex items-center justify-between rounded-lg border px-3 py-2 text-xs">
                          <span className="font-medium text-foreground">{b.rate} spm</span>
                          <span className={`font-bold ${b.avgSym >= 85 ? "text-green-600 dark:text-green-400" : b.avgSym >= 70 ? "text-orange-500" : "text-red-500"}`}>
                            {b.avgSym.toFixed(1)}%
                          </span>
                          <span className={`text-[10px] ${b.delta > 1 ? "text-green-600 dark:text-green-400" : b.delta < -1 ? "text-red-500" : "text-muted-foreground"}`}>
                            {b.delta > 0 ? "+" : ""}{b.delta.toFixed(1)} pp
                          </span>
                        </div>
                      ))}
                    </div>
                  </CardContent>
                </Card>
              )}
            </>
          );
        })()}

        {/* Helpful note when the symmetry pieces are hidden */}
        {!stats.symmetryMeasurable && (
          <Card className="border-dashed">
            <CardContent className="py-4 text-sm text-muted-foreground">
              <span className="font-medium text-foreground">Port-vs-starboard symmetry is hidden</span> — it needs a sensor on a port oar <em>and</em> a sensor on a starboard oar. With only one oar instrumented (or sweep), there is no contralateral signal to compare, so any "symmetry" number would just be boat-vs-oar magnitude similarity. Configure multiple oar sensors in the boat config to unlock these cards.
            </CardContent>
          </Card>
        )}

        {/* ── Catch & Finish Angles Over Time ── */}
        {stats.strokes.some(s => s.arcDeg > 0) && (
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Catch &amp; Finish Angles Per Stroke</CardTitle>
              <CardDescription>
                Estimated from the {label2} sensor's swing plane: the two non-vertical axes are
                low-pass filtered (~1.5 s) to isolate the gravity projection, then atan2() between
                them gives the swing angle. Catch = local minimum, finish = local maximum within
                each stroke window. Angles are centred on the session mean (absolute zero depends
                on mounting). Arc = |finish&nbsp;−&nbsp;catch|.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="h-[260px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart
                    data={stats.strokes.filter(s => s.arcDeg > 0)}
                    margin={{ top: 5, right: 10, left: 0, bottom: 5 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis
                      dataKey="time" type="number" domain={["dataMin","dataMax"]}
                      tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                      label={{ value: "Session time", position: "insideBottomRight", offset: -10, fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                    />
                    <YAxis
                      tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                      label={{ value: "°", angle: -90, position: "insideLeft", offset: 14, fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                    />
                    <Tooltip
                      contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                      labelFormatter={v => `Time: ${formatClockTime(Number(v))}`}
                      formatter={(v: number, name: string) => [
                        `${v.toFixed(1)}°`,
                        name === "catchAngle" ? "Catch" : name === "finishAngle" ? "Finish" : "Arc",
                      ]}
                    />
                    <Legend wrapperStyle={{ fontSize: 11 }} formatter={v => v === "catchAngle" ? "Catch" : v === "finishAngle" ? "Finish" : "Arc"} />
                    {stats.restSegments.map((seg, i) => (
                      <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.4} strokeOpacity={0} />
                    ))}
                    {stats.drillSegments.map((seg, i) => (
                      <ReferenceArea key={`d${i}`} x1={seg.start} x2={seg.end} fill="rgb(251 146 60)" fillOpacity={0.15} strokeOpacity={0} />
                    ))}
                    <ReferenceLine y={0} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 2" strokeOpacity={0.5} />
                    <Scatter dataKey="catchAngle"  name="catchAngle"  fill={CHART_COLORS.blue}   fillOpacity={0.45} isAnimationActive={false} />
                    <Scatter dataKey="finishAngle" name="finishAngle" fill={CHART_COLORS.purple} fillOpacity={0.45} isAnimationActive={false} />
                    <Line   dataKey="arcDeg"       name="arcDeg"      stroke={CHART_COLORS.orange} strokeWidth={1.5} dot={false} isAnimationActive={false} connectNulls />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <div className="flex items-center gap-5 mt-2 text-xs text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#0079F2] opacity-70" /> Catch (°)
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-2.5 h-2.5 rounded-full bg-[#795EFF] opacity-70" /> Finish (°)
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="inline-block w-3 h-0.5 bg-[#FF8A00]" /> Arc (°)
                </span>
                <span className="ml-auto">Avg arc: {stats.avgArcDeg.toFixed(1)}° · CV: {stats.arcCVPct.toFixed(1)}%</span>
              </div>
            </CardContent>
          </Card>
        )}

        {/* ── 60 s bucket SPM overview ── */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Stroke Rate — 60-Second Buckets</CardTitle>
            <CardDescription>Average spm per minute of session — useful for spotting phase transitions</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-[200px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={stats.bucketSpm} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="time" tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                    label={{ value: "Session time", position: "insideBottomRight", offset: -10, fontSize: 10, fill: "hsl(var(--muted-foreground))" }}
                  />
                  <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" domain={[0, "auto"]}
                    label={{ value: "spm", angle: -90, position: "insideLeft", offset: 14, fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                  />
                  <Tooltip
                    contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                    labelFormatter={v => `~${formatClockTime(Number(v))}`}
                    formatter={(v: number) => [`${v} spm`, "Avg rate"]}
                  />
                  {stats.restSegments.map((seg, i) => (
                    <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.5} strokeOpacity={0} />
                  ))}
                  {stats.drillSegments.map((seg, i) => (
                    <ReferenceArea key={`d${i}`} x1={seg.start} x2={seg.end} fill="rgb(251 146 60)" fillOpacity={0.15} strokeOpacity={0} />
                  ))}
                  <ReferenceLine y={18} stroke={CHART_COLORS.green}  strokeDasharray="5 3" strokeOpacity={0.7} />
                  <ReferenceLine y={22} stroke={CHART_COLORS.orange} strokeDasharray="5 3" strokeOpacity={0.7} />
                  <Bar dataKey="spm" fill={CHART_COLORS.blue} fillOpacity={0.6} isAnimationActive={false} radius={[2,2,0,0]} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* ── Force Magnitude ── */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Force Magnitude Over Time</CardTitle>
            <CardDescription>
              &radic;(x&sup2;+y&sup2;+z&sup2;) for {label1} and {label2} — rest periods shaded, stroke peaks as vertical lines
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-[280px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient id="gS1" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor={CHART_COLORS.blue}   stopOpacity={0.3}/>
                      <stop offset="95%" stopColor={CHART_COLORS.blue}   stopOpacity={0}/>
                    </linearGradient>
                    <linearGradient id="gS2" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor={CHART_COLORS.orange} stopOpacity={0.3}/>
                      <stop offset="95%" stopColor={CHART_COLORS.orange} stopOpacity={0}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="time" type="number" domain={["dataMin","dataMax"]} tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                  <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                  <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }} labelFormatter={v => `Time: ${formatClockTime(Number(v))}`} />
                  <Legend />
                  {stats.restSegments.map((seg, i) => (
                    <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.4} strokeOpacity={0}
                      label={i===0 ? { value:"rest", position:"insideTop", fontSize:9, fill:"hsl(var(--muted-foreground))" } : undefined}
                    />
                  ))}
                  {stats.drillSegments.map((seg, i) => (
                    <ReferenceArea key={`d${i}`} x1={seg.start} x2={seg.end} fill="rgb(251 146 60)" fillOpacity={0.15} strokeOpacity={0}
                      label={i===0 ? { value:"drill", position:"insideTop", fontSize:9, fill:"hsl(var(--muted-foreground))" } : undefined}
                    />
                  ))}
                  {stats.strokes.map(s => (
                    <ReferenceLine key={s.strokeNumber} x={s.time} stroke={CHART_COLORS.blue} strokeOpacity={0.18} strokeWidth={1} />
                  ))}
                  <Area type="monotone" dataKey="s1mag" name={label1} stroke={CHART_COLORS.blue}   fill="url(#gS1)" fillOpacity={1} isAnimationActive={false} strokeWidth={1.5} />
                  <Area type="monotone" dataKey="s2mag" name={label2} stroke={CHART_COLORS.orange} fill="url(#gS2)" fillOpacity={1} isAnimationActive={false} strokeWidth={1.5} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* ── Raw Axes ── */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {[
            { label: label1, xKey: "s1x", yKey: "s1y", zKey: "s1z" },
            { label: label2, xKey: "s2x", yKey: "s2y", zKey: "s2z" },
          ].map(({ label, xKey, yKey, zKey }) => (
            <Card key={label}>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">{label} — Raw Axes (g)</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="h-[230px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                      <XAxis dataKey="time" type="number" domain={["dataMin","dataMax"]} tickFormatter={formatClockTime} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                      <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }} labelFormatter={v => `Time: ${formatClockTime(Number(v))}`} />
                      <Legend />
                      {stats.restSegments.map((seg, i) => (
                        <ReferenceArea key={`r${i}`} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.35} strokeOpacity={0} />
                      ))}
                      {stats.drillSegments.map((seg, i) => (
                        <ReferenceArea key={`d${i}`} x1={seg.start} x2={seg.end} fill="rgb(251 146 60)" fillOpacity={0.15} strokeOpacity={0} />
                      ))}
                      <Line type="monotone" dataKey={xKey} name="X" stroke={CHART_COLORS.blue}   dot={false} isAnimationActive={false} strokeWidth={1.5} />
                      <Line type="monotone" dataKey={yKey} name="Y" stroke={CHART_COLORS.purple} dot={false} isAnimationActive={false} strokeWidth={1.5} />
                      <Line type="monotone" dataKey={zKey} name="Z" stroke={CHART_COLORS.green}  dot={false} isAnimationActive={false} strokeWidth={1.5} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* ── Strokes table + Correlation ── */}
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2">
            <Card className="h-full">
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="text-base">Detected Strokes</CardTitle>
                    <CardDescription>{stats.strokeCount} active strokes — rest periods excluded</CardDescription>
                  </div>
                  <CSVLink data={stats.strokes} filename={`${fileName?.replace(/\.[^/.]+$/, "") ?? "session"}-strokes.csv`}>
                    <Button variant="outline" size="sm"><FileDown className="h-3.5 w-3.5 mr-1.5" /> CSV</Button>
                  </CSVLink>
                </div>
              </CardHeader>
              <CardContent>
                <div className="rounded-md border h-[340px] overflow-auto">
                  <Table>
                    <TableHeader className="sticky top-0 bg-card z-10">
                      <TableRow>
                        <TableHead className="w-[56px]">#</TableHead>
                        <TableHead>Time</TableHead>
                        <TableHead>Duration</TableHead>
                        <TableHead>Inst. SPM</TableHead>
                        <TableHead>Peak Force</TableHead>
                        {stats.symmetryMeasurable && (
                          <TableHead className="text-right">Symmetry</TableHead>
                        )}
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {stats.strokes.map(s => (
                        <TableRow key={s.strokeNumber} data-testid={`row-stroke-${s.strokeNumber}`}>
                          <TableCell className="font-medium text-muted-foreground">{s.strokeNumber}</TableCell>
                          <TableCell>{formatTime(s.time)}</TableCell>
                          <TableCell>{s.duration > 0 ? `${s.duration.toFixed(2)}s` : "—"}</TableCell>
                          <TableCell>
                            {s.instantSpm > 0 ? (
                              <span className={`font-medium ${
                                s.instantSpm > 24 ? "text-[hsl(var(--chart-4))]" :
                                s.instantSpm >= 18 ? "text-primary" : "text-muted-foreground"
                              }`}>
                                {s.instantSpm.toFixed(1)}
                              </span>
                            ) : "—"}
                          </TableCell>
                          <TableCell>{s.peakForce.toFixed(3)}</TableCell>
                          {stats.symmetryMeasurable && (
                            <TableCell className="text-right">
                              <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                                s.symmetry >= 0.9 ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400" :
                                s.symmetry >= 0.7 ? "bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400" :
                                                    "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400"
                              }`}>
                                {(s.symmetry * 100).toFixed(1)}%
                              </span>
                            </TableCell>
                          )}
                        </TableRow>
                      ))}
                      {stats.strokes.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={6} className="h-24 text-center text-muted-foreground">
                            No strokes detected in active segments.
                          </TableCell>
                        </TableRow>
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="lg:col-span-1">
            <Card className="h-full">
              <CardHeader>
                <CardTitle className="text-base">Sensor Correlation</CardTitle>
                <CardDescription>{label1} vs {label2} magnitude{stats.symmetryScore !== undefined ? ` — ${stats.symmetryScore.toFixed(1)}%` : ""}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="h-[300px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ScatterChart margin={{ top: 10, right: 10, bottom: 20, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis type="number" dataKey="s1mag" name={label1} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                        label={{ value: label1, position: "insideBottomRight", offset: -5, fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                      <YAxis type="number" dataKey="s2mag" name={label2} tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                        label={{ value: label2, angle: -90, position: "insideLeft", offset: 10, fontSize: 10, fill: "hsl(var(--muted-foreground))" }} />
                      <Tooltip cursor={{ strokeDasharray: "3 3" }} contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }} />
                      <Scatter name="Readings" data={scatterData} fill={CHART_COLORS.blue} fillOpacity={0.3} isAnimationActive={false} />
                    </ScatterChart>
                  </ResponsiveContainer>
                </div>
                <p className="text-xs text-muted-foreground mt-3 text-center">
                  A tight diagonal indicates good sensor agreement.
                </p>
              </CardContent>
            </Card>
          </div>
        </div>

      </main>
    </div>
  );
}
