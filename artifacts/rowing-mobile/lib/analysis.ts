import * as XLSX from "xlsx";

// ── Types ──────────────────────────────────────────────────────────────────

export interface DataPoint {
  time: number;
  s1mag: number;
  s2mag: number;
}

export interface SessionSummary {
  duration: number;
  strokeCount: number;
  avgRate: number;
  restFraction: number;
}

export interface AnalysisResult {
  summary: SessionSummary;
  deviceLabels: [string, string];
  waveform: { t: number; v: number }[];
}

// ── Constants ──────────────────────────────────────────────────────────────

const REST_FACTOR = 0.35;
const DRILL_FACTOR = 0.55;
const SMOOTH_WIN = 25;
const MIN_STROKE_GAP_S = 0.7;

// ── Helpers ────────────────────────────────────────────────────────────────

function localAvg(arr: number[], idx: number, win: number): number {
  const half = Math.floor(win / 2);
  const start = Math.max(0, idx - half);
  const end = Math.min(arr.length - 1, idx + half);
  let sum = 0;
  for (let i = start; i <= end; i++) sum += arr[i];
  return sum / (end - start + 1);
}

function mag(x: number, y: number, z: number) {
  return Math.sqrt(x * x + y * y + z * z);
}

// ── Excel Parsing ──────────────────────────────────────────────────────────

export function parseExcelBase64(base64: string): {
  data: DataPoint[];
  deviceLabels: [string, string];
} {
  const wb = XLSX.read(base64, { type: "base64" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 }) as unknown[][];

  if (raw.length < 3) throw new Error("File appears to be empty");

  const headers = (raw[0] as unknown[]).map((h) =>
    String(h ?? "")
      .trim()
      .toLowerCase()
  );

  const timeIdx = headers.findIndex((h) => h.includes("time"));
  if (timeIdx === -1) throw new Error("No time column found");

  const deviceIdx = headers.findIndex(
    (h) => h === "device" || h.startsWith("device")
  );

  const rows = raw.slice(1) as unknown[][];

  if (deviceIdx !== -1) {
    return parseInterleaved(rows, headers, timeIdx, deviceIdx);
  }
  return parseSingleSheet(rows, headers, timeIdx);
}

function parseInterleaved(
  rows: unknown[][],
  headers: string[],
  timeIdx: number,
  deviceIdx: number
): { data: DataPoint[]; deviceLabels: [string, string] } {
  const axIdx = headers.findIndex((h) => /^ax$|accel.*x|x.*acc/i.test(h));
  const ayIdx = headers.findIndex((h) => /^ay$|accel.*y|y.*acc/i.test(h));
  const azIdx = headers.findIndex((h) => /^az$|accel.*z|z.*acc/i.test(h));
  if (axIdx === -1) throw new Error("No accelerometer columns found");

  const deviceNames = [
    ...new Set(rows.map((r) => String(r[deviceIdx] ?? "").trim())),
  ].filter(Boolean);

  const dev1Name =
    deviceNames.find((n) => /boat|stroke.?coach|speedcoach|\bNK\b/i.test(n)) ??
    deviceNames[0] ??
    "";
  const dev2Name =
    deviceNames.find((n) => /oar/i.test(n)) ??
    deviceNames[1] ??
    "";

  const dev1Rows = rows.filter(
    (r) => String(r[deviceIdx]).trim() === dev1Name
  );
  const dev2Rows = rows.filter(
    (r) => String(r[deviceIdx]).trim() === dev2Name
  );

  const dev2Map = new Map<number, unknown[]>();
  for (const r of dev2Rows) {
    const t = Number(r[timeIdx]);
    if (!isNaN(t)) dev2Map.set(t, r);
  }
  const dev2Times = [...dev2Map.keys()].sort((a, b) => a - b);

  function findDev2(t: number): unknown[] | null {
    if (!dev2Times.length) return null;
    let lo = 0, hi = dev2Times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (dev2Times[mid] < t) lo = mid + 1;
      else hi = mid;
    }
    const candidates = [dev2Times[lo - 1], dev2Times[lo]].filter(
      (v) => v !== undefined
    );
    if (!candidates.length) return null;
    const best = candidates.reduce((a, b) =>
      Math.abs(a - t) < Math.abs(b - t) ? a : b
    );
    const WINDOW = 0.5 / 86400;
    return Math.abs(best - t) < WINDOW ? (dev2Map.get(best) ?? null) : null;
  }

  const data: DataPoint[] = [];
  for (const r1 of dev1Rows) {
    const rawT = Number(r1[timeIdx]);
    if (isNaN(rawT)) continue;
    const s1x = Number(r1[axIdx]) || 0;
    const s1y = ayIdx !== -1 ? Number(r1[ayIdx]) || 0 : 0;
    const s1z = azIdx !== -1 ? Number(r1[azIdx]) || 0 : 0;
    const r2 = findDev2(rawT);
    const s2x = r2 ? Number(r2[axIdx]) || 0 : 0;
    const s2y = r2 && ayIdx !== -1 ? Number(r2[ayIdx]) || 0 : 0;
    const s2z = r2 && azIdx !== -1 ? Number(r2[azIdx]) || 0 : 0;
    data.push({ time: rawT, s1mag: mag(s1x, s1y, s1z), s2mag: mag(s2x, s2y, s2z) });
  }

  return { data, deviceLabels: [dev1Name || "Boat", dev2Name || "Oar"] };
}

