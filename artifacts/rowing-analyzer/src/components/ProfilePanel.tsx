import { useEffect, useRef, useState } from "react";
import { Loader2, CheckCircle, Plus, Trash2, User as UserIcon, Sparkles, Users as UsersIcon, Lock, Crown, Camera, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  getRowerProfile, updateRowerProfile,
  addRowerTeamHistory, removeRowerTeamHistory,
  updateMe,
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
// Note: onTeamRoleChanged is kept for API stability but no longer used here —
// per-team roles are now assigned by the head coach from the Team tab.

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div>
      <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide block mb-1">{label}</label>
      {children}
      {hint && <p className="text-[11px] text-muted-foreground mt-1">{hint}</p>}
    </div>
  );
}

export default function ProfilePanel({ accountUser, onAccountUpdate, allTeams }: Props) {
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

  // Convert stored cm → display string for the active unit.
  function heightToDisplay(cm: number | null | undefined, unit: "cm" | "m" | "in"): string {
    if (cm == null) return "";
    return unit === "cm" ? String(Math.round(cm))
      : unit === "m"   ? (cm / 100).toFixed(2)
      :                  (cm / 2.54).toFixed(1);    // in
  }

  // Local draft string for the height input. We don't re-derive from profile.height
  // on every keystroke — otherwise typing "68" in inches mode would snap to "6.0"
  // after the first digit and then append "8" as ".08" → "6.1" (controlled-input bug).
  // Instead the draft is the source of truth while editing; we only commit to
  // profile.height when the draft parses to a finite number, and we reset the
  // draft when the unit changes or the field loses focus.
  const [heightDraft, setHeightDraft] = useState<string>("");
  const [heightFocused, setHeightFocused] = useState(false);
  useEffect(() => {
    // Sync the draft from the canonical value whenever the unit flips or the
    // profile loads, but only if the user isn't actively typing.
    if (!heightFocused) setHeightDraft(heightToDisplay(profile?.height ?? null, heightUnit));
  }, [profile?.height, heightUnit, heightFocused]);

  function setHeightFromInput(raw: string) {
    setHeightDraft(raw);
    if (raw.trim() === "") { upd({ height: null }); return; }
    // Allow trailing "." or "-" mid-typing without committing nonsense.
    if (raw === "." || raw === "-" || raw.endsWith(".")) return;
    const v = Number(raw);
    if (!Number.isFinite(v)) return;
    const cm = heightUnit === "cm" ? v : heightUnit === "m" ? v * 100 : v * 2.54;
    // height_cm is an INTEGER column in Postgres — round to whole cm to avoid
    // silent floor on save and round-tripping drift.
    upd({ height: Math.round(cm) });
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
        avatarUrl:       profile.avatarUrl,
        tagline:         profile.tagline,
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

        <AvatarEditor
          avatarUrl={profile.avatarUrl}
          tagline={profile.tagline}
          displayName={displayName}
          onAvatarChange={url => upd({ avatarUrl: url })}
          onTaglineChange={t => upd({ tagline: t })}
          onError={setError}
        />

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
                value={heightDraft}
                onChange={e => setHeightFromInput(e.target.value)}
                onFocus={() => setHeightFocused(true)}
                onBlur={() => {
                  setHeightFocused(false);
                  // Reformat to the canonical representation when the user is done.
                  setHeightDraft(heightToDisplay(profile?.height ?? null, heightUnit));
                }}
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
          <Field label="Account role" hint="Just for display on your profile card. Your role on each team is set by that team's head coach (see below).">
            <div className="flex gap-2">
              {(["rower", "coach"] as const).map(r => (
                <button key={r} onClick={() => setRole(r)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                    role === r ? "bg-sky-500 text-white border-sky-500" : "bg-background hover:border-sky-400"
                  }`}>{r === "coach" ? "Coach" : "Athlete"}</button>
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

      {/* ── Per-team roles (read-only) ──────────────────────────── */}
      <div className="rounded-xl border bg-card p-4 shadow-sm space-y-3">
        <div>
          <h3 className="text-sm font-semibold flex items-center gap-2"><UsersIcon className="h-4 w-4 text-primary" /> Role on each of your teams</h3>
          <p className="text-[11px] text-muted-foreground mt-0.5">Your role on each team is set by that team's <span className="font-medium">head coach</span>. If you need a different role, ask them — or transfer / create your own team to be in charge.</p>
        </div>
        {allTeams.length === 0 ? (
          <p className="text-xs text-muted-foreground py-2">You're not on any teams yet. Head to the Team tab to create or join one.</p>
        ) : (
          <ul className="space-y-2">
            {allTeams.map(({ team, myRole }) => {
              const iAmHead = team.createdBy === accountUser.clerkUserId;
              return (
                <li key={team.id} className="flex items-center gap-3 rounded-lg border bg-background px-3 py-2">
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-semibold truncate">{team.name}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {iAmHead ? "You're the head coach of this team" : `Currently ${myRole === "coach" ? "coaching" : "an athlete on"} this team`}
                      {accountUser.teamId === team.id && <span className="ml-1.5 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-600 border border-sky-500/30">active</span>}
                    </p>
                  </div>
                  {iAmHead ? (
                    <span className="text-[11px] px-2 py-1 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/40 font-semibold inline-flex items-center gap-1">
                      <Crown className="h-3 w-3" /> Head coach
                    </span>
                  ) : (
                    <span className="text-[11px] px-2 py-1 rounded-md bg-muted text-muted-foreground font-medium inline-flex items-center gap-1">
                      <Lock className="h-3 w-3" /> {myRole === "coach" ? "Coach" : "Athlete"}
                    </span>
                  )}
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

// ── Avatar + tagline editor ────────────────────────────────────────────────
function AvatarEditor({
  avatarUrl, tagline, displayName,
  onAvatarChange, onTaglineChange, onError,
}: {
  avatarUrl: string;
  tagline: string;
  displayName: string;
  onAvatarChange: (url: string) => void;
  onTaglineChange: (t: string) => void;
  onError: (msg: string | null) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);

  async function handleFile(f: File) {
    onError(null);
    if (!f.type.startsWith("image/")) { onError("Please choose an image file."); return; }
    if (f.size > 10 * 1024 * 1024)    { onError("Image too large — keep it under 10MB."); return; }
    setBusy(true);
    try {
      const dataUrl = await resizeImage(f, 256, 0.85);
      if (dataUrl.length > 200_000) {
        // Try harder — drop quality
        const smaller = await resizeImage(f, 200, 0.7);
        onAvatarChange(smaller);
      } else {
        onAvatarChange(dataUrl);
      }
    } catch (e) {
      onError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const initials = (displayName || "?").trim().split(/\s+/).map(s => s[0]).join("").slice(0, 2).toUpperCase();

  return (
    <div className="flex items-start gap-4">
      <div className="shrink-0 flex flex-col items-center gap-1.5">
        <div className="relative">
          {avatarUrl
            ? <img src={avatarUrl} alt="Profile" className="h-24 w-24 rounded-full object-cover border bg-muted" />
            : <div className="h-24 w-24 rounded-full border bg-muted flex items-center justify-center text-2xl font-semibold text-muted-foreground">{initials}</div>}
          {busy && <div className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center"><Loader2 className="h-5 w-5 animate-spin text-white" /></div>}
        </div>
        <div className="flex gap-1">
          <Button type="button" size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => fileRef.current?.click()} disabled={busy}>
            <Camera className="h-3 w-3 mr-1" /> {avatarUrl ? "Change" : "Upload"}
          </Button>
          {avatarUrl && (
            <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs text-muted-foreground" onClick={() => onAvatarChange("")} disabled={busy}>
              <X className="h-3 w-3" />
            </Button>
          )}
        </div>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ""; }}
        />
      </div>

      <div className="flex-1 min-w-0">
        <label className="text-xs font-semibold text-muted-foreground uppercase tracking-wide block mb-1">Tagline</label>
        <input
          value={tagline}
          onChange={e => onTaglineChange(e.target.value.slice(0, 80))}
          maxLength={80}
          placeholder="e.g. CEO of House Cat Rowing"
          className="w-full text-sm border rounded-lg px-3 py-1.5 bg-background"
        />
        <p className="text-[11px] text-muted-foreground mt-1">Shown under your photo on your profile and to teammates. Up to 80 characters.</p>
      </div>
    </div>
  );
}

/** Resize an image File to a square `max`-px canvas (cover crop) and return a JPEG data URL. */
function resizeImage(file: File, max: number, quality: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const side = Math.min(img.naturalWidth, img.naturalHeight);
      const sx = (img.naturalWidth  - side) / 2;
      const sy = (img.naturalHeight - side) / 2;
      const canvas = document.createElement("canvas");
      canvas.width = max; canvas.height = max;
      const ctx = canvas.getContext("2d");
      if (!ctx) { reject(new Error("Canvas not supported")); return; }
      ctx.drawImage(img, sx, sy, side, side, 0, 0, max, max);
      resolve(canvas.toDataURL("image/jpeg", quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Couldn't read image.")); };
    img.src = url;
  });
}
