import { useEffect, useState } from "react";
import { Loader2, CheckCircle, Plus, Trash2, User as UserIcon, Sparkles, Users as UsersIcon, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  getRowerProfile, updateRowerProfile,
  addRowerTeamHistory, removeRowerTeamHistory,
  updateMe, setMyTeamRole,
  type ApiRowerProfile, type ApiRowerTeamHistory, type ApiUser, type ApiTeamSummary,
} from "@/lib/api";

const EXPERIENCE = ["none", "beginner", "intermediate", "advanced", "elite"] as const;
const SIDES = [
  { value: "port",      label: "Port (rower's right)"   },
  { value: "starboard", label: "Starboard (rower's left)" },
  { value: "either",    label: "Either / both" },
  { value: "n/a",       label: "Sculling only" },
] as const;
const SEX_OPTIONS = [
  { value: "",                  label: "—" },
  { value: "female",            label: "Female" },
  { value: "male",              label: "Male" },
  { value: "nonbinary",         label: "Non-binary" },
  { value: "intersex",          label: "Intersex" },
  { value: "other",             label: "Other" },
  { value: "prefer-not-to-say", label: "Prefer not to say" },
] as const;
const DISCIPLINES = [
  { value: "sweep",    label: "Sweep" },
  { value: "scull",    label: "Sculling" },
  { value: "both",     label: "Both sweep & scull" },
  { value: "coxswain", label: "Coxswain" },
  { value: "coach",    label: "Coach" },
] as const;
const HISTORY_ROLES = ["rower", "coxswain", "coach"] as const;

interface Props {
  accountUser: ApiUser;
  onAccountUpdate: (u: Partial<ApiUser>) => void;
  allTeams: ApiTeamSummary[];
  onTeamRoleChanged: () => void;
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div>
      <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide block mb-1">{label}</label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground mt-1">{hint}</p>}
    </div>
  );
}

