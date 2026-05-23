import { useEffect, useState } from "react";
import { X, Plus, Trash2, CheckCircle, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  getRowerProfile, updateRowerProfile,
  addRowerTeamHistory, removeRowerTeamHistory,
  type ApiRowerProfile, type ApiRowerTeamHistory,
} from "@/lib/api";

const EXPERIENCE = ["none", "beginner", "intermediate", "advanced", "elite"] as const;
const SIDES = [
  { value: "port",      label: "Port (rower's right)"   },
  { value: "starboard", label: "Starboard (rower's left)" },
  { value: "either",    label: "Either / both" },
  { value: "n/a",       label: "Sculling only" },
] as const;
const HISTORY_ROLES = ["rower", "coxswain", "coach"] as const;

interface Props { onClose: () => void }

export default function RowerProfileDialog({ onClose }: Props) {
  const [loading, setLoading]   = useState(true);
  const [saving, setSaving]     = useState(false);
  const [error, setError]       = useState<string | null>(null);
  const [profile, setProfile]   = useState<ApiRowerProfile | null>(null);
  const [history, setHistory]   = useState<ApiRowerTeamHistory[]>([]);
  const [savedFlash, setSavedFlash] = useState(false);

  // New team-entry draft
  const [draft, setDraft] = useState<{ teamName: string; startYear: string; endYear: string; role: string; notes: string }>({
    teamName: "", startYear: "", endYear: "", role: "rower", notes: "",
  });
  const [adding, setAdding] = useState(false);

  useEffect(() => {
    let alive = true;
    getRowerProfile()
      .then(b => { if (alive) { setProfile(b.profile); setHistory(b.history); } })
      .catch(e => { if (alive) setError((e as Error).message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  const update = (patch: Partial<ApiRowerProfile>) => setProfile(p => p ? { ...p, ...patch } : p);

  async function save() {
    if (!profile) return;
    setSaving(true);
    setError(null);
    try {
      const updated = await updateRowerProfile({
        sweepExperience: profile.sweepExperience,
        scullExperience: profile.scullExperience,
        sidePreference:  profile.sidePreference,
        yearsRowing:     profile.yearsRowing,
        height:          profile.height,
        weight:          profile.weight,
        bio:             profile.bio,
      });
      setProfile(updated);
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1600);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function addEntry() {
    if (!draft.teamName.trim()) return;
    setAdding(true);
    setError(null);
    try {
      const created = await addRowerTeamHistory({
        teamName: draft.teamName.trim(),
        startYear: draft.startYear ? Number(draft.startYear) : null,
        endYear:   draft.endYear   ? Number(draft.endYear)   : null,
        role:      draft.role,
        notes:     draft.notes.trim(),
      });
      setHistory(h => [...h, created].sort((a, b) => (a.startYear ?? 0) - (b.startYear ?? 0)));
      setDraft({ teamName: "", startYear: "", endYear: "", role: "rower", notes: "" });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setAdding(false);
    }
  }

  async function removeEntry(id: string) {
    try {
      await removeRowerTeamHistory(id);
      setHistory(h => h.filter(e => e.id !== id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const sweepOnly = profile?.sidePreference !== "n/a";

  return (
    <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-sm flex items-start sm:items-center justify-center p-4 overflow-y-auto" onClick={onClose}>
      <div onClick={e => e.stopPropagation()}
        className="bg-card border border-border rounded-2xl shadow-xl max-w-2xl w-full my-4 max-h-[90vh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-border sticky top-0 bg-card z-10">
          <div>
            <h2 className="text-base font-semibold text-foreground">Rower profile</h2>
            <p className="text-xs text-muted-foreground">Your rowing background, preferences, and team history.</p>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-muted/60 text-muted-foreground">
            <X className="h-4 w-4" />
          </button>
        </div>

        {loading ? (
          <div className="p-10 flex items-center justify-center text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin mr-2" /> Loading…
          </div>
        ) : !profile ? (
          <div className="p-6 text-sm text-destructive">{error ?? "Failed to load profile."}</div>
        ) : (
          <div className="p-5 space-y-6">
            {error && <div className="text-xs text-destructive bg-destructive/10 border border-destructive/20 rounded-md px-3 py-2">{error}</div>}

            {/* Experience */}
            <section className="space-y-3">
              <p className="text-xs uppercase tracking-wide text-muted-foreground font-medium">Experience</p>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="text-xs font-medium text-foreground block mb-1.5">Sweep</label>
                  <div className="flex flex-wrap gap-1.5">
                    {EXPERIENCE.map(lvl => (
                      <button key={lvl}
                        onClick={() => update({ sweepExperience: lvl })}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border capitalize transition-colors ${
                          profile.sweepExperience === lvl
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-background border-border text-foreground hover:border-primary/60"
                        }`}>
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="text-xs font-medium text-foreground block mb-1.5">Sculling</label>
                  <div className="flex flex-wrap gap-1.5">
                    {EXPERIENCE.map(lvl => (
                      <button key={lvl}
                        onClick={() => update({ scullExperience: lvl })}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border capitalize transition-colors ${
                          profile.scullExperience === lvl
                            ? "bg-primary text-primary-foreground border-primary"
                            : "bg-background border-border text-foreground hover:border-primary/60"
                        }`}>
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div>
                <label className="text-xs font-medium text-foreground block mb-1.5">
                  Side preference {sweepOnly && <span className="text-muted-foreground font-normal">(sweep)</span>}
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {SIDES.map(s => (
                    <button key={s.value}
                      onClick={() => update({ sidePreference: s.value })}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold border transition-colors ${
                        profile.sidePreference === s.value
                          ? s.value === "port"      ? "bg-red-500 text-white border-red-500"
                          : s.value === "starboard" ? "bg-green-600 text-white border-green-600"
                          : "bg-primary text-primary-foreground border-primary"
                          : "bg-background border-border text-foreground hover:border-primary/60"
                      }`}>
                      {s.label}
                    </button>
                  ))}
                </div>
                <p className="text-[11px] text-muted-foreground mt-1">
                  Choose "Sculling only" if you don't sweep — the side preference doesn't apply.
                </p>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <NumField label="Years rowing" value={profile.yearsRowing} onChange={v => update({ yearsRowing: v })} max={80} />
                <NumField label="Height (cm)"  value={profile.height}      onChange={v => update({ height: v })}      max={250} />
                <NumField label="Weight (kg)"  value={profile.weight}      onChange={v => update({ weight: v })}      max={200} />
              </div>

              <div>
                <label className="text-xs font-medium text-foreground block mb-1">Bio / notes</label>
                <textarea
                  rows={3}
                  value={profile.bio}
                  onChange={e => update({ bio: e.target.value.slice(0, 1000) })}
                  placeholder="Anything else — goals, injuries, favourite events…"
                  className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none" />
              </div>

              <div className="flex items-center gap-2">
                <Button size="sm" onClick={save} disabled={saving}>
                  {saving ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <CheckCircle className="h-3.5 w-3.5 mr-1.5" />}
                  {saving ? "Saving…" : "Save preferences"}
                </Button>
                {savedFlash && <span className="text-xs text-green-600 dark:text-green-400">Saved.</span>}
              </div>
            </section>

            {/* Team history */}
            <section className="space-y-3 border-t border-border pt-5">
              <div className="flex items-baseline justify-between">
                <p className="text-xs uppercase tracking-wide text-muted-foreground font-medium">Teams you've rowed for</p>
                <span className="text-[11px] text-muted-foreground">{history.length} {history.length === 1 ? "entry" : "entries"}</span>
              </div>

              {history.length === 0 ? (
                <p className="text-xs text-muted-foreground italic">No teams added yet. Add a past or current club, school, or programme below.</p>
              ) : (
                <ul className="space-y-1.5">
                  {history.map(h => (
                    <li key={h.id} className="flex items-start gap-3 px-3 py-2 bg-muted/40 border border-border/60 rounded-lg">
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-foreground truncate">{h.teamName}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {h.role !== "rower" && <span className="capitalize mr-1.5 px-1.5 py-0.5 rounded bg-background border border-border">{h.role}</span>}
                          {formatYears(h.startYear, h.endYear)}
                          {h.notes && <span> · {h.notes}</span>}
                        </p>
                      </div>
                      <button onClick={() => removeEntry(h.id)}
                        className="p-1.5 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              {/* Add row */}
              <div className="space-y-2 border border-dashed border-border rounded-lg p-3">
                <input
                  placeholder="Team / club / school name"
                  value={draft.teamName}
                  onChange={e => setDraft(d => ({ ...d, teamName: e.target.value }))}
                  className="w-full text-sm border border-border rounded-md px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40" />
                <div className="flex flex-wrap items-center gap-2">
                  <YearInput placeholder="From" value={draft.startYear} onChange={v => setDraft(d => ({ ...d, startYear: v }))} />
                  <span className="text-muted-foreground text-xs">→</span>
                  <YearInput placeholder="To (blank = present)" value={draft.endYear} onChange={v => setDraft(d => ({ ...d, endYear: v }))} />
                  <select
                    value={draft.role}
                    onChange={e => setDraft(d => ({ ...d, role: e.target.value }))}
                    className="text-xs border border-border rounded-md px-2 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40">
                    {HISTORY_ROLES.map(r => <option key={r} value={r} className="capitalize">{r}</option>)}
                  </select>
                </div>
                <input
                  placeholder="Notes (e.g. varsity 8, lightweight, 2019 IRA…)"
                  value={draft.notes}
                  onChange={e => setDraft(d => ({ ...d, notes: e.target.value }))}
                  className="w-full text-xs border border-border rounded-md px-3 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40" />
                <Button size="sm" onClick={addEntry} disabled={adding || !draft.teamName.trim()}>
                  {adding ? <Loader2 className="h-3.5 w-3.5 animate-spin mr-1.5" /> : <Plus className="h-3.5 w-3.5 mr-1.5" />}
                  Add team
                </Button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

function NumField({ label, value, onChange, max }: { label: string; value: number | null; onChange: (v: number | null) => void; max: number }) {
  return (
    <div>
      <label className="text-xs font-medium text-foreground block mb-1">{label}</label>
      <input
        type="number"
        min={0}
        max={max}
        value={value ?? ""}
        onChange={e => {
          const t = e.target.value.trim();
          if (t === "") { onChange(null); return; }
          const n = Number(t);
          if (Number.isFinite(n) && n >= 0 && n <= max) onChange(Math.round(n));
        }}
        className="w-full text-sm border border-border rounded-md px-2.5 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40" />
    </div>
  );
}

function YearInput({ placeholder, value, onChange }: { placeholder: string; value: string; onChange: (v: string) => void }) {
  return (
    <input
      type="number"
      placeholder={placeholder}
      min={1900}
      max={2100}
      value={value}
      onChange={e => onChange(e.target.value)}
      className="w-32 text-xs border border-border rounded-md px-2 py-1.5 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40" />
  );
}

function formatYears(start: number | null, end: number | null): string {
  if (start == null && end == null) return "—";
  if (start != null && end == null) return `${start} – present`;
  if (start == null && end != null) return `until ${end}`;
  return `${start} – ${end}`;
}
