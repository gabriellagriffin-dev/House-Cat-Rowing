import { useState, useMemo, useCallback } from "react";
import * as XLSX from "xlsx";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { UploadCloud, FileDown, Activity, RotateCcw, Moon, Sun } from "lucide-react";
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, AreaChart, Area, Legend, ScatterChart, Scatter } from "recharts";
import { useToast } from "@/hooks/use-toast";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CSVLink } from "react-csv";
import { useTheme } from "@/components/theme-provider";

// Types
interface DataPoint {
  time: number;
  s1x: number;
  s1y: number;
  s1z: number;
  s2x: number;
  s2y: number;
  s2z: number;
  s1mag: number;
  s2mag: number;
}

interface Stroke {
  strokeNumber: number;
  time: number;
  duration: number;
  peakForce: number;
  symmetry: number;
}

const CHART_COLORS = {
  blue: "#0079F2",
  purple: "#795EFF",
  green: "#009118",
  orange: "#FF8A00",
  red: "#A60808",
};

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
    if ('dataTransfer' in e) {
      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        file = e.dataTransfer.files[0];
      }
    } else if ('target' in e && e.target.files && e.target.files.length > 0) {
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
        const rawData = XLSX.utils.sheet_to_json(ws, { header: 1 });
        
        if (rawData.length === 0) {
          toast({ title: "Error", description: "Empty spreadsheet", variant: "destructive" });
          return;
        }

        // Basic heuristic detection for columns
        const headers = Object.keys(rawData[0] as any);
        const timeCol = headers.find(h => /time|t|ms/i.test(h)) || headers[0];
        const s1xCol = headers.find(h => /s1.*x|x1|ax1/i.test(h)) || headers[1];
        const s1yCol = headers.find(h => /s1.*y|y1|ay1/i.test(h)) || headers[2];
        const s1zCol = headers.find(h => /s1.*z|z1|az1/i.test(h)) || headers[3];
        const s2xCol = headers.find(h => /s2.*x|x2|ax2/i.test(h)) || headers[4];
        const s2yCol = headers.find(h => /s2.*y|y2|ay2/i.test(h)) || headers[5];
        const s2zCol = headers.find(h => /s2.*z|z2|az2/i.test(h)) || headers[6];

        const parsedData: DataPoint[] = (rawData as any[]).map((row, idx) => {
          const s1x = Number(row[s1xCol]) || 0;
          const s1y = Number(row[s1yCol]) || 0;
          const s1z = Number(row[s1zCol]) || 0;
          const s2x = Number(row[s2xCol]) || 0;
          const s2y = Number(row[s2yCol]) || 0;
          const s2z = Number(row[s2zCol]) || 0;
          
          return {
            time: Number(row[timeCol]) || idx,
            s1x, s1y, s1z,
            s2x, s2y, s2z,
            s1mag: Math.sqrt(s1x*s1x + s1y*s1y + s1z*s1z),
            s2mag: Math.sqrt(s2x*s2x + s2y*s2y + s2z*s2z)
          };
        }).filter(d => !isNaN(d.time));

        setData(parsedData);
      } catch (err) {
        console.error(err);
        toast({ title: "Error", description: "Failed to parse file", variant: "destructive" });
      }
    };
    reader.readAsBinaryString(file);
  }, [toast]);

  const stats = useMemo(() => {
    if (!data || data.length === 0) return null;
    
    // Smooth data (simple moving average for stroke detection)
    const windowSize = 5;
    const smoothed = data.map((d, i, arr) => {
      const start = Math.max(0, i - Math.floor(windowSize/2));
      const end = Math.min(arr.length, i + Math.floor(windowSize/2) + 1);
      const slice = arr.slice(start, end);
      const s1magAvg = slice.reduce((sum, val) => sum + val.s1mag, 0) / slice.length;
      return { ...d, s1magAvg };
    });

    // Stroke detection
    const mean = smoothed.reduce((sum, d) => sum + d.s1magAvg, 0) / smoothed.length;
    const stdev = Math.sqrt(smoothed.reduce((sum, d) => sum + Math.pow(d.s1magAvg - mean, 2), 0) / smoothed.length);
    const threshold = mean + 1.5 * stdev;
    
    const strokes: Stroke[] = [];
    let lastStrokeTime = -1;
    let strokeCount = 0;

    for (let i = 1; i < smoothed.length - 1; i++) {
      const d = smoothed[i];
      if (d.s1magAvg > threshold && d.s1magAvg > smoothed[i-1].s1magAvg && d.s1magAvg > smoothed[i+1].s1magAvg) {
        // Local max
        if (lastStrokeTime === -1 || (d.time - lastStrokeTime > 0.5)) {
          strokeCount++;
          strokes.push({
            strokeNumber: strokeCount,
            time: d.time,
            duration: lastStrokeTime === -1 ? 0 : d.time - lastStrokeTime,
            peakForce: d.s1magAvg,
            symmetry: Math.min(d.s1mag, d.s2mag) / Math.max(d.s1mag, d.s2mag)
          });
          lastStrokeTime = d.time;
        }
      }
    }

    const totalDuration = data[data.length - 1].time - data[0].time;
    const avgStrokeRate = totalDuration > 0 ? (strokeCount / (totalDuration / 60)) : 0;
    
    // Correlation
    const n = data.length;
    let sum1 = 0, sum2 = 0, sum1Sq = 0, sum2Sq = 0, pSum = 0;
    for (let i = 0; i < n; i++) {
      const s1 = data[i].s1mag;
      const s2 = data[i].s2mag;
      sum1 += s1;
      sum2 += s2;
      sum1Sq += s1 * s1;
      sum2Sq += s2 * s2;
      pSum += s1 * s2;
    }
    const num = pSum - (sum1 * sum2 / n);
    const den = Math.sqrt((sum1Sq - Math.pow(sum1, 2) / n) * (sum2Sq - Math.pow(sum2, 2) / n));
    const correlation = den === 0 ? 0 : num / den;

    const maxAcc = Math.max(...data.map(d => Math.max(d.s1mag, d.s2mag)));

    return {
      duration: totalDuration,
      points: data.length,
      strokeCount,
      avgStrokeRate,
      symmetryScore: Math.max(0, correlation) * 100,
      peakAcceleration: maxAcc,
      strokes,
    };
  }, [data]);

  const reset = () => {
    setData(null);
    setFileName(null);
  };

  if (!data || !stats) {
    return (
      <div className="min-h-screen bg-background flex flex-col items-center justify-center p-4">
        <div className="max-w-md w-full">
          <div className="text-center mb-8">
            <h1 className="text-3xl font-bold tracking-tight mb-2 text-primary">Rowing Analyzer</h1>
            <p className="text-muted-foreground">Upload accelerometer data to extract performance insights.</p>
          </div>
          
          <div 
            className={`border-2 border-dashed rounded-xl p-12 flex flex-col items-center justify-center text-center transition-colors
              ${isDragging ? 'border-primary bg-primary/5' : 'border-border bg-card'}`}
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleFileUpload}
          >
            <div className="h-16 w-16 bg-primary/10 text-primary rounded-full flex items-center justify-center mb-4">
              <UploadCloud className="h-8 w-8" />
            </div>
            <h3 className="text-lg font-semibold mb-1">Drag and drop file</h3>
            <p className="text-sm text-muted-foreground mb-6">Supports .xlsx and .xls formats</p>
            
            <div className="relative">
              <input 
                type="file" 
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer" 
                accept=".xlsx, .xls, .csv"
                onChange={handleFileUpload}
              />
              <Button>Select File</Button>
            </div>
          </div>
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
            <span className="text-sm text-muted-foreground mr-4">File: {fileName}</span>
            <CSVLink data={stats.strokes} filename="strokes.csv">
              <Button variant="outline" size="sm" className="hidden sm:flex">
                <FileDown className="h-4 w-4 mr-2" /> Export
              </Button>
            </CSVLink>
            <Button variant="ghost" size="sm" onClick={reset}>
              <RotateCcw className="h-4 w-4 mr-2" /> Reset
            </Button>
            <div className="w-px h-6 bg-border mx-2" />
            <Button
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
        <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase">Duration</p>
              <p className="text-2xl font-bold mt-1 text-primary">{stats.duration.toFixed(1)}s</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase">Data Points</p>
              <p className="text-2xl font-bold mt-1 text-primary">{stats.points.toLocaleString()}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase">Strokes</p>
              <p className="text-2xl font-bold mt-1 text-primary">{stats.strokeCount}</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase">Stroke Rate</p>
              <p className="text-2xl font-bold mt-1 text-primary">{stats.avgStrokeRate.toFixed(1)} SPM</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase">Symmetry</p>
              <p className="text-2xl font-bold mt-1 text-primary">{stats.symmetryScore.toFixed(1)}%</p>
            </CardContent>
          </Card>
          <Card>
            <CardContent className="p-4">
              <p className="text-xs text-muted-foreground font-medium uppercase">Peak Accel</p>
              <p className="text-2xl font-bold mt-1 text-primary">{stats.peakAcceleration.toFixed(2)}g</p>
            </CardContent>
          </Card>
        </div>

        {/* Magnitude Chart */}
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-base">Force Magnitude Over Time</CardTitle>
            <CardDescription>Combined magnitude (√(x²+y²+z²)) for both sensors. Used for stroke detection.</CardDescription>
          </CardHeader>
          <CardContent>
            <div className="h-[300px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data}>
                  <defs>
                    <linearGradient id="colorS1" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={CHART_COLORS.blue} stopOpacity={0.3}/>
                      <stop offset="95%" stopColor={CHART_COLORS.blue} stopOpacity={0}/>
                    </linearGradient>
                    <linearGradient id="colorS2" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={CHART_COLORS.orange} stopOpacity={0.3}/>
                      <stop offset="95%" stopColor={CHART_COLORS.orange} stopOpacity={0}/>
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                  <XAxis dataKey="time" type="number" domain={['dataMin', 'dataMax']} tickFormatter={(v) => v.toFixed(1)} tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                  <YAxis tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                  <Tooltip 
                    contentStyle={{ borderRadius: '8px', border: '1px solid hsl(var(--border))' }}
                    labelFormatter={(label) => `Time: ${Number(label).toFixed(2)}s`}
                  />
                  <Legend />
                  <Area type="monotone" dataKey="s1mag" name="Sensor 1 Magnitude" stroke={CHART_COLORS.blue} fillOpacity={1} fill="url(#colorS1)" isAnimationActive={false} />
                  <Area type="monotone" dataKey="s2mag" name="Sensor 2 Magnitude" stroke={CHART_COLORS.orange} fillOpacity={1} fill="url(#colorS2)" isAnimationActive={false} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </CardContent>
        </Card>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Sensor 1 Raw */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Sensor 1 Raw Axes</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-[250px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis dataKey="time" type="number" domain={['dataMin', 'dataMax']} tickFormatter={(v) => v.toFixed(1)} tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                    <YAxis tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                    <Tooltip contentStyle={{ borderRadius: '8px', border: '1px solid hsl(var(--border))' }} />
                    <Legend />
                    <Line type="monotone" dataKey="s1x" name="X-Axis" stroke={CHART_COLORS.blue} dot={false} isAnimationActive={false} strokeWidth={2} />
                    <Line type="monotone" dataKey="s1y" name="Y-Axis" stroke={CHART_COLORS.purple} dot={false} isAnimationActive={false} strokeWidth={2} />
                    <Line type="monotone" dataKey="s1z" name="Z-Axis" stroke={CHART_COLORS.green} dot={false} isAnimationActive={false} strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>

          {/* Sensor 2 Raw */}
          <Card>
            <CardHeader className="pb-2">
              <CardTitle className="text-base">Sensor 2 Raw Axes</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="h-[250px] w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={data}>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                    <XAxis dataKey="time" type="number" domain={['dataMin', 'dataMax']} tickFormatter={(v) => v.toFixed(1)} tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                    <YAxis tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                    <Tooltip contentStyle={{ borderRadius: '8px', border: '1px solid hsl(var(--border))' }} />
                    <Legend />
                    <Line type="monotone" dataKey="s2x" name="X-Axis" stroke={CHART_COLORS.blue} dot={false} isAnimationActive={false} strokeWidth={2} />
                    <Line type="monotone" dataKey="s2y" name="Y-Axis" stroke={CHART_COLORS.purple} dot={false} isAnimationActive={false} strokeWidth={2} />
                    <Line type="monotone" dataKey="s2z" name="Z-Axis" stroke={CHART_COLORS.green} dot={false} isAnimationActive={false} strokeWidth={2} />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </CardContent>
          </Card>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2">
            <Card className="h-full">
              <CardHeader>
                <CardTitle className="text-base">Detected Strokes</CardTitle>
              </CardHeader>
              <CardContent>
                <div className="rounded-md border h-[350px] overflow-auto">
                  <Table>
                    <TableHeader className="sticky top-0 bg-card z-10 shadow-sm">
                      <TableRow>
                        <TableHead className="w-[100px]">Stroke #</TableHead>
                        <TableHead>Time</TableHead>
                        <TableHead>Duration</TableHead>
                        <TableHead>Peak Force</TableHead>
                        <TableHead className="text-right">Symmetry</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {stats.strokes.map((stroke) => (
                        <TableRow key={stroke.strokeNumber}>
                          <TableCell className="font-medium">{stroke.strokeNumber}</TableCell>
                          <TableCell>{stroke.time.toFixed(2)}s</TableCell>
                          <TableCell>{stroke.duration.toFixed(2)}s</TableCell>
                          <TableCell>{stroke.peakForce.toFixed(2)}</TableCell>
                          <TableCell className="text-right">
                            <span className={`px-2 py-1 rounded text-xs font-medium ${
                              stroke.symmetry >= 0.9 ? 'bg-green-100 text-green-800' :
                              stroke.symmetry >= 0.7 ? 'bg-orange-100 text-orange-800' :
                              'bg-red-100 text-red-800'
                            }`}>
                              {(stroke.symmetry * 100).toFixed(1)}%
                            </span>
                          </TableCell>
                        </TableRow>
                      ))}
                      {stats.strokes.length === 0 && (
                        <TableRow>
                          <TableCell colSpan={5} className="h-24 text-center text-muted-foreground">
                            No strokes detected. Adjust threshold or data smoothing.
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
                <CardDescription>Magnitude mapping between S1 and S2</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="h-[300px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ScatterChart margin={{ top: 10, right: 10, bottom: 20, left: 0 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
                      <XAxis type="number" dataKey="s1mag" name="Sensor 1" tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))">
                      </XAxis>
                      <YAxis type="number" dataKey="s2mag" name="Sensor 2" tick={{ fontSize: 12 }} stroke="hsl(var(--muted-foreground))" />
                      <Tooltip cursor={{ strokeDasharray: '3 3' }} contentStyle={{ borderRadius: '8px', border: '1px solid hsl(var(--border))' }} />
                      <Scatter name="Readings" data={data} fill={CHART_COLORS.blue} fillOpacity={0.5} isAnimationActive={false} />
                    </ScatterChart>
                  </ResponsiveContainer>
                </div>
                <div className="mt-4 text-center text-sm text-muted-foreground">
                  Perfect symmetry would appear as a straight diagonal line.
                </div>
              </CardContent>
            </Card>
          </div>
        </div>

      </main>
    </div>
  );
}
