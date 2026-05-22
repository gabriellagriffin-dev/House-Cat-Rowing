// Real-time stroke detection using a ring buffer.
// Feed sensor data as it arrives; poll getStrokeRate() + getWaveform() for display.

const BUFFER_DURATION_MS = 90_000; // keep 90 s of data
const MIN_STROKE_GAP_MS = 700;
const WAVEFORM_POINTS = 150;

export class LiveAnalyzer {
  private s1Vals: number[] = [];
  private s1Times: number[] = [];
  private strokeTimes: number[] = [];

  // Push a new s1mag sample (boat sensor magnitude).
  push(s1mag: number, timestampMs: number = Date.now()): void {
    this.s1Vals.push(s1mag);
    this.s1Times.push(timestampMs);

    // Trim old data
    const cutoff = timestampMs - BUFFER_DURATION_MS;
    while (this.s1Times.length > 0 && this.s1Times[0] < cutoff) {
      this.s1Vals.shift();
      this.s1Times.shift();
    }

    this._detectPeak();
    this._trimStrokes();
  }

  private _detectPeak(): void {
    const n = this.s1Vals.length;
    if (n < 5) return;

    // Use the last 60 samples for local statistics
    const winSize = Math.min(60, n);
    const recent = this.s1Vals.slice(n - winSize);
    const mean = recent.reduce((a, b) => a + b, 0) / recent.length;
    const variance =
      recent.map((v) => (v - mean) ** 2).reduce((a, b) => a + b, 0) /
      recent.length;
    const std = Math.sqrt(variance);
    const threshold = mean + 1.2 * std;

    // Check second-to-last sample as the potential peak (we have "next" sample to confirm descent)
    const i = n - 2;
    if (i < 1) return;

    const v = this.s1Vals[i];
    const prev = this.s1Vals[i - 1];
    const next = this.s1Vals[i + 1];

    if (v <= threshold || v <= prev || v < next) return;

    const t = this.s1Times[i];
    const lastStrokeT =
      this.strokeTimes.length > 0
        ? this.strokeTimes[this.strokeTimes.length - 1]
        : 0;

    if (t - lastStrokeT < MIN_STROKE_GAP_MS) return;

    this.strokeTimes.push(t);
  }

  private _trimStrokes(): void {
    const cutoff = Date.now() - BUFFER_DURATION_MS;
    this.strokeTimes = this.strokeTimes.filter((t) => t >= cutoff);
  }

  // Strokes per minute based on the last 30 seconds of detected strokes.
  getStrokeRate(): number {
    const now = Date.now();
    const window = 30_000;
    const recent = this.strokeTimes.filter((t) => t >= now - window);
    if (recent.length < 2) return 0;
    // Avg interval between strokes → rate
    const intervals: number[] = [];
    for (let i = 1; i < recent.length; i++) {
      intervals.push(recent[i] - recent[i - 1]);
    }
    const avgInterval =
      intervals.reduce((a, b) => a + b, 0) / intervals.length;
    return avgInterval > 0 ? Math.round((60_000 / avgInterval) * 10) / 10 : 0;
  }

  // Total strokes recorded so far.
  getTotalStrokes(): number {
    return this.strokeTimes.length;
  }

  // Downsampled waveform for the live display.
  getWaveform(): { v: number }[] {
    const n = this.s1Vals.length;
    if (n === 0) return [];
    const step = Math.max(1, Math.floor(n / WAVEFORM_POINTS));
    const out: { v: number }[] = [];
    for (let i = 0; i < n; i += step) out.push({ v: this.s1Vals[i] });
    return out;
  }

  // Duration of data currently in the buffer (milliseconds).
  getDurationMs(): number {
    if (this.s1Times.length < 2) return 0;
    return this.s1Times[this.s1Times.length - 1] - this.s1Times[0];
  }

  // Export buffered data for full post-row analysis.
  exportDataPoints(): { time: number; s1mag: number; s2mag: number }[] {
    return this.s1Vals.map((v, i) => ({
      time: this.s1Times[i] / 86_400_000, // ms → Excel day fraction
      s1mag: v,
      s2mag: 0,
    }));
  }

  reset(): void {
    this.s1Vals = [];
    this.s1Times = [];
    this.strokeTimes = [];
  }
}
