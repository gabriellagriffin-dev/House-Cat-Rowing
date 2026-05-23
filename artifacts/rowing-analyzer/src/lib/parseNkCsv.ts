/**
 * NK SpeedCoach GPS / OmniSport CSV parser.
 *
 * NK exports vary across firmware versions but share a pattern:
 *   - Optional metadata block (key:value lines) at the top
 *   - A header row containing at minimum "Elapsed Time" and "Stroke Rate"
 *   - Data rows below the header
 *
 * This parser is intentionally tolerant of column reordering and missing
 * columns — every metric is optional. We never throw on a malformed cell;
 * we just skip that field for that row.
 */

export interface NkStrokeCoachPoint {
  /** seconds from session start */
  time: number;
  spm: number | null;
  speedMs: number | null;
  /** seconds per 500m, computed when speed is available */
  per500s: number | null;
  /** distance from start, metres */
  distanceM: number | null;
  heartRate: number | null;
  /** Catch angle as reported by the device (deg) */
  catchAngle: number | null;
  /** Drive length in metres, when present */
  driveLengthM: number | null;
  /** Power in watts, when present */
  power: number | null;
  /** Drive time in seconds, when present */
  driveTimeS: number | null;
  /** Recovery time in seconds, when present */
  recoveryTimeS: number | null;
  /** Lat/lng (decimal degrees), when GPS-equipped */
  lat: number | null;
  lng: number | null;
}

export interface NkMeta {
  /** Session-level totals as reported by the device, when present. */
  totalDistanceM: number | null;
  totalElapsedS: number | null;
  totalStrokes: number | null;
  avgSpm: number | null;
  avgSplit500: number | null;
  /** Per-stroke (or per-second) timeseries — whichever the file contains. */
  points: NkStrokeCoachPoint[];
  hasGps: boolean;
  hasHeartRate: boolean;
  hasPower: boolean;
  hasCatchAngle: boolean;
  /** Friendly source label for UI display. */
  source: "NK SpeedCoach";
}

export interface NkImportResult {
  meta: NkMeta;
  fileName: string;
}

// ── helpers ────────────────────────────────────────────────────────────────

/** "MM:SS.s" or "HH:MM:SS(.s)" or plain seconds → seconds; null on failure. */
function parseTime(v: string): number | null {
  const s = v.trim();
  if (!s) return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) {
    const n = parseFloat(s);
    return isFinite(n) ? n : null;
  }
  const parts = s.split(":");
  if (parts.length < 2 || parts.length > 3) return null;
  const nums = parts.map((p) => parseFloat(p));
  if (nums.some((n) => !isFinite(n))) return null;
  if (parts.length === 2) return nums[0] * 60 + nums[1];
  return nums[0] * 3600 + nums[1] * 60 + nums[2];
}

function toNum(v: string): number | null {
  const s = v.trim();
  if (!s || s === "-" || s === "--" || s.toLowerCase() === "n/a") return null;
  const n = parseFloat(s);
  return isFinite(n) ? n : null;
}

/** Pace "MM:SS.s" (per 500 m) → m/s. */
function paceToMs(v: string): number | null {
  const seconds = parseTime(v);
  if (seconds === null || seconds <= 0) return null;
  return 500 / seconds;
}

