import { useCallback, useEffect, useMemo, useState } from "react";
import { Users, Plus, ChevronLeft, Link2, Trash2, Check, X, Activity, TrendingUp, AlertCircle } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  ResponsiveContainer, ComposedChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
} from "recharts";
import {
  listCrewRows, getCrewRow, createCrewRow, inviteCrewMember,
  respondToCrewInvite, linkSessionToCrewRow, deleteCrewRow, removeCrewMember,
  joinTeam,
  type ApiCrewRow, type ApiCrewRowDetail, type ApiCrewRowMember,
  type ApiSession, type ApiTeamInfo, type ApiTeamSummary,
} from "@/lib/api";

interface Props {
  myUserId: string;
  teamInfo: ApiTeamInfo | null;
  allTeams?: ApiTeamSummary[];
  mySessions: ApiSession[];
  formatDuration: (s: number) => string;
  onTeamChanged?: () => void;
}

interface RawSeriesShape {
  spm?:      { time: number; instantSpm: number; rollingAvgSpm: number }[];
  force?:    { time: number; force: number; trend: number }[];
  symmetry?: { time: number; symmetry: number; trend: number }[];
  angles?:   { time: number; catchAngle: number; finishAngle: number; arcDeg: number }[];
  rest?:     { start: number; end: number }[];
  drill?:    { start: number; end: number }[];
}

/** Normalized series the rest of this file works with. */
interface SeriesShape {
  spm?:      { time: number; spm: number }[];
  force?:    { time: number; force: number; trend?: number }[];
  symmetry?: { time: number; symmetry: number; trend?: number }[];
  angles?:   { time: number; catch?: number; finish?: number }[];
  rest?:     { start: number; end: number }[];
  drill?:    { start: number; end: number }[];
}

function normalizeSeries(raw: RawSeriesShape | undefined): SeriesShape | null {
  if (!raw) return null;
  return {
    spm:      raw.spm?.map(p => ({ time: p.time, spm: p.rollingAvgSpm ?? p.instantSpm })),
    force:    raw.force,
    symmetry: raw.symmetry,
    angles:   raw.angles?.map(p => ({ time: p.time, catch: p.catchAngle, finish: p.finishAngle })),
    rest:     raw.rest,
    drill:    raw.drill,
  };
}

const CHART_PALETTE = [
  "#3b82f6", // blue
  "#ef4444", // red
  "#16a34a", // green
  "#f59e0b", // amber
  "#a855f7", // purple
  "#06b6d4", // cyan
  "#ec4899", // pink
  "#84cc16", // lime
];

function statusLabel(status: ApiCrewRowMember["status"]): string {
  return status === "joined" ? "Joined" : status === "invited" ? "Invited" : "Declined";
}

function getSeries(session: ApiSession | undefined): SeriesShape | null {
  const s = session?.summary as { series?: RawSeriesShape } | undefined;
  return normalizeSeries(s?.series);
}

/** Resample a series onto a fixed grid (0..maxT, step seconds). Returns array of value or null. */
function resample(points: { time: number; value: number }[], maxT: number, step: number): (number | null)[] {
  if (points.length === 0) return [];
  const sorted = [...points].sort((a, b) => a.time - b.time);
  const out: (number | null)[] = [];
  let i = 0;
  for (let t = 0; t <= maxT; t += step) {
    // advance i to last point with time <= t
    while (i + 1 < sorted.length && sorted[i + 1]!.time <= t) i++;
    const cur = sorted[i]!;
    const nxt = sorted[i + 1];
    if (cur.time > t) { out.push(null); continue; }
    if (!nxt) { out.push(cur.time >= t - step * 4 ? cur.value : null); continue; }
    // linear interpolate between cur and nxt
    const f = (t - cur.time) / Math.max(1e-6, nxt.time - cur.time);
    out.push(cur.value + (nxt.value - cur.value) * Math.max(0, Math.min(1, f)));
  }
  return out;
}

function std(arr: number[]): number {
  if (arr.length < 2) return 0;
  const m = arr.reduce((a, b) => a + b, 0) / arr.length;
  return Math.sqrt(arr.reduce((a, b) => a + (b - m) ** 2, 0) / arr.length);
}
function mean(arr: number[]): number { return arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0; }

interface SyncResult {
  rateSync: number;    // 0..100
  catchSync: number;   // 0..100
  finishSync: number;  // 0..100
  symmetrySync: number;// 0..100
  overall: number;     // 0..100
  /** Per-stat raw spread (for diagnostics) */
  rateSpread: number;
  catchSpreadDeg: number;
  finishSpreadDeg: number;
  symmetrySpread: number;
  samples: number;
}