export default function ProfilePanel({ accountUser, onAccountUpdate, allTeams, onTeamRoleChanged }: Props) {
  const [teamRolePending, setTeamRolePending] = useState<string | null>(null);
  const [teamRoleError, setTeamRoleError]     = useState<string | null>(null);

  async function changeTeamRole(teamId: string, role: "rower" | "coach") {
    setTeamRolePending(teamId);
    setTeamRoleError(null);
    try {
      await setMyTeamRole(teamId, role);
      onTeamRoleChanged();
    } catch (e) {
      setTeamRoleError((e as Error).message);
    } finally {
      setTeamRolePending(null);
    }
  }

  const [loading, setLoading]   = useState(true);
  const [saving, setSaving]     = useState(false);
  const [error, setError]       = useState<string | null>(null);
  const [profile, setProfile]   = useState<ApiRowerProfile | null>(null);
  const [history, setHistory]   = useState<ApiRowerTeamHistory[]>([]);
  const [displayName, setDisplayName] = useState(accountUser.displayName);
  const [role, setRole] = useState(accountUser.role);
  const [savedFlash, setSavedFlash] = useState(false);

  const [draft, setDraft] = useState({ teamName: "", startYear: "", endYear: "", role: "rower", notes: "" });
  const [adding, setAdding] = useState(false);
  const [heightUnit, setHeightUnit] = useState<"cm" | "m" | "in">(() => {
    const saved = typeof window !== "undefined" ? localStorage.getItem("heightUnit") : null;
    return saved === "m" || saved === "in" ? saved : "cm";
  });
  useEffect(() => { localStorage.setItem("heightUnit", heightUnit); }, [heightUnit]);

  // profile.height is always stored in centimetres. Convert for the active unit.
  const heightDisplay = profile?.height == null
    ? ""
    : heightUnit === "cm" ? String(Math.round(profile.height))
    : heightUnit === "m"  ? (profile.height / 100).toFixed(2)
    : (profile.height / 2.54).toFixed(1);          // in
  function setHeightFromInput(raw: string) {
    if (raw === "") { upd({ height: null }); return; }
    const v = Number(raw);
    if (!Number.isFinite(v)) return;
    const cm = heightUnit === "cm" ? v : heightUnit === "m" ? v * 100 : v * 2.54;
    upd({ height: Math.round(cm * 10) / 10 });
  }

  useEffect(() => {
    let alive = true;
    getRowerProfile()
      .then(b => { if (alive) { setProfile(b.profile); setHistory(b.history); } })
      .catch(e => { if (alive) setError((e as Error).message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  useEffect(() => { setDisplayName(accountUser.displayName); setRole(accountUser.role); }, [accountUser.displayName, accountUser.role]);

  const upd = (p: Partial<ApiRowerProfile>) => setProfile(prev => prev ? { ...prev, ...p } : prev);

  async function saveAll() {
    if (!profile) return;
    setSaving(true);
    setError(null);
    try {
      // Account-level fields (name + rower/coach role)
      if (displayName !== accountUser.displayName || role !== accountUser.role) {
        const updated = await updateMe({ displayName: displayName.trim(), role });
        onAccountUpdate({ displayName: updated.displayName, role: updated.role });
      }
      // Profile-level fields
      const saved = await updateRowerProfile({
        sweepExperience: profile.sweepExperience,
        scullExperience: profile.scullExperience,
        sidePreference:  profile.sidePreference,
        yearsRowing:     profile.yearsRowing,
        height:          profile.height,
        weight:          profile.weight,
        bio:             profile.bio,
        age:             profile.age,
        pronouns:        profile.pronouns,
        discipline:      profile.discipline,
        sex:             profile.sex,
      });
      setProfile(saved);
      setSavedFlash(true);
      setTimeout(() => setSavedFlash(false), 1800);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function addTeam() {
    if (!draft.teamName.trim()) return;
    setAdding(true);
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

  async function removeTeam(id: string) {
    try {
      await removeRowerTeamHistory(id);
      setHistory(h => h.filter(e => e.id !== id));
    } catch (e) {
      setError((e as Error).message);
    }
  }

  if (loading || !profile) {
    return <div className="flex items-center gap-2 text-muted-foreground py-12 justify-center"><Loader2 className="h-4 w-4 animate-spin" /> Loading profile…</div>;
  }

  return (
    <div className="space-y-4 max-w-4xl">
      <div>
        <h2 className="text-xl font-bold flex items-center gap-2"><UserIcon className="h-5 w-5 text-primary" /> My profile</h2>
        <p className="text-sm text-muted-foreground">This information is visible to other people on your teams. Other accounts can't see your stats or workouts unless you share them.</p>
      </div>

      {error && <div className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-900/20 dark:border-red-800 text-red-700 dark:text-red-300 px-3 py-2 text-sm">{error}</div>}

      {/* ── Identity ────────────────────────────────────────────── */}
      <div className="rounded-xl border bg-card p-4 shadow-sm space-y-3">
        <h3 className="text-sm font-semibold flex items-center gap-2"><UserIcon className="h-4 w-4 text-primary" /> About you</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Display name">
            <input value={displayName} onChange={e => setDisplayName(e.target.value)}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background" placeholder="Your name" />
          </Field>
          <Field label="Pronouns" hint="e.g. she/her, he/him, they/them">
            <input value={profile.pronouns} onChange={e => upd({ pronouns: e.target.value })}
              maxLength={40}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background" placeholder="she/her" />
          </Field>
          <Field label="Age">
            <input type="number" min={0} max={120}
              value={profile.age ?? ""}
              onChange={e => upd({ age: e.target.value ? Number(e.target.value) : null })}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background" placeholder="—" />
          </Field>
          <Field label="Years rowing">
            <input type="number" min={0} max={80}
              value={profile.yearsRowing ?? ""}
              onChange={e => upd({ yearsRowing: e.target.value ? Number(e.target.value) : null })}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background" placeholder="—" />
          </Field>
        </div>
      </div>

      {/* ── Private (only you can see) ──────────────────────────── */}
      <div className="rounded-xl border border-amber-300/60 dark:border-amber-700/50 bg-amber-50/40 dark:bg-amber-900/10 p-4 shadow-sm space-y-3">
        <div>
          <h3 className="text-sm font-semibold flex items-center gap-2"><Lock className="h-4 w-4 text-amber-600 dark:text-amber-400" /> Private information</h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">Only you can see these fields. Teammates and coaches never receive them from the server.</p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <Field label="Sex">
            <select value={profile.sex} onChange={e => upd({ sex: e.target.value })}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background">
              {SEX_OPTIONS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </Field>
          <Field label={`Height (${heightUnit})`}>
            <div className="flex gap-1.5">
              <input
                type="number"
                min={0}
                max={heightUnit === "cm" ? 250 : heightUnit === "m" ? 2.5 : 100}
                step={heightUnit === "cm" ? 1 : heightUnit === "m" ? 0.01 : 0.1}
                value={heightDisplay}
                onChange={e => setHeightFromInput(e.target.value)}
                className="flex-1 min-w-0 text-sm border rounded-lg px-3 py-1.5 bg-background"
                placeholder="—" />
              <select
                value={heightUnit}
                onChange={e => setHeightUnit(e.target.value as "cm" | "m" | "in")}
                className="text-xs border rounded-lg px-1.5 bg-background"
                aria-label="Height unit">
                <option value="cm">cm</option>
                <option value="m">m</option>
                <option value="in">in</option>
              </select>
            </div>
          </Field>
          <Field label="Weight (kg)">
            <input type="number" min={0} max={250}
              value={profile.weight ?? ""}
              onChange={e => upd({ weight: e.target.value ? Number(e.target.value) : null })}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background" placeholder="—" />
          </Field>
        </div>
      </div>

      {/* ── Rowing role & discipline ────────────────────────────── */}
      <div className="rounded-xl border bg-card p-4 shadow-sm space-y-3">
        <h3 className="text-sm font-semibold flex items-center gap-2"><Sparkles className="h-4 w-4 text-primary" /> Role & discipline</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Default role" hint="Used when you join a new team. Set a per-team role below to override.">
            <div className="flex gap-2">
              {(["rower", "coach"] as const).map(r => (
                <button key={r} onClick={() => setRole(r)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                    role === r ? "bg-sky-500 text-white border-sky-500" : "bg-background hover:border-sky-400"
                  }`}>{r === "coach" ? "Coach" : "Rower"}</button>
              ))}
            </div>
          </Field>
          <Field label="Primary discipline">
            <select value={profile.discipline} onChange={e => upd({ discipline: e.target.value })}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background">
              {DISCIPLINES.map(d => <option key={d.value} value={d.value}>{d.label}</option>)}
            </select>
          </Field>
          <Field label="Sweep experience">
            <select value={profile.sweepExperience} onChange={e => upd({ sweepExperience: e.target.value })}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background capitalize">
              {EXPERIENCE.map(x => <option key={x} value={x}>{x}</option>)}
            </select>
          </Field>
          <Field label="Sculling experience">
            <select value={profile.scullExperience} onChange={e => upd({ scullExperience: e.target.value })}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background capitalize">
              {EXPERIENCE.map(x => <option key={x} value={x}>{x}</option>)}
            </select>
          </Field>
          <Field label="Sweep side preference">
            <select value={profile.sidePreference} onChange={e => upd({ sidePreference: e.target.value })}
              className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background">
              {SIDES.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </Field>
        </div>
      </div>

      {/* ── Per-team roles ──────────────────────────────────────── */}
      <div className="rounded-xl border bg-card p-4 shadow-sm space-y-3">
        <div>
          <h3 className="text-sm font-semibold flex items-center gap-2"><UsersIcon className="h-4 w-4 text-primary" /> Role on each of your teams</h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">You can be a rower on one team and a coach on another. Coaches see every workout shared with that team and can drill into per-rower stats.</p>
        </div>
        {teamRoleError && <div className="rounded-lg border border-red-300 bg-red-50 dark:bg-red-900/20 dark:border-red-800 text-red-700 dark:text-red-300 px-3 py-2 text-xs">{teamRoleError}</div>}
        {allTeams.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">You're not on any teams yet. Head to the Team tab to create or join one.</p>
        ) : (
          <ul className="space-y-2">
            {allTeams.map(({ team, myRole }) => {
              const busy = teamRolePending === team.id;
              return (
                <li key={team.id} className="flex items-center gap-3 rounded-lg border bg-background px-3 py-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold truncate">{team.name}</p>
                    <p className="text-[11px] text-muted-foreground">
                      Currently {myRole === "coach" ? "coaching" : "rowing for"} this team
                      {accountUser.teamId === team.id && <span className="ml-1.5 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-600 border border-sky-500/30">active</span>}
                    </p>
                  </div>
                  <div className="inline-flex rounded-lg border bg-muted p-0.5 text-xs">
                    {(["rower", "coach"] as const).map(r => (
                      <button key={r}
                        onClick={() => myRole !== r && !busy && changeTeamRole(team.id, r)}
                        disabled={busy || myRole === r}
                        className={`px-2.5 py-1 rounded-md font-semibold transition-colors ${
                          myRole === r
                            ? "bg-background shadow-sm text-foreground"
                            : "text-muted-foreground hover:text-foreground disabled:opacity-50"
                        }`}>
                        {r === "coach" ? "Coach" : "Rower"}
                      </button>
                    ))}
                  </div>
                  {busy && <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />}
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {/* ── Bio ────────────────────────────────────────────────── */}
      <div className="rounded-xl border bg-card p-4 shadow-sm space-y-2">
        <h3 className="text-sm font-semibold">Bio</h3>
        <textarea value={profile.bio} onChange={e => upd({ bio: e.target.value.slice(0, 1000) })}
          rows={4} placeholder="Tell your team-mates a bit about yourself — clubs, goals, anything you want them to know."
          className="w-full text-sm border rounded-lg px-3 py-2 bg-background resize-y" />
        <p className="text-[11px] text-muted-foreground text-right">{profile.bio.length}/1000</p>
      </div>

      {/* ── Save bar ──────────────────────────────────────────── */}
      <div className="sticky bottom-3 z-10">
        <div className="flex items-center justify-between gap-2 rounded-xl border bg-card/95 backdrop-blur px-3 py-2 shadow-md">
          <span className={`text-xs ${savedFlash ? "text-green-600 dark:text-green-400" : "text-muted-foreground"}`}>
            {savedFlash ? "Saved — visible to your teammates" : "Changes save when you click Save"}
          </span>
          <Button onClick={saveAll} disabled={saving} className="bg-sky-500 hover:bg-sky-600 text-white">
            {saving ? <><Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> Saving…</> : <><CheckCircle className="h-4 w-4 mr-1.5" /> Save profile</>}
          </Button>
        </div>
      </div>

      {/* ── Team history ──────────────────────────────────────── */}
      <div className="rounded-xl border bg-card p-4 shadow-sm space-y-3">
        <h3 className="text-sm font-semibold flex items-center gap-2"><UsersIcon className="h-4 w-4 text-primary" /> Team affiliations & rowing history</h3>
        {history.length === 0 ? (
          <p className="text-xs text-muted-foreground">No teams or clubs listed yet — add any past or current programs below.</p>
        ) : (
          <ul className="space-y-1.5">
            {history.map(h => (
              <li key={h.id} className="flex items-center gap-2 rounded-lg border bg-background px-3 py-2 text-sm">
                <div className="flex-1 min-w-0">
                  <p className="font-medium truncate">{h.teamName}
                    <span className="ml-2 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-muted text-muted-foreground">{h.role}</span>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {h.startYear ?? "?"}–{h.endYear ?? "present"}
                    {h.notes && <span className="ml-2 italic">{h.notes}</span>}
                  </p>
                </div>
                <Button variant="ghost" size="sm" onClick={() => removeTeam(h.id)} className="text-red-500 hover:text-red-600">
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </li>
            ))}
          </ul>
        )}

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 pt-2 border-t">
          <input value={draft.teamName} onChange={e => setDraft(d => ({ ...d, teamName: e.target.value }))}
            placeholder="Team / club name" className="col-span-2 text-sm border rounded-lg px-3 py-1.5 bg-background" />
          <input type="number" placeholder="Start year" value={draft.startYear}
            onChange={e => setDraft(d => ({ ...d, startYear: e.target.value }))}
            className="text-sm border rounded-lg px-3 py-1.5 bg-background" />
          <input type="number" placeholder="End year" value={draft.endYear}
            onChange={e => setDraft(d => ({ ...d, endYear: e.target.value }))}
            className="text-sm border rounded-lg px-3 py-1.5 bg-background" />
          <select value={draft.role} onChange={e => setDraft(d => ({ ...d, role: e.target.value }))}
            className="text-sm border rounded-lg px-3 py-1.5 bg-background capitalize">
            {HISTORY_ROLES.map(r => <option key={r} value={r}>{r}</option>)}
          </select>
          <input value={draft.notes} onChange={e => setDraft(d => ({ ...d, notes: e.target.value }))}
            placeholder="Notes (optional)" className="col-span-4 text-sm border rounded-lg px-3 py-1.5 bg-background" />
          <Button onClick={addTeam} disabled={adding || !draft.teamName.trim()} size="sm" className="bg-primary text-primary-foreground">
            {adding ? <Loader2 className="h-4 w-4 animate-spin" /> : <><Plus className="h-4 w-4 mr-1" /> Add</>}
          </Button>
        </div>
      </div>
    </div>
  );
}