/** Split a CSV line, respecting "quoted, fields". */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (inQ) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQ = false;
        }
      } else {
        cur += c;
      }
    } else if (c === '"') {
      inQ = true;
    } else if (c === ",") {
      out.push(cur);
      cur = "";
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

/** Lower-cased, alphanumeric-only key for fuzzy header matching. */
function normKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Find first column index whose normalised header includes any of the keys. */
function findCol(headers: string[], keys: string[]): number {
  const normed = headers.map(normKey);
  for (let i = 0; i < normed.length; i++) {
    for (const k of keys) {
      if (normed[i].includes(k)) return i;
    }
  }
  return -1;
}

// ── main ───────────────────────────────────────────────────────────────────

/**
 * Quick sniff: does this CSV look like an NK SpeedCoach export?
 * Use this when classifying dropped files so we can ignore unrelated CSVs.
 */
export function looksLikeNkCsv(text: string): boolean {
  const head = text.slice(0, 4000).toLowerCase();
  // Common NK headers — at minimum we want elapsed-time + stroke-rate signal.
  const hasStrokeRate = head.includes("stroke rate");
  const hasElapsed = head.includes("elapsed time") || head.includes("elapsedtime");
  return hasStrokeRate && hasElapsed;
}

export async function parseNkCsvFile(file: File): Promise<NkImportResult> {
  const text = await file.text();
  return parseNkCsvText(text, file.name);
}

export function parseNkCsvText(text: string, fileName: string): NkImportResult {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((l) => l.trimEnd());

  // Find the header row: the one that contains "Stroke Rate" AND "Elapsed Time".
  // Everything above is metadata; everything below is data.
  //
  // NK SpeedCoach Pro exports have THREE header rows matching that filter:
  //   1) Session Summary    (one totals row beneath it)
  //   2) Interval Summaries (one totals row per interval)
  //   3) Per-Stroke Data    (one row per stroke — what we actually want)
  // The per-stroke block is always last, so pick the LAST match. Picking the
  // first match here used to grab the Session Summary header and silently
  // throw away the entire per-stroke timeseries, leaving downstream code with
  // a single "stroke" whose stats matched the file's session totals.
  let headerIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const norm = normKey(lines[i]);
    if (norm.includes("strokerate") && norm.includes("elapsedtime")) {
      headerIdx = i;
    }
  }
  if (headerIdx === -1) {
    throw new Error(
      "Could not find an NK SpeedCoach data header. Expected a row containing both 'Stroke Rate' and 'Elapsed Time'.",
    );
  }

  // Capture session-level totals from the metadata block above the header.
  // NK files vary, so this is best-effort.
  let totalDistanceM: number | null = null;
  let totalElapsedS: number | null = null;
  let totalStrokes: number | null = null;
  let avgSpm: number | null = null;
  let avgSplit500: number | null = null;
  for (let i = 0; i < headerIdx; i++) {
    const cells = splitCsvLine(lines[i]);
    for (let j = 0; j < cells.length - 1; j++) {
      const key = normKey(cells[j]);
      const valRaw = cells[j + 1];
      if (key.includes("totaldistance") && totalDistanceM === null) {
        totalDistanceM = toNum(valRaw);
      } else if (key.includes("totalelapsed") && totalElapsedS === null) {
        totalElapsedS = parseTime(valRaw);
      } else if (key.includes("totalstrokes") && totalStrokes === null) {
        totalStrokes = toNum(valRaw);
      } else if (key.includes("avgstrokerate") && avgSpm === null) {
        avgSpm = toNum(valRaw);
      } else if (
        (key.includes("avgsplit") || key.includes("avgpace")) &&
        avgSplit500 === null
      ) {
        avgSplit500 = parseTime(valRaw);
      }
    }
  }

  const headers = splitCsvLine(lines[headerIdx]);
  const colTime = findCol(headers, ["elapsedtime"]);
  const colSpm = findCol(headers, ["strokerate"]);
  // Prefer GPS speed columns; fall back to impeller.
  const colSpeedGps = findCol(headers, ["speedgps"]);
  const colSpeed = colSpeedGps !== -1 ? colSpeedGps : findCol(headers, ["speed"]);
  const colPaceGps = findCol(headers, ["pacegps", "pace500", "split"]);
  const colDistGps = findCol(headers, ["distancegps"]);
  const colDist = colDistGps !== -1 ? colDistGps : findCol(headers, ["distance"]);
  const colHr = findCol(headers, ["heartrate"]);
  const colCatch = findCol(headers, ["catch"]);
  const colDriveLen = findCol(headers, ["drivelength", "strokelength"]);
  const colPower = findCol(headers, ["power"]);
  const colDriveT = findCol(headers, ["drivetime"]);
  const colRecT = findCol(headers, ["recoverytime", "strokerecoverytime"]);
  const colLat = findCol(headers, ["lat"]);
  const colLng = findCol(headers, ["long", "lon"]);

  if (colTime === -1) {
    throw new Error("NK CSV header is missing an Elapsed Time column.");
  }

  const points: NkStrokeCoachPoint[] = [];
  let t0: number | null = null;
  let hasGps = false;
  let hasHeartRate = false;
  let hasPower = false;
  let hasCatchAngle = false;

  // GPS is also implied when the file has GPS-specific value columns populated,
  // even without an explicit lat/lng (NK firmware variants vary on this).
  const hasGpsDerivedCol = colSpeedGps !== -1 || colDistGps !== -1 || colPaceGps !== -1;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const cells = splitCsvLine(line);
    // Some NK exports have an "Interval" summary row interleaved — skip rows
    // whose elapsed-time column doesn't parse as a time value.
    const tRaw = cells[colTime] ?? "";
    const t = parseTime(tRaw);
    if (t === null) continue;
    if (t0 === null) t0 = t;
    const time = t - t0;

    let speedMs: number | null = null;
    if (colSpeed !== -1) speedMs = toNum(cells[colSpeed] ?? "");
    if (speedMs === null && colPaceGps !== -1) {
      speedMs = paceToMs(cells[colPaceGps] ?? "");
    }
    const per500s = speedMs && speedMs > 0 ? 500 / speedMs : null;

    const lat = colLat !== -1 ? toNum(cells[colLat] ?? "") : null;
    const lng = colLng !== -1 ? toNum(cells[colLng] ?? "") : null;
    if (lat !== null && lng !== null && (lat !== 0 || lng !== 0)) hasGps = true;
    // GPS-derived columns populated → GPS data is present even without lat/lng.
    if (
      hasGpsDerivedCol &&
      ((colSpeedGps !== -1 && toNum(cells[colSpeedGps] ?? "") !== null) ||
        (colDistGps !== -1 && toNum(cells[colDistGps] ?? "") !== null) ||
        (colPaceGps !== -1 && parseTime(cells[colPaceGps] ?? "") !== null))
    ) {
      hasGps = true;
    }

    const heartRate = colHr !== -1 ? toNum(cells[colHr] ?? "") : null;
    if (heartRate !== null && heartRate > 0) hasHeartRate = true;

    const power = colPower !== -1 ? toNum(cells[colPower] ?? "") : null;
    if (power !== null && power > 0) hasPower = true;

    const catchAngle = colCatch !== -1 ? toNum(cells[colCatch] ?? "") : null;
    if (catchAngle !== null) hasCatchAngle = true;

    points.push({
      time,
      spm: colSpm !== -1 ? toNum(cells[colSpm] ?? "") : null,
      speedMs,
      per500s,
      distanceM: colDist !== -1 ? toNum(cells[colDist] ?? "") : null,
      heartRate,
      catchAngle,
      driveLengthM: colDriveLen !== -1 ? toNum(cells[colDriveLen] ?? "") : null,
      power,
      driveTimeS: colDriveT !== -1 ? parseTime(cells[colDriveT] ?? "") : null,
      recoveryTimeS: colRecT !== -1 ? parseTime(cells[colRecT] ?? "") : null,
      lat,
      lng,
    });
  }

  if (points.length === 0) {
    throw new Error(
      "NK CSV had a header but no parseable data rows. Was the activity actually recorded?",
    );
  }

  // Fall back to derived totals if the metadata block didn't have them.
  if (totalElapsedS === null) {
    totalElapsedS = points[points.length - 1].time;
  }
  if (totalDistanceM === null) {
    const last = [...points].reverse().find((p) => p.distanceM !== null);
    if (last) totalDistanceM = last.distanceM;
  }
  if (totalStrokes === null) {
    // For per-stroke CSVs the row count is the stroke count.
    const spmValid = points.filter((p) => p.spm !== null && p.spm > 0);
    if (spmValid.length === points.length) totalStrokes = points.length;
  }
  if (avgSpm === null) {
    const valid = points
      .map((p) => p.spm)
      .filter((v): v is number => v !== null && v > 0);
    if (valid.length > 0) {
      avgSpm = valid.reduce((a, b) => a + b, 0) / valid.length;
    }
  }
  if (avgSplit500 === null) {
    const valid = points
      .map((p) => p.per500s)
      .filter((v): v is number => v !== null && v > 0);
    if (valid.length > 0) {
      avgSplit500 = valid.reduce((a, b) => a + b, 0) / valid.length;
    }
  }

  return {
    fileName,
    meta: {
      totalDistanceM,
      totalElapsedS,
      totalStrokes,
      avgSpm,
      avgSplit500,
      points,
      hasGps,
      hasHeartRate,
      hasPower,
      hasCatchAngle,
      source: "NK SpeedCoach",
    },
  };
}