function computeSync(
  memberSeries: { name: string; series: SeriesShape }[],
): SyncResult | null {
  if (memberSeries.length < 2) return null;
  // Determine common time window — min of max-times across all
  const maxes = memberSeries.map(m => {
    const spmMax  = m.series.spm?.length     ? m.series.spm.at(-1)!.time     : 0;
    const angMax  = m.series.angles?.length  ? m.series.angles.at(-1)!.time  : 0;
    const symMax  = m.series.symmetry?.length? m.series.symmetry.at(-1)!.time: 0;
    return Math.max(spmMax, angMax, symMax);
  });
  const maxT = Math.max(0, Math.min(...maxes));
  if (maxT < 30) return null; // too short
  const step = 5; // 5-second grid

  // Rate sync
  const rateSeries = memberSeries.map(m =>
    resample((m.series.spm ?? []).map(p => ({ time: p.time, value: p.spm })), maxT, step),
  );
  // Catch / finish sync
  const catchSeries  = memberSeries.map(m =>
    resample((m.series.angles ?? []).filter(p => p.catch !== undefined).map(p => ({ time: p.time, value: p.catch! })), maxT, step),
  );
  const finishSeries = memberSeries.map(m =>
    resample((m.series.angles ?? []).filter(p => p.finish !== undefined).map(p => ({ time: p.time, value: p.finish! })), maxT, step),
  );
  const symSeries    = memberSeries.map(m =>
    resample((m.series.symmetry ?? []).map(p => ({ time: p.time, value: p.symmetry })), maxT, step),
  );

  const len = rateSeries[0]?.length ?? 0;
  const spreadRate: number[] = [];
  const spreadCatch: number[] = [];
  const spreadFinish: number[] = [];
  const spreadSym: number[] = [];

  for (let i = 0; i < len; i++) {
    const r = rateSeries.map(s => s[i]).filter((v): v is number => v !== null && Number.isFinite(v));
    if (r.length >= 2) spreadRate.push(std(r));
    const c = catchSeries.map(s => s[i]).filter((v): v is number => v !== null && Number.isFinite(v));
    if (c.length >= 2) spreadCatch.push(std(c));
    const f = finishSeries.map(s => s[i]).filter((v): v is number => v !== null && Number.isFinite(v));
    if (f.length >= 2) spreadFinish.push(std(f));
    const sm = symSeries.map(s => s[i]).filter((v): v is number => v !== null && Number.isFinite(v));
    if (sm.length >= 2) spreadSym.push(std(sm));
  }

  const rateSpread       = mean(spreadRate);       // spm
  const catchSpreadDeg   = mean(spreadCatch);      // degrees
  const finishSpreadDeg  = mean(spreadFinish);     // degrees
  const symmetrySpread   = mean(spreadSym);        // % symmetry

  // Convert spreads → 0..100 score. Tighter spread = higher score.
  // Calibration: rate 0 spm spread = 100, 4 spm = 0; catch/finish 0° = 100, 6° = 0; symmetry 0% = 100, 12% = 0.
  const score = (spread: number, fullPenalty: number) => Math.max(0, Math.min(100, 100 - (spread / fullPenalty) * 100));
  const rateSync     = score(rateSpread,       4);
  const catchSync    = score(catchSpreadDeg,   6);
  const finishSync   = score(finishSpreadDeg,  6);
  const symmetrySync = score(symmetrySpread,  12);
  const components = [rateSync, catchSync, finishSync, symmetrySync].filter(x => Number.isFinite(x));
  const overall = components.length ? mean(components) : 0;

  return {
    rateSync, catchSync, finishSync, symmetrySync,
    rateSpread, catchSpreadDeg, finishSpreadDeg, symmetrySpread,
    overall, samples: len,
  };
}

function syncBand(score: number): { label: string; color: string } {
  if (score >= 80) return { label: "Excellent", color: "text-green-600 dark:text-green-400" };
  if (score >= 65) return { label: "Solid",     color: "text-emerald-500" };
  if (score >= 50) return { label: "Fair",      color: "text-orange-500" };
  return { label: "Needs work", color: "text-red-500" };
}

/** Merge each member's resampled series into a single chart dataset. */
function buildOverlay(
  members: { name: string; pts: { time: number; value: number }[] }[],
  maxT: number,
  step: number,
): Record<string, number | null>[] {
  const samples = members.map(m => resample(m.pts, maxT, step));
  const out: Record<string, number | null>[] = [];
  for (let i = 0, t = 0; t <= maxT; t += step, i++) {
    const row: Record<string, number | null> = { time: t };
    members.forEach((m, k) => { row[m.name] = samples[k]?.[i] ?? null; });
    out.push(row);
  }
  return out;
}

// ─── Main panel ──────────────────────────────────────────────────────────────