function parseSingleSheet(
  rows: unknown[][],
  headers: string[],
  timeIdx: number
): { data: DataPoint[]; deviceLabels: [string, string] } {
  const s1xI = headers.findIndex((h) => /s1.*x|x1/i.test(h));
  const s1yI = headers.findIndex((h) => /s1.*y|y1/i.test(h));
  const s1zI = headers.findIndex((h) => /s1.*z|z1/i.test(h));
  const s2xI = headers.findIndex((h) => /s2.*x|x2/i.test(h));
  const s2yI = headers.findIndex((h) => /s2.*y|y2/i.test(h));
  const s2zI = headers.findIndex((h) => /s2.*z|z2/i.test(h));

  if (s1xI === -1) throw new Error("Cannot find sensor columns (s1x/s2x)");

  const data: DataPoint[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rawT = Number(row[timeIdx]);
    const s1x = Number(row[s1xI]) || 0;
    const s1y = s1yI !== -1 ? Number(row[s1yI]) || 0 : 0;
    const s1z = s1zI !== -1 ? Number(row[s1zI]) || 0 : 0;
    const s2x = s2xI !== -1 ? Number(row[s2xI]) || 0 : 0;
    const s2y = s2yI !== -1 ? Number(row[s2yI]) || 0 : 0;
    const s2z = s2zI !== -1 ? Number(row[s2zI]) || 0 : 0;
    data.push({
      time: isNaN(rawT) ? i : rawT,
      s1mag: mag(s1x, s1y, s1z),
      s2mag: mag(s2x, s2y, s2z),
    });
  }

  return { data, deviceLabels: ["Boat (s1)", "Oar (s2)"] };
}

// ── Stroke Analysis ────────────────────────────────────────────────────────

export function analyzeData(data: DataPoint[]): AnalysisResult {
  if (data.length < 10) {
    return {
      summary: { duration: 0, strokeCount: 0, avgRate: 0, restFraction: 1 },
      deviceLabels: ["Boat", "Oar"],
      waveform: [],
    };
  }

  const s1Vals = data.map((d) => d.s1mag);
  const s1Sorted = [...s1Vals].sort((a, b) => a - b);
  const sessMed = s1Sorted[Math.floor(s1Sorted.length * 0.7)];
  const restThr = sessMed * REST_FACTOR;
  const drillThr = sessMed * DRILL_FACTOR;

  const restMask = s1Vals.map((_, i) => {
    const local = localAvg(s1Vals, i, SMOOTH_WIN);
    return local < restThr ? 2 : local < drillThr ? 1 : 0;
  });

  const s1Mean = s1Vals.reduce((a, b) => a + b, 0) / s1Vals.length;
  const s1Stdev = Math.sqrt(
    s1Vals.map((v) => (v - s1Mean) ** 2).reduce((a, b) => a + b, 0) /
      s1Vals.length
  );
  const strokeThr = s1Mean + 1.2 * s1Stdev;

  const durationDays = data[data.length - 1].time - data[0].time;
  const durationSec = durationDays * 24 * 3600;
  const dt = durationSec > 0 ? durationSec / data.length : 0.1;
  const minGapSamples = Math.max(1, Math.round(MIN_STROKE_GAP_S / dt));

  let strokeCount = 0;
  let lastStroke = -minGapSamples;

  for (let i = 1; i < data.length - 1; i++) {
    if (restMask[i] === 2) continue;
    const v = s1Vals[i];
    if (
      v > strokeThr &&
      v > s1Vals[i - 1] &&
      v >= s1Vals[i + 1] &&
      i - lastStroke >= minGapSamples
    ) {
      strokeCount++;
      lastStroke = i;
    }
  }

  const restCount = restMask.filter((m) => m === 2).length;
  const restFraction = restCount / restMask.length;
  const activeTimeSec = durationSec * (1 - restFraction);
  const avgRate = activeTimeSec > 0 ? (strokeCount / activeTimeSec) * 60 : 0;

  const maxPoints = 250;
  const step = Math.max(1, Math.floor(data.length / maxPoints));
  const waveform = data
    .filter((_, i) => i % step === 0)
    .map((d) => ({
      t: (d.time - data[0].time) * 24 * 3600,
      v: d.s1mag,
    }));

  return {
    summary: {
      duration: Math.round(durationSec),
      strokeCount,
      avgRate: Math.round(avgRate * 10) / 10,
      restFraction: Math.round(restFraction * 100) / 100,
    },
    deviceLabels: ["Boat", "Oar"],
    waveform,
  };
}

// ── Format Helpers ─────────────────────────────────────────────────────────

export function formatDuration(seconds: number): string {
  if (seconds <= 0) return "0:00";
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}
