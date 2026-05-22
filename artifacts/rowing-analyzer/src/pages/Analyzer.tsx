import { useState, useMemo, useCallback } from "react";
import * as XLSX from "xlsx";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { UploadCloud, FileDown, Activity, RotateCcw, Moon, Sun } from "lucide-react";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, AreaChart, Area, Legend, ScatterChart, Scatter,
  ReferenceLine, ReferenceArea,
} from "recharts";
import { useToast } from "@/hooks/use-toast";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CSVLink } from "react-csv";
import { useTheme } from "@/components/theme-provider";

interface DataPoint {
  time: number;
  s1x: number; s1y: number; s1z: number;
  s2x: number; s2y: number; s2z: number;
  s1mag: number; s2mag: number;
}

interface Stroke {
  strokeNumber: number;
  time: number;
  duration: number;
  peakForce: number;
  symmetry: number;
}

interface RestSegment {
  start: number;
  end: number;
}

const CHART_COLORS = {
  blue: "#0079F2",
  purple: "#795EFF",
  green: "#009118",
  orange: "#FF8A00",
  red: "#A60808",
};

const MAX_CHART_POINTS = 3000;
const MIN_STROKE_GAP = 1.5; // seconds — safe for up to ~40 spm
const REST_MIN_DURATION = 5;  // seconds of low activity to classify as rest
const REST_MERGE_GAP = 8;     // seconds — merge adjacent rest windows this close together
const REST_THRESHOLD_FACTOR = 0.45; // fraction of session median below which a window is "rest"