export default function CrewRowsPanel({ myUserId, teamInfo, allTeams, mySessions, formatDuration, onTeamChanged }: Props) {
  const teams: ApiTeamSummary[] = allTeams ?? (teamInfo ? [{ team: teamInfo.team, members: teamInfo.members, myRole: teamInfo.me.role }] : []);
  const [crewRows, setCrewRows] = useState<ApiCrewRow[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const rows = await listCrewRows();
      setCrewRows(rows.sort((a, b) => (b.createdAt || "").localeCompare(a.createdAt || "")));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  if (selectedId) {
    return (
      <CrewRowDetail
        id={selectedId}
        myUserId={myUserId}
        mySessions={mySessions}
        teamInfo={teamInfo}
        formatDuration={formatDuration}
        onBack={() => { setSelectedId(null); void refresh(); }}
        onDeleted={() => { setSelectedId(null); void refresh(); }}
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <h2 className="text-lg font-semibold flex items-center gap-2">
            <Users className="h-5 w-5 text-primary" /> Team Rows
          </h2>
          <p className="text-sm text-muted-foreground">
            Link sessions with team-mates from the same boat to compare timing, catches, finishes, and crew sync.
          </p>
        </div>
        <Button size="sm" onClick={() => setShowCreate(true)} disabled={!teamInfo}>
          <Plus className="h-4 w-4 mr-1.5" /> New team row
        </Button>
      </div>

      {!teamInfo && (
        <JoinTeamCard onJoined={() => onTeamChanged?.()} />
      )}

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
          {error}
        </div>
      )}

      {/* ── Section 1: Your teams & team-mates ─────────────────────────────── */}
      {teams.length > 0 && (
        <section className="space-y-2">
          <div>
            <h3 className="text-sm font-semibold flex items-center gap-1.5">
              <Users className="h-4 w-4 text-primary" /> Your teams &amp; team-mates
            </h3>
            <p className="text-xs text-muted-foreground">
              Roster of teams you belong to. Team-mates here are the candidates you can pull into any team row.
            </p>
          </div>
          <div className="space-y-2">
            {teams.map(({ team, members }) => {
              const isActive = teamInfo?.team.id === team.id;
              return (
                <Card key={team.id} className={isActive ? "border-primary/50" : ""}>
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-semibold flex items-center gap-2 flex-wrap">
                      {team.name}
                      {isActive && (
                        <span className="text-[10px] uppercase tracking-wide font-bold px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/30">
                          Active
                        </span>
                      )}
                    </CardTitle>
                    <CardDescription className="text-xs">
                      {members.length} member{members.length !== 1 ? "s" : ""}
                      {" · invite code "}<code className="bg-muted px-1 rounded">{team.inviteCode}</code>
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="pt-0">
                    <div className="flex flex-wrap gap-1.5">
                      {members.map(m => {
                        const isMe = m.clerkUserId === myUserId;
                        return (
                          <span key={m.clerkUserId}
                            className={`px-2 py-1 rounded-md text-xs border ${
                              isMe
                                ? "bg-primary/10 border-primary/40 text-primary font-semibold"
                                : "bg-background border-border text-foreground"
                            }`}>
                            {m.displayName || "Unnamed rower"}
                            {m.role === "coach" && <span className="ml-1 text-[10px] opacity-70">coach</span>}
                            {isMe && <span className="ml-1 text-[10px] opacity-70">you</span>}
                          </span>
                        );
                      })}
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </section>
      )}

      {/* ── Section 2: Team rows — assign members to a specific row ────────── */}
      <section className="space-y-2">
        <div>
          <h3 className="text-sm font-semibold flex items-center gap-1.5">
            <Activity className="h-4 w-4 text-primary" /> Team rows
          </h3>
          <p className="text-xs text-muted-foreground">
            Each team row is a single outing. Open one to add or remove the members who actually rowed that piece.
          </p>
        </div>
        {loading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : crewRows.length === 0 ? (
          <Card><CardContent className="p-6 text-sm text-muted-foreground text-center">
            No team rows yet. Create one and invite your team-mates to compare your data side-by-side.
          </CardContent></Card>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {crewRows.map(cr => (
              <Card key={cr.id} className="cursor-pointer hover:border-primary/60 transition-colors"
                onClick={() => setSelectedId(cr.id)}>
                <CardHeader className="pb-2">
                  <CardTitle className="text-sm font-semibold truncate">{cr.name}</CardTitle>
                  <CardDescription className="text-xs">
                    {cr.rowDate || new Date(cr.createdAt).toLocaleDateString()} · {cr.boatClass || "boat"}
                    {cr.createdBy === myUserId && " · organizer"}
                  </CardDescription>
                </CardHeader>
                <CardContent className="pt-0 text-xs text-muted-foreground">
                  Click to view comparison &amp; manage members →
                </CardContent>
              </Card>
            ))}
          </div>
        )}
      </section>

      {showCreate && teamInfo && (
        <CreateCrewRowModal
          teamInfo={teamInfo}
          myUserId={myUserId}
          onClose={() => setShowCreate(false)}
          onCreated={() => { setShowCreate(false); void refresh(); }}
        />
      )}
    </div>
  );
}

// ─── Join team card ──────────────────────────────────────────────────────────

function JoinTeamCard({ onJoined }: { onJoined: () => void }) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (code.trim().length !== 6) { setError("Enter the 6-character invite code"); return; }
    setBusy(true); setError(null);
    try {
      await joinTeam(code.trim().toUpperCase());
      setCode("");
      onJoined();
    } catch (e) {
      setError((e as Error).message || "Invalid code");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm font-semibold flex items-center gap-1.5">
          <Users className="h-4 w-4 text-primary" /> Join a team
        </CardTitle>
        <CardDescription className="text-xs">
          Enter the 6-character invite code from your coach to join their team and unlock team rows.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-0 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <input
            value={code}
            onChange={e => setCode(e.target.value.toUpperCase().slice(0, 6))}
            onKeyDown={e => { if (e.key === "Enter") void submit(); }}
            placeholder="XXXXXX"
            maxLength={6}
            className="w-32 text-sm border border-border rounded-lg px-3 py-2 bg-background uppercase tracking-widest font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
          />
          <Button size="sm" onClick={submit} disabled={busy || code.trim().length !== 6}>
            {busy ? "Joining…" : "Join team"}
          </Button>
          <span className="text-xs text-muted-foreground">
            Don't have a code? Create a team from the Members tab.
          </span>
        </div>
        {error && <p className="text-xs text-destructive">{error}</p>}
      </CardContent>
    </Card>
  );
}

// ─── Create modal ────────────────────────────────────────────────────────────

function CreateCrewRowModal({
  teamInfo, myUserId, onClose, onCreated,
}: {
  teamInfo: ApiTeamInfo;
  myUserId: string;
  onClose: () => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState("");
  const [rowDate, setRowDate] = useState(new Date().toISOString().slice(0, 10));
  const [boatClass, setBoatClass] = useState("");
  const [notes, setNotes] = useState("");
  const [selected, setSelected] = useState<Record<string, { seat: number; side: string }>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const teammates = teamInfo.members.filter(m => m.clerkUserId !== myUserId);

  const toggle = (uid: string) => {
    setSelected(prev => {
      const next = { ...prev };
      if (next[uid]) delete next[uid];
      else next[uid] = { seat: 1, side: "sculling" };
      return next;
    });
  };

  const submit = async () => {
    if (!name.trim()) { setError("Name required"); return; }
    setBusy(true);
    try {
      await createCrewRow({
        name: name.trim(),
        rowDate,
        boatClass,
        notes,
        invites: Object.entries(selected).map(([userId, v]) => ({ userId, seat: v.seat, side: v.side })),
      });
      onCreated();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-card rounded-xl shadow-lg w-full max-w-lg max-h-[90vh] overflow-auto p-5 space-y-4" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <h3 className="text-base font-semibold">New team row</h3>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>
        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Name</label>
            <input value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Tuesday AM 4x"
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background focus:outline-none focus:ring-2 focus:ring-primary/40" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Date</label>
              <input type="date" value={rowDate} onChange={e => setRowDate(e.target.value)}
                className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background focus:outline-none focus:ring-2 focus:ring-primary/40" />
            </div>
            <div className="space-y-1">
              <label className="text-xs font-medium text-muted-foreground">Boat class</label>
              <input value={boatClass} onChange={e => setBoatClass(e.target.value)} placeholder="e.g. 4x"
                className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background focus:outline-none focus:ring-2 focus:ring-primary/40" />
            </div>
          </div>
          <div className="space-y-1">
            <label className="text-xs font-medium text-muted-foreground">Notes (optional)</label>
            <textarea value={notes} onChange={e => setNotes(e.target.value)} rows={2}
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background focus:outline-none focus:ring-2 focus:ring-primary/40" />
          </div>
          <div className="space-y-2">
            <label className="text-xs font-medium text-muted-foreground">Invite team-mates from your team</label>
            {teammates.length === 0 ? (
              <p className="text-xs text-muted-foreground">No other team members. Invite people to your team first.</p>
            ) : (
              <div className="space-y-1.5 max-h-48 overflow-auto rounded-md border border-border p-2">
                {teammates.map(m => {
                  const isOn = !!selected[m.clerkUserId];
                  const cfg = selected[m.clerkUserId];
                  return (
                    <div key={m.clerkUserId} className="flex items-center gap-2 flex-wrap">
                      <button onClick={() => toggle(m.clerkUserId)}
                        className={`px-2 py-1 rounded-md text-xs font-semibold border transition-colors ${
                          isOn ? "bg-primary text-primary-foreground border-primary" : "bg-background border-border text-foreground"
                        }`}>
                        {isOn ? <Check className="h-3 w-3 inline -mt-0.5" /> : <Plus className="h-3 w-3 inline -mt-0.5" />}
                      </button>
                      <span className="text-sm flex-1 truncate">{m.displayName || m.clerkUserId.slice(0, 8)}</span>
                      {isOn && cfg && (
                        <>
                          <input type="number" min={1} max={8} value={cfg.seat}
                            onChange={e => setSelected(p => ({ ...p, [m.clerkUserId]: { ...cfg, seat: Number(e.target.value) } }))}
                            className="w-14 text-xs border border-border rounded px-2 py-1 bg-background" />
                          <select value={cfg.side}
                            onChange={e => setSelected(p => ({ ...p, [m.clerkUserId]: { ...cfg, side: e.target.value } }))}
                            className="text-xs border border-border rounded px-1.5 py-1 bg-background">
                            <option value="sculling">sculling</option>
                            <option value="port">port</option>
                            <option value="starboard">starboard</option>
                          </select>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={submit} disabled={busy || !name.trim()}>
            {busy ? "Creating…" : "Create team row"}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ─── Detail view ─────────────────────────────────────────────────────────────

function CrewRowDetail({
  id, myUserId, mySessions, teamInfo, formatDuration, onBack, onDeleted,
}: {
  id: string;
  myUserId: string;
  mySessions: ApiSession[];
  teamInfo: ApiTeamInfo | null;
  formatDuration: (s: number) => string;
  onBack: () => void;
  onDeleted: () => void;
}) {
  const [detail, setDetail] = useState<ApiCrewRowDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [acceptSessionByMember, setAcceptSessionByMember] = useState<Record<string, string>>({});

  const refresh = useCallback(async () => {
    try { setDetail(await getCrewRow(id)); }
    catch (e) { setError((e as Error).message); }
  }, [id]);
  useEffect(() => { void refresh(); }, [refresh]);

  const myMembership = detail?.members.find(m => m.userId === myUserId);
  const isOrganizer = detail?.crew.createdBy === myUserId;

  const memberWithSeries = useMemo(() => {
    if (!detail) return [];
    return detail.members
      .filter(m => m.status === "joined" && m.sessionId)
      .map(m => {
        const user = detail.users.find(u => u.clerkUserId === m.userId);
        const session = detail.sessions.find(s => s.id === m.sessionId);
        const series = getSeries(session);
        const name = (user?.displayName || m.userId.slice(0, 8)) + ` (seat ${m.seat})`;
        return { member: m, user, session, series, name };
      })
      .filter((x): x is typeof x & { series: SeriesShape; session: ApiSession } => !!x.series && !!x.session);
  }, [detail]);

  const sync = useMemo(() => computeSync(memberWithSeries.map(m => ({ name: m.name, series: m.series }))), [memberWithSeries]);

  const maxT = useMemo(() => {
    if (memberWithSeries.length === 0) return 0;
    return Math.min(...memberWithSeries.map(m => {
      const spmMax = m.series.spm?.length ? m.series.spm.at(-1)!.time : 0;
      const angMax = m.series.angles?.length ? m.series.angles.at(-1)!.time : 0;
      return Math.max(spmMax, angMax);
    }));
  }, [memberWithSeries]);

  // Overlay chart datasets
  const spmOverlay = useMemo(() => buildOverlay(
    memberWithSeries.map(m => ({ name: m.name, pts: (m.series.spm ?? []).map(p => ({ time: p.time, value: p.spm })) })),
    maxT, 5,
  ), [memberWithSeries, maxT]);
  const catchOverlay = useMemo(() => buildOverlay(
    memberWithSeries.map(m => ({ name: m.name, pts: (m.series.angles ?? []).filter(p => p.catch !== undefined).map(p => ({ time: p.time, value: p.catch! })) })),
    maxT, 5,
  ), [memberWithSeries, maxT]);
  const finishOverlay = useMemo(() => buildOverlay(
    memberWithSeries.map(m => ({ name: m.name, pts: (m.series.angles ?? []).filter(p => p.finish !== undefined).map(p => ({ time: p.time, value: p.finish! })) })),
    maxT, 5,
  ), [memberWithSeries, maxT]);

  if (error) return <div className="text-sm text-destructive">{error}</div>;
  if (!detail) return <p className="text-sm text-muted-foreground">Loading…</p>;

  const doRespond = async (accept: boolean, sessionId?: string) => {
    setBusy(true);
    try {
      await respondToCrewInvite(id, { accept, sessionId });
      await refresh();
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const doLinkSession = async (sessionId: string | null) => {
    setBusy(true);
    try { await linkSessionToCrewRow(id, sessionId); await refresh(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const doInvite = async (userId: string, seat: number, side: string) => {
    setBusy(true);
    try { await inviteCrewMember(id, { userId, seat, side }); await refresh(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const doRemove = async (memberUserId: string) => {
    if (!confirm("Remove this member?")) return;
    setBusy(true);
    try { await removeCrewMember(id, memberUserId); await refresh(); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  };

  const doDelete = async () => {
    if (!confirm("Delete this team row? Members will lose access to the comparison.")) return;
    try { await deleteCrewRow(id); onDeleted(); }
    catch (e) { setError((e as Error).message); }
  };

  // suggestion text from sync components
  const suggestions: string[] = [];
  if (sync) {
    const components = [
      { label: "Catch timing",    score: sync.catchSync,    advice: `Catches differ by ~${sync.catchSpreadDeg.toFixed(1)}° across the crew. Match the stroke seat's catch — square earlier and aim for matching reach.` },
      { label: "Finish timing",   score: sync.finishSync,   advice: `Finishes differ by ~${sync.finishSpreadDeg.toFixed(1)}°. Tap-down together and release at the same handle position.` },
      { label: "Stroke rate",     score: sync.rateSync,     advice: `Stroke rates differ by ~${sync.rateSpread.toFixed(1)} spm. Lock onto stroke seat's rhythm — slide recovery, not the drive, is usually what's off.` },
      { label: "Symmetry",        score: sync.symmetrySync, advice: `Handle/blade balance differs by ~${sync.symmetrySpread.toFixed(1)}% between rowers. Check rigger heights and equal pressure between hands.` },
    ];
    components.sort((a, b) => a.score - b.score);
    for (const c of components.slice(0, 2)) {
      if (c.score < 80) suggestions.push(`${c.label}: ${c.advice}`);
    }
    if (suggestions.length === 0) suggestions.push("Everything is well-aligned — keep doing what you're doing.");
  }

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <Button variant="ghost" size="sm" onClick={onBack} className="mb-2">
            <ChevronLeft className="h-4 w-4 mr-1" /> Back to team rows
          </Button>
          <h2 className="text-lg font-semibold">{detail.crew.name}</h2>
          <p className="text-sm text-muted-foreground">
            {detail.crew.rowDate || new Date(detail.crew.createdAt).toLocaleDateString()}
            {detail.crew.boatClass && ` · ${detail.crew.boatClass}`}
            {detail.crew.notes && ` · ${detail.crew.notes}`}
          </p>
        </div>
        {isOrganizer && (
          <Button size="sm" variant="outline" className="text-destructive" onClick={doDelete}>
            <Trash2 className="h-4 w-4 mr-1.5" /> Delete
          </Button>
        )}
      </div>

      {/* Members + link status */}
      <Card>
        <CardHeader className="pb-3"><CardTitle className="text-base">Members</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {detail.members.map(m => {
            const user = detail.users.find(u => u.clerkUserId === m.userId);
            const session = detail.sessions.find(s => s.id === m.sessionId);
            const isMe = m.userId === myUserId;
            return (
              <div key={m.id} className="flex items-center gap-3 flex-wrap p-2 rounded-md border border-border bg-card/40">
                <div className="flex-1 min-w-[160px]">
                  <p className="text-sm font-medium">
                    {user?.displayName || m.userId.slice(0, 8)}
                    {isMe && <span className="text-xs text-primary ml-1.5">(you)</span>}
                    {m.userId === detail.crew.createdBy && <span className="text-xs text-muted-foreground ml-1.5">· organizer</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    Seat {m.seat} · {m.side} · <span className={
                      m.status === "joined" ? "text-green-600 dark:text-green-400"
                      : m.status === "declined" ? "text-red-500"
                      : "text-orange-500"
                    }>{statusLabel(m.status)}</span>
                    {session && ` · ${session.fileName.replace(/\.[^/.]+$/, "")} (${formatDuration(session.summary.duration)})`}
                  </p>
                </div>
                {isMe && m.status === "invited" && (
                  <div className="flex gap-1.5">
                    <select value={acceptSessionByMember[m.id] ?? ""}
                      onChange={e => setAcceptSessionByMember(p => ({ ...p, [m.id]: e.target.value }))}
                      className="text-xs border border-border rounded-md px-2 py-1 bg-background">
                      <option value="">— pick your session —</option>
                      {mySessions.map(s => (
                        <option key={s.id} value={s.id}>{s.fileName.replace(/\.[^/.]+$/, "")}</option>
                      ))}
                    </select>
                    <Button size="sm" disabled={busy}
                      onClick={() => void doRespond(true, acceptSessionByMember[m.id] || undefined)}>
                      <Check className="h-3 w-3 mr-1" /> Accept
                    </Button>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => doRespond(false)}>
                      Decline
                    </Button>
                  </div>
                )}
                {isMe && m.status === "joined" && (
                  <select value={m.sessionId ?? ""} disabled={busy}
                    onChange={e => doLinkSession(e.target.value || null)}
                    className="text-xs border border-border rounded-md px-2 py-1 bg-background">
                    <option value="">— link a session —</option>
                    {mySessions.map(s => (
                      <option key={s.id} value={s.id}>{s.fileName.replace(/\.[^/.]+$/, "")}</option>
                    ))}
                  </select>
                )}
                {isOrganizer && !isMe && (
                  <Button size="icon" variant="ghost" className="h-7 w-7 text-muted-foreground hover:text-destructive"
                    onClick={() => doRemove(m.userId)} disabled={busy}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                )}
              </div>
            );
          })}

          {isOrganizer && teamInfo && (
            <InviteRow
              teamInfo={teamInfo}
              myUserId={myUserId}
              existingUserIds={new Set(detail.members.map(m => m.userId))}
              onInvite={doInvite}
              busy={busy}
            />
          )}
        </CardContent>
      </Card>

      {/* Sync analysis (only with 2+ joined members with series) */}
      {memberWithSeries.length < 2 ? (
        <Card><CardContent className="p-6 text-sm text-muted-foreground text-center">
          {memberWithSeries.length === 0
            ? "Comparison appears once at least two members have linked a saved session with charts."
            : "Need at least one more team-mate to link their session before the comparison appears."}
        </CardContent></Card>
      ) : (
        <>
          {/* Sync score */}
          {sync && (
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-base flex items-center gap-2">
                  <TrendingUp className="h-4 w-4 text-primary" /> Crew Sync Score
                </CardTitle>
                <CardDescription>
                  Composite of stroke-rate, catch, finish, and symmetry alignment across {memberWithSeries.length} rowers, sampled every 5 seconds.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-baseline gap-3 flex-wrap">
                  <span className={`text-4xl font-bold ${syncBand(sync.overall).color}`}>{sync.overall.toFixed(0)}</span>
                  <span className="text-sm text-muted-foreground">/ 100 — <span className={syncBand(sync.overall).color}>{syncBand(sync.overall).label}</span></span>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                  {[
                    { label: "Catch timing",  score: sync.catchSync,    sub: `±${sync.catchSpreadDeg.toFixed(1)}°` },
                    { label: "Finish timing", score: sync.finishSync,   sub: `±${sync.finishSpreadDeg.toFixed(1)}°` },
                    { label: "Stroke rate",   score: sync.rateSync,     sub: `±${sync.rateSpread.toFixed(1)} spm` },
                    { label: "Symmetry",      score: sync.symmetrySync, sub: `±${sync.symmetrySpread.toFixed(1)}%` },
                  ].map(c => (
                    <div key={c.label} className="rounded-lg border border-border bg-card/40 p-3">
                      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{c.label}</p>
                      <p className={`text-xl font-bold mt-1 ${syncBand(c.score).color}`}>{c.score.toFixed(0)}</p>
                      <p className="text-xs text-muted-foreground mt-0.5">{c.sub} avg spread</p>
                    </div>
                  ))}
                </div>
                {suggestions.length > 0 && (
                  <div className="rounded-lg border border-primary/30 bg-primary/5 p-3 space-y-1.5">
                    <p className="text-xs font-semibold uppercase tracking-wide text-primary flex items-center gap-1">
                      <AlertCircle className="h-3.5 w-3.5" /> How to improve
                    </p>
                    {suggestions.map((s, i) => (
                      <p key={i} className="text-xs text-foreground leading-snug">• {s}</p>
                    ))}
                  </div>
                )}
                <p className="text-[11px] text-muted-foreground leading-snug">
                  Note: any metric based on the distance between the boat accelerometer and each oar sensor (e.g. handle-height proxies, lateral force)
                  will naturally differ between seats — sync is computed from per-rower trends, not raw accelerometer magnitudes.
                </p>
              </CardContent>
            </Card>
          )}

          {/* Per-member KPIs */}
          <Card>
            <CardHeader className="pb-3"><CardTitle className="text-base flex items-center gap-2"><Activity className="h-4 w-4" /> Per-Rower KPIs</CardTitle></CardHeader>
            <CardContent>
              <div className="overflow-auto">
                <table className="w-full text-sm">
                  <thead className="text-xs text-muted-foreground uppercase tracking-wide">
                    <tr className="border-b">
                      <th className="text-left py-2 pr-3 font-medium">Rower</th>
                      <th className="text-right py-2 px-2 font-medium">Avg rate</th>
                      <th className="text-right py-2 px-2 font-medium">Avg catch</th>
                      <th className="text-right py-2 px-2 font-medium">Avg finish</th>
                      <th className="text-right py-2 px-2 font-medium">Symmetry</th>
                      <th className="text-right py-2 pl-2 font-medium">Force trend</th>
                    </tr>
                  </thead>
                  <tbody>
                    {memberWithSeries.map((m, idx) => {
                      const spm = m.series.spm ?? [];
                      const ang = m.series.angles ?? [];
                      const sym = m.series.symmetry ?? [];
                      const force = m.series.force ?? [];
                      const avgRate = spm.length ? mean(spm.map(p => p.spm)) : 0;
                      const avgCatch = ang.filter(p => p.catch !== undefined).length
                        ? mean(ang.filter(p => p.catch !== undefined).map(p => p.catch!)) : null;
                      const avgFinish = ang.filter(p => p.finish !== undefined).length
                        ? mean(ang.filter(p => p.finish !== undefined).map(p => p.finish!)) : null;
                      const avgSym = sym.length ? mean(sym.map(p => p.symmetry)) : 0;
                      const fTrend = force.length >= 6
                        ? ((mean(force.slice(-Math.floor(force.length / 4)).map(p => p.force))
                          - mean(force.slice(0, Math.floor(force.length / 4)).map(p => p.force)))
                          / Math.max(1, mean(force.map(p => p.force)))) * 100
                        : 0;
                      const color = CHART_PALETTE[idx % CHART_PALETTE.length];
                      return (
                        <tr key={m.member.id} className="border-b border-border/50">
                          <td className="py-2 pr-3">
                            <span className="inline-block w-2.5 h-2.5 rounded-full mr-2 align-middle" style={{ background: color }} />
                            {m.name}
                          </td>
                          <td className="py-2 px-2 text-right">{avgRate.toFixed(1)} spm</td>
                          <td className="py-2 px-2 text-right">{avgCatch !== null ? `${avgCatch.toFixed(1)}°` : "—"}</td>
                          <td className="py-2 px-2 text-right">{avgFinish !== null ? `${avgFinish.toFixed(1)}°` : "—"}</td>
                          <td className="py-2 px-2 text-right">{avgSym.toFixed(1)}%</td>
                          <td className="py-2 pl-2 text-right">{fTrend > 0 ? "+" : ""}{fTrend.toFixed(1)}%</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>

          {/* Overlay charts */}
          {[
            { title: "Stroke Rate Overlay", desc: "Each line = one rower's stroke rate over time. Bunched lines = tight rate sync.", data: spmOverlay, unit: "spm" },
            { title: "Catch Angle Overlay", desc: "Catch angles per stroke. Tightly grouped lines = matching catches.", data: catchOverlay, unit: "°" },
            { title: "Finish Angle Overlay", desc: "Finish angles per stroke. Tightly grouped lines = matching releases.", data: finishOverlay, unit: "°" },
          ].map(chart => (
            <Card key={chart.title}>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">{chart.title}</CardTitle>
                <CardDescription>{chart.desc}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="h-[260px] w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart data={chart.data} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="hsl(var(--border))" />
                      <XAxis dataKey="time" type="number" domain={[0, maxT]} tickFormatter={v => formatDuration(Number(v))}
                        tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" />
                      <YAxis tick={{ fontSize: 11 }} stroke="hsl(var(--muted-foreground))" unit={chart.unit} />
                      <Tooltip contentStyle={{ borderRadius: 8, border: "1px solid hsl(var(--border))", fontSize: 11 }}
                        labelFormatter={v => `Time: ${formatDuration(Number(v))}`} />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      {memberWithSeries.map((m, idx) => (
                        <Line key={m.member.id} type="monotone" dataKey={m.name} stroke={CHART_PALETTE[idx % CHART_PALETTE.length]}
                          strokeWidth={1.75} dot={false} isAnimationActive={false} connectNulls />
                      ))}
                    </ComposedChart>
                  </ResponsiveContainer>
                </div>
              </CardContent>
            </Card>
          ))}
        </>
      )}
    </div>
  );
}

// ─── Invite-row inline form ──────────────────────────────────────────────────

function InviteRow({
  teamInfo, myUserId, existingUserIds, onInvite, busy,
}: {
  teamInfo: ApiTeamInfo;
  myUserId: string;
  existingUserIds: Set<string>;
  onInvite: (userId: string, seat: number, side: string) => void;
  busy: boolean;
}) {
  const candidates = teamInfo.members.filter(m => m.clerkUserId !== myUserId && !existingUserIds.has(m.clerkUserId));
  const [userId, setUserId] = useState("");
  const [seat, setSeat] = useState(1);
  const [side, setSide] = useState("sculling");
  if (candidates.length === 0) return null;
  return (
    <div className="flex items-center gap-2 flex-wrap pt-2 border-t border-border/50 mt-2">
      <Link2 className="h-3.5 w-3.5 text-muted-foreground" />
      <span className="text-xs text-muted-foreground">Invite from team:</span>
      <select value={userId} onChange={e => setUserId(e.target.value)} className="text-xs border border-border rounded-md px-2 py-1 bg-background">
        <option value="">— pick member —</option>
        {candidates.map(m => <option key={m.clerkUserId} value={m.clerkUserId}>{m.displayName || m.clerkUserId.slice(0, 8)}</option>)}
      </select>
      <input type="number" min={1} max={8} value={seat} onChange={e => setSeat(Number(e.target.value))}
        className="w-14 text-xs border border-border rounded px-2 py-1 bg-background" placeholder="seat" />
      <select value={side} onChange={e => setSide(e.target.value)} className="text-xs border border-border rounded px-1.5 py-1 bg-background">
        <option value="sculling">sculling</option>
        <option value="port">port</option>
        <option value="starboard">starboard</option>
      </select>
      <Button size="sm" disabled={busy || !userId} onClick={() => { onInvite(userId, seat, side); setUserId(""); }}>
        Invite
      </Button>
    </div>
  );
}
