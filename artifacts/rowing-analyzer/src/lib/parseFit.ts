import FitParser from "fit-file-parser";
import type { DataPoint } from "./fitTypes";

export interface FitMeta {
  sport?: string;
  subSport?: string;
  startTime?: Date;
  totalDistance?: number;
  totalElapsedTime?: number;
  avgHeartRate?: number;
  maxHeartRate?: number;
  avgSpeed?: number;
  avgCadence?: number;
  hasHeartRate: boolean;
  hasGps: boolean;
  hasStrokeRate: boolean;
  gpxPoints: { lat: number; lng: number; time: number }[];
  pacePoints: { time: number; speedMs: number; per500s: number }[];
  hrPoints: { time: number; hr: number }[];
  strokeRatePoints: { time: number; spm: number }[];
}

export interface FitImportResult {
  data: DataPoint[];
  deviceLabels: [string, string];
  meta: FitMeta;
  fileName: string;
}

function per500s(speedMs: number): number {
  if (speedMs <= 0) return 0;
  return 500 / speedMs;
}

export async function parseFitFile(file: File): Promise<FitImportResult> {
  const buf = await file.arrayBuffer();

  const parser = new FitParser({
    force: true,
    speedUnit: "m/s",
    lengthUnit: "m",
    elapsedRecordField: true,
    mode: "list",
  });

  const fit = await parser.parseAsync(buf);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const records: any[] = (fit as any).records ?? [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sessions: any[] = (fit as any).sessions ?? [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const activityRaw: any = (fit as any).activity ?? {};

  const session = sessions[0] ?? {};
  const sport: string = session.sport ?? activityRaw.sport ?? "other";
  const subSport: string = session.sub_sport ?? "";

  const meta: FitMeta = {
    sport,
    subSport,
    startTime: session.start_time,
    totalDistance: session.total_distance,
    totalElapsedTime: session.total_elapsed_time,
    avgHeartRate: session.avg_heart_rate,
    maxHeartRate: session.max_heart_rate,
    avgSpeed: session.avg_speed,
    avgCadence: session.avg_cadence,
    hasHeartRate: false,
    hasGps: false,
    hasStrokeRate: false,
    gpxPoints: [],
    pacePoints: [],
    hrPoints: [],
    strokeRatePoints: [],
  };

  if (records.length === 0) {
    throw new Error("No record messages found in FIT file.");
  }

  const t0: number =
    typeof records[0].elapsed_time === "number"
      ? records[0].elapsed_time
      : 0;

  const dataPoints: DataPoint[] = [];

  for (const r of records) {
    const t: number =
      typeof r.elapsed_time === "number" ? r.elapsed_time - t0 : 0;

    const speed: number = typeof r.speed === "number" ? r.speed : 0;
    const hr: number = typeof r.heart_rate === "number" ? r.heart_rate : 0;
    const cadence: number = typeof r.cadence === "number" ? r.cadence : 0;

    const hasLat = typeof r.position_lat === "number";
    const hasLng = typeof r.position_long === "number";

    if (hr > 0) {
      meta.hasHeartRate = true;
      meta.hrPoints.push({ time: t, hr });
    }

    if (hasLat && hasLng) {
      meta.hasGps = true;
      meta.gpxPoints.push({ lat: r.position_lat, lng: r.position_long, time: t });
    }

    if (speed > 0) {
      meta.pacePoints.push({ time: t, speedMs: speed, per500s: per500s(speed) });
    }

    if (cadence > 0) {
      meta.hasStrokeRate = true;
      meta.strokeRatePoints.push({ time: t, spm: cadence });
    }

    const accelProxy = speed;
    dataPoints.push({
      time: t,
      s1x: speed,
      s1y: 0,
      s1z: 0,
      s2x: cadence / 10,
      s2y: hr / 100,
      s2z: 0,
      s1mag: accelProxy,
      s2mag: cadence / 10,
    });
  }

  const deviceLabels: [string, string] = [
    "GPS / Speed",
    meta.hasStrokeRate ? "Stroke Rate" : "Heart Rate",
  ];

  return {
    data: dataPoints,
    deviceLabels,
    meta,
    fileName: file.name,
  };
}
