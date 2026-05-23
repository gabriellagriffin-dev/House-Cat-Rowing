import { useEffect, useState } from "react";
import { Loader2, Users as UsersIcon, Activity, Database, RefreshCw, Server, Sigma, Sparkles, Waves, NotebookPen, CheckCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { getAdminStats, getAdminNotes, saveAdminNotes, type AdminStats } from "@/lib/api";
import AdminAIChat from "@/components/AdminAIChat";

const APP_VERSION = "1.0.0";

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString();
}
function fmtNum(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  return Number(n).toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
}
function fmtDuration(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "—";
  const s = Math.round(sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0 ? `${h}h ${m}m ${r}s` : m > 0 ? `${m}m ${r}s` : `${r}s`;
}

function Stat({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="rounded-lg border border-border bg-card px-3 py-2.5">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">{label}</p>
      <p className="text-xl font-bold text-foreground mt-0.5">{value}</p>
      {hint && <p className="text-[11px] text-muted-foreground mt-0.5">{hint}</p>}
    </div>
  );
}

function Section({ icon: Icon, title, children }: { icon: React.ComponentType<{ className?: string }>; title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-sm">
      <h3 className="flex items-center gap-2 text-sm font-semibold mb-3 text-foreground">
        <Icon className="h-4 w-4 text-primary" /> {title}
      </h3>
      {children}
    </div>
  );
}

export default function AdminPanel() {
  const [stats, setStats] = useState<AdminStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Creator notes
  const [notes, setNotes] = useState<string>("");
  const [savedNotes, setSavedNotes] = useState<string>("");
  const [notesUpdatedAt, setNotesUpdatedAt] = useState<string | null>(null);
  const [notesSaving, setNotesSaving] = useState(false);
  const [notesFlash, setNotesFlash] = useState(false);
  const [notesError, setNotesError] = useState<string | null>(null);
  const notesDirty = notes !== savedNotes;

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const [s, n] = await Promise.all([getAdminStats(), getAdminNotes()]);
      setStats(s);
      setNotes(n.notes);
      setSavedNotes(n.notes);
      setNotesUpdatedAt(n.updatedAt);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load stats");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { load(); }, []);

  async function handleSaveNotes() {
    setNotesSaving(true);
    setNotesError(null);
    try {
      const res = await saveAdminNotes(notes);
      setNotes(res.notes);
      setSavedNotes(res.notes);
      setNotesUpdatedAt(res.updatedAt);
      setNotesFlash(true);
      setTimeout(() => setNotesFlash(false), 1800);
    } catch (e: unknown) {
      setNotesError(e instanceof Error ? e.message : "Failed to save notes");
    } finally {
      setNotesSaving(false);
    }
  }

  return (
    <div className="space-y-4 max-w-5xl">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-amber-500" /> Creator dashboard
          </h2>
          <p className="text-sm text-muted-foreground">App-wide stats, version info, and how the math works. Only visible to the creator.</p>
        </div>
        <Button variant="outline" size="sm" onClick={load} disabled={loading}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4 mr-1.5" />}
          Refresh
        </Button>
      </div>

      {error && <div className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-900/20 dark:border-red-800 text-red-700 dark:text-red-300 px-3 py-2 text-sm">{error}</div>}

      {/* ── Creator notes ──────────────────────────────────────────── */}
      <Section icon={NotebookPen} title="Creator notes">
        <p className="text-xs text-muted-foreground mb-2">Private scratchpad — only you see this. Auto-capped at 20,000 characters.</p>
        {notesError && <div className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-900/20 dark:border-red-800 text-red-700 dark:text-red-300 px-3 py-2 text-sm mb-2">{notesError}</div>}
        <textarea
          value={notes}
          onChange={e => setNotes(e.target.value.slice(0, 20000))}
          rows={10}
          placeholder="Ideas, todos, bug reports, design notes, anything you want to remember…"
          className="w-full text-sm border rounded-lg px-3 py-2 bg-background font-mono resize-y" />
        <div className="flex items-center justify-between gap-2 mt-2">
          <p className="text-[11px] text-muted-foreground">
            {notes.length.toLocaleString()}/20,000
            {notesUpdatedAt && <span className="ml-2">· last saved {fmtDate(notesUpdatedAt)}</span>}
            {notesDirty && <span className="ml-2 text-amber-600 dark:text-amber-400">· unsaved changes</span>}
          </p>
          <Button onClick={handleSaveNotes} disabled={notesSaving || !notesDirty} size="sm" className="bg-sky-500 hover:bg-sky-600 text-white">
            {notesSaving ? <><Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> Saving…</>
             : notesFlash ? <><CheckCircle className="h-4 w-4 mr-1.5" /> Saved</>
             : <><CheckCircle className="h-4 w-4 mr-1.5" /> Save notes</>}
          </Button>
        </div>
      </Section>

      {/* ── App version / runtime ──────────────────────────────────── */}
      <Section icon={Server} title="App & server">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label="App version" value={APP_VERSION} />
          <Stat label="Node runtime" value={stats?.nodeVersion ?? "—"} />
          <Stat label="API uptime" value={fmtDuration(stats?.uptimeSeconds)} />
          <Stat label="Server time" value={fmtDate(stats?.serverTime ?? null)} />
        </div>
      </Section>

      {/* ── Accounts ──────────────────────────────────────────────── */}
      <Section icon={UsersIcon} title="Accounts">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label="Total accounts"  value={fmtNum(stats?.users.total)} />
          <Stat label="Rowers"          value={fmtNum(stats?.users.rowers)} />
          <Stat label="Coaches"         value={fmtNum(stats?.users.coaches)} />
          <Stat label="Creators"        value={fmtNum(stats?.users.creators)} />
          <Stat label="New in last 7 days" value={fmtNum(stats?.users.newLast7Days)} />
          <Stat label="Latest signup"   value={fmtDate(stats?.users.latestSignupAt ?? null)} hint="newest account created" />
          <Stat label="Teams"           value={fmtNum(stats?.teams.total)} />
          <Stat label="Crew rows"       value={fmtNum(stats?.crewRows.total)} />
        </div>
      </Section>

      {/* ── Sessions ──────────────────────────────────────────────── */}
      <Section icon={Activity} title="Sessions">
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <Stat label="Total sessions"   value={fmtNum(stats?.sessions.total)} />
          <Stat label="Last 24 hours"    value={fmtNum(stats?.sessions.last24h)} />
          <Stat label="Last 7 days"      value={fmtNum(stats?.sessions.last7Days)} />
          <Stat label="Shared with team" value={fmtNum(stats?.sessions.sharedWithTeam)} />
          <Stat label="Latest upload"    value={fmtDate(stats?.sessions.latestAt ?? null)} />
          <Stat label="Avg stroke rate"  value={`${fmtNum(stats?.sessions.avgStrokeRate, 1)} spm`} />
          <Stat label="Avg stroke count" value={fmtNum(stats?.sessions.avgStrokeCount, 0)} />
          <Stat label="Avg duration"     value={fmtDuration(stats?.sessions.avgDurationSec)} />
        </div>
      </Section>

      {/* ── How the math works ────────────────────────────────────── */}
      <Section icon={Sigma} title="How the diagnostic math works">
        <div className="space-y-3 text-sm leading-relaxed text-foreground">
          <div>
            <p className="font-semibold">1. Signal pre-processing</p>
            <p className="text-muted-foreground">Per-sensor magnitude <code>|a| = √(x²+y²+z²)</code>, then a centred rolling-mean smoother (~0.3 s wide). Sample rate is inferred from <code>rows / duration</code>.</p>
          </div>
          <div>
            <p className="font-semibold">2. Rest / drill / active segmentation</p>
            <p className="text-muted-foreground">Uses the boat sensor only. Reference level = 70th percentile of smoothed boat magnitude (robust to long rests). Rest threshold = 0.40·ref; drill = 0.68·ref. A 3-second rolling local mean is classified and segments are emitted when the level holds for ≥5 s (rest) or ≥10 s (drill); adjacent segments within 8 s are merged.</p>
          </div>
          <div>
            <p className="font-semibold">3. Stroke detection</p>
            <p className="text-muted-foreground">Adaptive peak threshold <code>mean + 1.2·std</code> of the smoothed boat magnitude. A sample is a stroke if it's a local max, above threshold, ≥1.5 s after the previous one, and not inside a rest/drill segment. Per stroke we record duration, instantaneous spm <code>(60/dur)</code>, peak force (smoothed boat magnitude), and symmetry <code>min(s1,s2)/max(s1,s2)</code>.</p>
          </div>
          <div>
            <p className="font-semibold">4. Catch / finish (gravity projection)</p>
            <p className="text-muted-foreground">Find the oar axis closest to ±9.81 m/s² with lowest stdev — that's vertical. Low-pass the two horizontal axes (1.5 s rolling mean) and take <code>atan2(lpA, lpB)·180/π</code> as the swing angle. Per stroke: search a window from prev_stroke+20% of recovery through to mid-next-recovery; min = catch, max = finish, arc = |finish−catch|.</p>
          </div>
          <div>
            <p className="font-semibold">5. Stroke length</p>
            <p className="text-muted-foreground"><code>length_m = arc_radians × inboard_m</code>. Inboard comes from boat config (default 0.88 m sculling / 1.14 m sweep).</p>
          </div>
          <div>
            <p className="font-semibold">6. Symmetry score</p>
            <p className="text-muted-foreground">Pearson correlation between boat and oar magnitude across all samples, clamped to [0,1] and shown as %.</p>
          </div>
          <div>
            <p className="font-semibold">7. Consistency (CV)</p>
            <p className="text-muted-foreground"><code>CV = std/mean × 100</code> over per-stroke values. Insights bucket as good/info/warning at 8/15% (rate), 15/28% (force).</p>
          </div>
          <div>
            <p className="font-semibold">8. Fatigue & symmetry trend</p>
            <p className="text-muted-foreground">Least-squares line over (time, value). Reports start vs end values and percent change. The dashed line on per-stroke charts is exactly this regression.</p>
          </div>
          <div>
            <p className="font-semibold">9. Pieces & popups</p>
            <p className="text-muted-foreground">Active windows between rest/drill breaks (&gt;15 s, ≥5 strokes) become "Pieces" with their own KPIs. Runs of 3+ consecutive strokes above 24 spm flag as popups.</p>
          </div>
          <div>
            <p className="font-semibold">10. Crew sync score</p>
            <p className="text-muted-foreground">Resample each rower's spm / catch° / finish° / symmetry onto a 5-second grid across the common time window. Per metric, compute std across rowers at each grid step, average over time, then map to 0–100 with linear penalties: full penalty at 4 spm, 6°, 6°, 12% respectively. Overall = mean of the four.</p>
          </div>
        </div>
      </Section>

      {/* ── Architecture notes ────────────────────────────────────── */}
      <Section icon={Database} title="Architecture notes">
        <ul className="text-sm text-muted-foreground space-y-1.5 list-disc pl-5">
          <li>Raw accelerometer data stays in the browser — only session summaries (duration, stroke count, avg rate, boat config) are persisted.</li>
          <li>Clerk auth is cookie-based for the web; API calls don't need Bearer tokens.</li>
          <li>Rest detection uses the boat sensor only (not combined avg) per user preference.</li>
          <li>Device sync is timestamp-based (binary-search match within 0.5 s), not index-based.</li>
          <li>Sessions are upserted with check-then-insert/update due to a Drizzle type-inference quirk with text PKs.</li>
        </ul>
      </Section>

      <Section icon={Waves} title="Roadmap reminders">
        <ul className="text-sm text-muted-foreground space-y-1.5 list-disc pl-5">
          <li>Live Row tab currently records raw Bluetooth packets only — protocol decoding into a full session is a follow-up.</li>
          <li>Mobile (Expo) artifact has pre-existing typecheck errors unrelated to the web app.</li>
        </ul>
      </Section>

      {/* Floating AI assistant — only mounted on the admin tab, so it's already creator-gated. */}
      <AdminAIChat />
    </div>
  );
}