function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function formatTime(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function downsample(arr: DataPoint[], maxPoints: number): DataPoint[] {
  if (arr.length <= maxPoints) return arr;
  const step = arr.length / maxPoints;
  const result: DataPoint[] = [];
  for (let i = 0; i < maxPoints; i++) result.push(arr[Math.round(i * step)]);
  return result;
}

function median(arr: number[]): number {
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export default function Analyzer() {
  const [isDragging, setIsDragging] = useState(false);
  const [data, setData] = useState<DataPoint[] | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const { toast } = useToast();
  const { theme, setTheme } = useTheme();

  const handleFileUpload = useCallback((e: React.ChangeEvent<HTMLInputElement> | React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);

    let file: File | null = null;
    if ("dataTransfer" in e) {
      if (e.dataTransfer.files?.length > 0) file = e.dataTransfer.files[0];
    } else if ("target" in e && e.target.files?.length > 0) {
      file = e.target.files[0];
    }
    if (!file) return;

    setFileName(file.name);

    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const bstr = evt.target?.result;
        const wb = XLSX.read(bstr, { type: "binary" });
        const wsname = wb.SheetNames[0];
        const ws = wb.Sheets[wsname];

        const raw = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 });
        if (raw.length < 2) {
          toast({ title: "Error", description: "Spreadsheet has no data rows", variant: "destructive" });
          return;
        }

        const headers = (raw[0] as string[]).map(h => String(h ?? "").trim());

        const findCol = (...patterns: RegExp[]): number => {
          for (const pat of patterns) {
            const idx = headers.findIndex(h => pat.test(h));
            if (idx !== -1) return idx;
          }
          return -1;
        };

        const timeIdx = findCol(/^(time|timestamp|t|ms|elapsed)$/i, /time/i, /^t$/i);
        const s1xIdx  = findCol(/^(s1[_\s]?x|x1|ax1|accel1[_\s]?x|sensor1[_\s]?x)$/i, /s1.*x/i, /x1/i);
        const s1yIdx  = findCol(/^(s1[_\s]?y|y1|ay1|accel1[_\s]?y|sensor1[_\s]?y)$/i, /s1.*y/i, /y1/i);
        const s1zIdx  = findCol(/^(s1[_\s]?z|z1|az1|accel1[_\s]?z|sensor1[_\s]?z)$/i, /s1.*z/i, /z1/i);
        const s2xIdx  = findCol(/^(s2[_\s]?x|x2|ax2|accel2[_\s]?x|sensor2[_\s]?x)$/i, /s2.*x/i, /x2/i);
        const s2yIdx  = findCol(/^(s2[_\s]?y|y2|ay2|accel2[_\s]?y|sensor2[_\s]?y)$/i, /s2.*y/i, /y2/i);
        const s2zIdx  = findCol(/^(s2[_\s]?z|z2|az2|accel2[_\s]?z|sensor2[_\s]?z)$/i, /s2.*z/i, /z2/i);

        const tI   = timeIdx !== -1 ? timeIdx : 0;
        const s1xI = s1xIdx  !== -1 ? s1xIdx  : 1;
        const s1yI = s1yIdx  !== -1 ? s1yIdx  : 2;
        const s1zI = s1zIdx  !== -1 ? s1zIdx  : 3;
        const s2xI = s2xIdx  !== -1 ? s2xIdx  : 4;
        const s2yI = s2yIdx  !== -1 ? s2yIdx  : 5;
        const s2zI = s2zIdx  !== -1 ? s2zIdx  : 6;

        const rows = raw.slice(1) as unknown[][];
        const parsedData: DataPoint[] = rows
          .map((row, idx) => {
            const s1x = Number(row[s1xI]) || 0;
            const s1y = Number(row[s1yI]) || 0;
            const s1z = Number(row[s1zI]) || 0;
            const s2x = Number(row[s2xI]) || 0;
            const s2y = Number(row[s2yI]) || 0;
            const s2z = Number(row[s2zI]) || 0;
            const rawTime = Number(row[tI]);
            return {
              time: isNaN(rawTime) ? idx : rawTime,
              s1x, s1y, s1z, s2x, s2y, s2z,
              s1mag: Math.sqrt(s1x*s1x + s1y*s1y + s1z*s1z),
              s2mag: Math.sqrt(s2x*s2x + s2y*s2y + s2z*s2z),
            };
          })
          .filter(d => !isNaN(d.time));

        if (parsedData.length === 0) {
          toast({ title: "Error", description: "No valid data rows found", variant: "destructive" });
          return;
        }

        // Normalize time: offset to start at 0, convert ms→s if needed
        const maxRawSpan = parsedData[parsedData.length - 1].time - parsedData[0].time;
        const timeScale = maxRawSpan > 7200 ? 0.001 : 1;
        const t0 = parsedData[0].time;
        for (const d of parsedData) d.time = (d.time - t0) * timeScale;

        setData(parsedData);
      } catch (err) {
        console.error(err);
        toast({ title: "Error", description: "Failed to parse file. Check the format.", variant: "destructive" });
      }
    };
    reader.readAsBinaryString(file);
  }, [toast]);

  const stats = useMemo(() => {
    if (!data || data.length < 2) return null;

    const totalDuration = data[data.length - 1].time;
    const sampleRate = data.length / totalDuration;

    // ---- Smooth signal (0.3 s window) ----
    const windowSize = Math.max(3, Math.round(sampleRate * 0.3));
    const smoothed = data.map((d, i, arr) => {
      const start = Math.max(0, i - Math.floor(windowSize / 2));
      const end   = Math.min(arr.length, i + Math.floor(windowSize / 2) + 1);
      const slice = arr.slice(start, end);
      const s1magAvg = slice.reduce((s, v) => s + v.s1mag, 0) / slice.length;
      const s2magAvg = slice.reduce((s, v) => s + v.s2mag, 0) / slice.length;
      const combinedAvg = (s1magAvg + s2magAvg) / 2;
      return { ...d, s1magAvg, s2magAvg, combinedAvg };
    });

    // ---- Rest detection ----
    // Use a longer rolling window (~3 s) to get local activity level
    const activityWindowSize = Math.max(5, Math.round(sampleRate * 3));
    const sessionMedian = median(smoothed.map(d => d.combinedAvg));
    const restThreshold = sessionMedian * REST_THRESHOLD_FACTOR;

    // Mark each sample as "rest" if its local average is below threshold
    const isRest = smoothed.map((_, i, arr) => {
      const start = Math.max(0, i - Math.floor(activityWindowSize / 2));
      const end   = Math.min(arr.length, i + Math.floor(activityWindowSize / 2) + 1);
      const localMag = arr.slice(start, end).reduce((s, v) => s + v.combinedAvg, 0) / (end - start);
      return localMag < restThreshold;
    });

    // Convert per-sample rest flags into contiguous segments, then filter by min duration
    const rawRestSegments: RestSegment[] = [];
    let segStart: number | null = null;
    for (let i = 0; i < smoothed.length; i++) {
      if (isRest[i] && segStart === null) segStart = smoothed[i].time;
      if (!isRest[i] && segStart !== null) {
        const dur = smoothed[i].time - segStart;
        if (dur >= REST_MIN_DURATION) rawRestSegments.push({ start: segStart, end: smoothed[i].time });
        segStart = null;
      }
    }
    if (segStart !== null) {
      const dur = smoothed[smoothed.length - 1].time - segStart;
      if (dur >= REST_MIN_DURATION) rawRestSegments.push({ start: segStart, end: smoothed[smoothed.length - 1].time });
    }

    // Merge segments that are close together
    const restSegments: RestSegment[] = [];
    for (const seg of rawRestSegments) {
      if (restSegments.length > 0 && seg.start - restSegments[restSegments.length - 1].end < REST_MERGE_GAP) {
        restSegments[restSegments.length - 1].end = seg.end;
      } else {
        restSegments.push({ ...seg });
      }
    }

    const isInRest = (t: number) => restSegments.some(s => t >= s.start && t <= s.end);

    const totalRestTime = restSegments.reduce((sum, s) => sum + (s.end - s.start), 0);
    const totalActiveTime = totalDuration - totalRestTime;

    // ---- Stroke detection (active periods only) ----
    const mean = smoothed.reduce((s, d) => s + d.s1magAvg, 0) / smoothed.length;
    const stdev = Math.sqrt(smoothed.reduce((s, d) => s + Math.pow(d.s1magAvg - mean, 2), 0) / smoothed.length);
    const strokeThreshold = mean + 1.2 * stdev;

    const strokes: Stroke[] = [];
    let lastStrokeTime = -999;
    let strokeCount = 0;

    for (let i = 1; i < smoothed.length - 1; i++) {
      const d = smoothed[i];
      if (
        d.s1magAvg > strokeThreshold &&
        d.s1magAvg > smoothed[i - 1].s1magAvg &&
        d.s1magAvg > smoothed[i + 1].s1magAvg &&
        d.time - lastStrokeTime > MIN_STROKE_GAP &&
        !isInRest(d.time)
      ) {
        strokeCount++;
        const dur = lastStrokeTime < 0 ? 0 : d.time - lastStrokeTime;
        const s1p = data[i].s1mag, s2p = data[i].s2mag;
        const sym = Math.max(s1p, s2p) === 0 ? 1 : Math.min(s1p, s2p) / Math.max(s1p, s2p);
        strokes.push({
          strokeNumber: strokeCount,
          time: d.time,
          duration: dur,
          peakForce: d.s1magAvg,
          symmetry: sym,
        });
        lastStrokeTime = d.time;
      }
    }

    const avgStrokeRate = totalActiveTime > 0 ? (strokeCount / (totalActiveTime / 60)) : 0;

    // ---- Rolling stroke rate (60 s buckets) ----
    const bucketSize = 60;
    const numBuckets = Math.ceil(totalDuration / bucketSize);
    const strokeRateOverTime: { time: number; spm: number; active: number }[] = [];
    for (let b = 0; b < numBuckets; b++) {
      const bs = b * bucketSize;
      const be = bs + bucketSize;
      // How many seconds of this bucket were active (not rest)?
      let activeSecs = bucketSize;
      for (const rs of restSegments) {
        const overlapStart = Math.max(bs, rs.start);
        const overlapEnd   = Math.min(be, rs.end);
        if (overlapEnd > overlapStart) activeSecs -= (overlapEnd - overlapStart);
      }
      const inBucket = strokes.filter(s => s.time >= bs && s.time < be).length;
      strokeRateOverTime.push({
        time: bs + bucketSize / 2,
        spm: activeSecs > 5 ? Math.round(inBucket / (activeSecs / 60)) : 0,
        active: activeSecs > 5 ? 1 : 0,
      });
    }

    // ---- Sensor correlation ----
    const n = data.length;
    let sum1 = 0, sum2 = 0, sum1Sq = 0, sum2Sq = 0, pSum = 0;
    for (let i = 0; i < n; i++) {
      const s1 = data[i].s1mag, s2 = data[i].s2mag;
      sum1 += s1; sum2 += s2; sum1Sq += s1*s1; sum2Sq += s2*s2; pSum += s1*s2;
    }
    const num = pSum - (sum1 * sum2 / n);
    const den = Math.sqrt((sum1Sq - sum1*sum1/n) * (sum2Sq - sum2*sum2/n));
    const correlation = den === 0 ? 0 : Math.max(0, Math.min(1, num / den));
    const maxAcc = Math.max(...data.map(d => Math.max(d.s1mag, d.s2mag)));

    return {
      duration: totalDuration,
      points: data.length,
      sampleRate,
      strokeCount,
      avgStrokeRate,
      symmetryScore: correlation * 100,
      peakAcceleration: maxAcc,
      strokes,
      strokeRateOverTime,
      restSegments,
      totalRestTime,
      totalActiveTime,
    };
  }, [data]);

  const chartData   = useMemo(() => data ? downsample(data, MAX_CHART_POINTS) : [], [data]);
  const scatterData = useMemo(() => {
    if (!data) return [];
    const step = Math.max(1, Math.floor(data.length / 1000));
    return data.filter((_, i) => i % step === 0);
  }, [data]);

  const reset = () => { setData(null); setFileName(null); };

  if (!data || !stats) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center p-4">
        <div className="max-w-md w-full">
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold tracking-tight mb-2 text-primary">Rowing Analyzer</h1>
            <p className="text-muted-foreground">Upload accelerometer data to extract performance insights.</p>
          </div>

          <div
            data-testid="upload-dropzone"
            className={`border-2 border-dashed rounded-xl p-12 flex flex-col items-center justify-center text-center transition-colors
              ${isDragging ? "border-primary bg-primary/5" : "border-border bg-card"}`}
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleFileUpload}
          >
            <div className="h-16 w-16 bg-primary/10 text-primary rounded-full flex items-center justify-center mb-4">
              <UploadCloud className="h-8 w-8" />
            </div>
            <h3 className="text-lg font-semibold mb-1">Drag and drop file</h3>
            <p className="text-sm text-muted-foreground mb-2">Supports .xlsx and .xls formats</p>
            <p className="text-xs text-muted-foreground mb-6">
              Expected columns: time, s1_x/y/z, s2_x/y/z (or similar naming)
            </p>
            <div className="relative">
              <input
                data-testid="input-file"
                type="file"
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                accept=".xlsx,.xls"
                onChange={handleFileUpload}
              />
              <Button data-testid="button-select-file">Select File</Button>
            </div>
          </div>

          <p className="text-xs text-muted-foreground text-center mt-4">
            All processing happens in your browser. No data is uploaded to any server.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background pb-12">
      <header className="border-b bg-card">
        <div className="container mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="text-primary h-5 w-5" />
            <h1 className="font-semibold text-lg">Rowing Analyzer</h1>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted-foreground hidden sm:block mr-2 truncate max-w-[200px]">{fileName}</span>
            <CSVLink
              data={stats.strokes}
              filename={`${fileName?.replace(/\.[^/.]+$/, "") ?? "session"}-strokes.csv`}
              data-testid="button-export-csv"
            >
              <Button variant="outline" size="sm" className="hidden sm:flex">
                <FileDown className="h-4 w-4 mr-2" /> Export CSV
              </Button>
            </CSVLink>
            <Button variant="ghost" size="sm" onClick={reset} data-testid="button-reset">
              <RotateCcw className="h-4 w-4 mr-2" /> Reset
            </Button>
            <div className="w-px h-6 bg-border mx-1" />
            <Button
              data-testid="button-theme-toggle"
              variant="ghost"
              size="icon"
              onClick={() => setTheme(theme === "light" ? "dark" : "light")}
            >
              <Sun className="h-[1.2rem] w-[1.2rem] rotate-0 scale-100 transition-all dark:-rotate-90 dark:scale-0" />
              <Moon className="absolute h-[1.2rem] w-[1.2rem] rotate-90 scale-0 transition-all dark:rotate-0 dark:scale-100" />
              <span className="sr-only">Toggle theme</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="container mx-auto px-4 pt-8 space-y-6">
        {/* KPIs */}
        <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-8 gap-3">
          <Card className="col-span-1">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Total</p>
              <p className="text-xl font-bold mt-1 text-primary" data-testid="kpi-duration">
                {formatDuration(stats.duration)}
              </p>
            </CardContent>
          </Card>
          <Card className="col-span-1">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Active</p>
              <p className="text-xl font-bold mt-1 text-[hsl(var(--chart-3))]" data-testid="kpi-active-time">
                {formatDuration(stats.totalActiveTime)}
              </p>
            </CardContent>
          </Card>
          <Card className="col-span-1">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Rest</p>
              <p className="text-xl font-bold mt-1 text-muted-foreground" data-testid="kpi-rest-time">
                {formatDuration(stats.totalRestTime)}
              </p>
              <p className="text-xs text-muted-foreground">{stats.restSegments.length} segments</p>
            </CardContent>
          </Card>
          <Card className="col-span-1">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Strokes</p>
              <p className="text-xl font-bold mt-1 text-primary" data-testid="kpi-strokes">
                {stats.strokeCount.toLocaleString()}
              </p>
            </CardContent>
          </Card>
          <Card className="col-span-1">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Avg Rate</p>
              <p className="text-xl font-bold mt-1 text-primary" data-testid="kpi-stroke-rate">
                {stats.avgStrokeRate.toFixed(1)}<span className="text-sm font-medium"> spm</span>
              </p>
            </CardContent>
          </Card>
          <Card className="col-span-1">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Symmetry</p>
              <p className="text-xl font-bold mt-1 text-primary" data-testid="kpi-symmetry">
                {stats.symmetryScore.toFixed(1)}%
              </p>
            </CardContent>
          </Card>
          <Card className="col-span-1">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Peak</p>
              <p className="text-xl font-bold mt-1 text-primary" data-testid="kpi-peak-accel">
                {stats.peakAcceleration.toFixed(2)}
              </p>
            </CardContent>
          </Card>
          <Card className="col-span-1">
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase tracking-wide">Points</p>
              <p className="text-xl font-bold mt-1 text-primary" data-testid="kpi-points">
                {(stats.points / 1000).toFixed(0)}k
              </p>
            </CardContent>
          </Card>
        </div>

        {/* Rest segments info */}
        {stats.restSegments.length > 0 && (
          <div className="flex items-center gap-2 text-xs text-muted-foreground bg-card border rounded-lg px-4 py-2.5">
            <span className="inline-block w-3 h-3 rounded-sm bg-gray-300 dark:bg-gray-600 mr-1 shrink-0" />
            <span>
              <strong>{stats.restSegments.length} rest / drill segment{stats.restSegments.length !== 1 ? "s" : ""}</strong> detected
              ({formatDuration(stats.totalRestTime)} total) — shaded gray on charts. Strokes inside rest periods are excluded from the count and rate.
            </span>
          </div>
        )}

        {/* Stroke Rate Over Time */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Stroke Rate Over Time</CardTitle>
            <CardDescription>
              Active-time strokes per minute in 60-second windows &mdash; rest periods shaded
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={stats.strokeRateOverTime}>
                  <defs>
                    <linearGradient id="colorSpm" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor={CHART_COLORS.blue} stopOpacity={0.25} />
                      <stop offset="95%" stopColor={CHART_COLORS.blue} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="time"
                    tickFormatter={formatTime}
                    tick={{ fontSize: 12 }}
                    stroke="hsl(var(--muted-foreground))"
                    label={{ value: "Session time", position: "insideBottomRight", offset: -10, fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                  />
                  <YAxis
                    tick={{ fontSize: 12 }}
                    stroke="hsl(var(--muted-foreground))"
                    domain={[0, "auto"]}
                    label={{ value: "spm", angle: -90, position: "insideLeft", offset: 10, fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                  />
                  <Tooltip
                    contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 12 }}
                    labelFormatter={(v) => `Time: ${formatTime(Number(v))}`}
                    formatter={(v, name) => name === "spm" ? [`${v} spm`, "Stroke rate"] : [v, name]}
                  />
                  {stats.restSegments.map((seg, i) => (
                    <ReferenceArea
                      key={i}
                      x1={seg.start} x2={seg.end}
                      fill="hsl(var(--muted))"
                      fillOpacity={0.5}
                      strokeOpacity={0}
                    />
                  ))}
                  <ReferenceLine y={18} stroke={CHART_COLORS.green} strokeDasharray="4 4" strokeOpacity={0.6} />
                  <ReferenceLine y={22} stroke={CHART_COLORS.orange} strokeDasharray="4 4" strokeOpacity={0.6} />
                  <Area
                    type="monotone"
                    dataKey="spm"
                    name="spm"
                    stroke={CHART_COLORS.blue}
                    strokeWidth={2}
                    fillOpacity={1}
                    fill="url(#colorSpm)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <p className="text-xs text-muted-foreground mt-2">
              Dashed lines mark the 18–22 spm target band.
              {stats.points > MAX_CHART_POINTS && ` Charts downsampled to ${MAX_CHART_POINTS.toLocaleString()} of ${stats.points.toLocaleString()} points.`}
            </p>
          </CardContent>
        </Card>

        {/* Magnitude Chart */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Force Magnitude Over Time</CardTitle>
            <CardDescription>
              Combined magnitude (&radic;(x&sup2;+y&sup2;+z&sup2;)) — rest periods shaded, stroke peaks as vertical lines
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={chartData}>
                  <defs>
                    <linearGradient id="colorS1" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor={CHART_COLORS.blue}   stopOpacity={0.3} />
                      <stop offset="95%" stopColor={CHART_COLORS.blue}   stopOpacity={0} />
                    </linearGradient>
                    <linearGradient id="colorS2" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%"  stopColor={CHART_COLORS.orange} stopOpacity={0.3} />
                      <stop offset="95%" stopColor={CHART_COLORS.orange} stopOpacity={0} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis
                    dataKey="time" type="number" domain={["dataMin", "dataMax"]}
                    tickFormatter={formatTime} tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))"
                  />
                  <YAxis tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                  <Tooltip
                    contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 12 }}
                    labelFormatter={(v) => `Time: ${formatTime(Number(v))}`}
                  />
                  <Legend />
                  {stats.restSegments.map((seg, i) => (
                    <ReferenceArea
                      key={i}
                      x1={seg.start} x2={seg.end}
                      fill="hsl(var(--muted))"
                      fillOpacity={0.45}
                      strokeOpacity={0}
                      label={i === 0 ? { value: "rest", position: "insideTop", fontSize: 10, fill: "hsl(var(--muted-foreground))" } : undefined}
                    />
                  ))}
                  {stats.strokes.map(s => (
                    <ReferenceLine
                      key={s.strokeNumber}
                      x={s.time}
                      stroke={CHART_COLORS.blue}
                      strokeOpacity={0.2}
                      strokeWidth={1}
                    />
                  ))}
                  <Area type="monotone" dataKey="s1mag" name="Sensor 1" stroke={CHART_COLORS.blue}   fillOpacity={1} fill="url(#colorS1)" isAnimationActive={false} strokeWidth={1.5} />
                  <Area type="monotone" dataKey="s2mag" name="Sensor 2" stroke={CHART_COLORS.orange} fillOpacity={1} fill="url(#colorS2)" isAnimationActive={false} strokeWidth={1.5} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        {/* Raw axes */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {[
            { label: "Sensor 1", keys: { x: "s1x", y: "s1y", z: "s1z" } },
            { label: "Sensor 2", keys: { x: "s2x", y: "s2y", z: "s2z" } },
          ].map(({ label, keys }) => (
            <Card key={label}>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">{label} — Raw Axes</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="h-[250px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                      <XAxis dataKey="time" type="number" domain={["dataMin", "dataMax"]} tickFormatter={formatTime} tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                      <YAxis tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                      <Tooltip contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 12 }} labelFormatter={(v) => `Time: ${formatTime(Number(v))}`} />
                      <Legend />
                      {stats.restSegments.map((seg, i) => (
                        <ReferenceArea key={i} x1={seg.start} x2={seg.end} fill="hsl(var(--muted))" fillOpacity={0.4} strokeOpacity={0} />
                      ))}
                      <Line type="monotone" dataKey={keys.x} name="X" stroke={CHART_COLORS.blue}   dot={false} isAnimationActive={false} strokeWidth={1.5} />
                      <Line type="monotone" dataKey={keys.y} name="Y" stroke={CHART_COLORS.purple} dot={false} isAnimationActive={false} strokeWidth={1.5} />
                      <Line type="monotone" dataKey={keys.z} name="Z" stroke={CHART_COLORS.green}  dot={false} isAnimationActive={false} strokeWidth={1.5} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>

        {/* Strokes table + correlation */}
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
                    <Button variant="outline" size="sm">
                      <FileDown className="h-3.5 w-3.5 mr-1.5" /> CSV
                    </Button>
                  </CSVLink>
                </div>
              </CardHeader>
              <CardContent>
                <div className="rounded-md border h-[350px] overflow-auto">
                  <Table>
                    <TableHeader className="sticky top-0 bg-card z-10">
                      <TableRow>
                        <TableHead className="w-[60px]">#</TableHead>
                        <TableHead>Time</TableHead>
                        <TableHead>Duration</TableHead>
                        <TableHead>Peak Force</TableHead>
                        <TableHead className="text-right">Symmetry</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {stats.strokes.map((stroke) => (
                        <TableRow key={stroke.strokeNumber} data-testid={`row-stroke-${stroke.strokeNumber}`}>
                          <TableCell className="font-medium text-muted-foreground">{stroke.strokeNumber}</TableCell>
                          <TableCell>{formatTime(stroke.time)}</TableCell>
                          <TableCell>{stroke.duration > 0 ? `${stroke.duration.toFixed(2)}s` : "—"}</TableCell>
                          <TableCell>{stroke.peakForce.toFixed(3)}</TableCell>
                          <TableCell className="text-right">
                            <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                              stroke.symmetry >= 0.9
                                ? "bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-400"
                                : stroke.symmetry >= 0.7
                                  ? "bg-orange-100 text-orange-800 dark:bg-orange-900/30 dark:text-orange-400"
                                  : "bg-red-100 text-red-800 dark:bg-red-900/30 dark:text-red-400"
                            }`}>
                              {(stroke.symmetry * 100).toFixed(1)}%
                            </span>
                          </TableCell>
                        </TableRow>
                      ))}
                      {stats.strokes.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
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
                <CardDescription>S1 vs S2 magnitude &mdash; {stats.symmetryScore.toFixed(1)}% correlated</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="h-[300px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ScatterChart margin={{ top: 10, right: 10, bottom: 20, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis
                        type="number" dataKey="s1mag" name="Sensor 1"
                        tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                        label={{ value: "S1", position: "insideBottomRight", offset: -5, fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                      />
                      <YAxis
                        type="number" dataKey="s2mag" name="Sensor 2"
                        tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))"
                        label={{ value: "S2", angle: -90, position: "insideLeft", offset: 10, fontSize: 11, fill: "hsl(var(--muted-foreground))" }}
                      />
                      <Tooltip
                        cursor={{ strokeDasharray: "3 3" }}
                        contentStyle={{ borderRadius: "8px", border: "1px solid hsl(var(--border))", fontSize: 11 }}
                      />
                      <Scatter name="Readings" data={scatterData} fill={CHART_COLORS.blue} fillOpacity={0.35} isAnimationActive={false} />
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
