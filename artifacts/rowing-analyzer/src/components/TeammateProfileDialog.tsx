import { useEffect, useState } from "react";
import { X, Loader2, User as UserIcon, Users as UsersIcon, Sparkles, Crown, ShieldCheck } from "lucide-react";
import { getPublicRowerProfile, type ApiPublicProfile } from "@/lib/api";

interface Props { userId: string; onClose: () => void }

function Row({ label, value }: { label: string; value: string | number | null | undefined }) {
  if (value === null || value === undefined || value === "") return null;
  return (
    <div className="flex gap-3 text-sm">
      <span className="w-28 text-muted-foreground shrink-0">{label}</span>
      <span className="font-medium text-foreground">{String(value)}</span>
    </div>
  );
}

const DISCIPLINE_LABEL: Record<string, string> = {
  sweep: "Sweep", scull: "Sculling", both: "Sweep & sculling", coxswain: "Coxswain", coach: "Coach",
};
const SIDE_LABEL: Record<string, string> = {
  port: "Port", starboard: "Starboard", either: "Either", "n/a": "Sculling only",
};

export default function TeammateProfileDialog({ userId, onClose }: Props) {
  const [data, setData] = useState<ApiPublicProfile | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    getPublicRowerProfile(userId)
      .then(d => { if (alive) setData(d); })
      .catch(e => { if (alive) setError((e as Error).message); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [userId]);

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-card border rounded-xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between p-4 border-b">
          <h3 className="font-semibold flex items-center gap-2"><UserIcon className="h-4 w-4 text-primary" /> Teammate profile</h3>
          <button onClick={onClose} className="text-muted-foreground hover:text-foreground"><X className="h-4 w-4" /></button>
        </div>

        <div className="p-4 space-y-4">
          {loading && <div className="flex items-center gap-2 text-muted-foreground py-6 justify-center"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>}
          {error && <p className="text-sm text-red-600 dark:text-red-400">{error}</p>}

          {data && (
            <>
              <div className="flex items-start gap-3">
                {data.profile.avatarUrl
                  ? <img src={data.profile.avatarUrl} alt="" className="h-16 w-16 rounded-full object-cover border shrink-0" />
                  : <div className="h-16 w-16 rounded-full border bg-muted flex items-center justify-center text-lg font-semibold text-muted-foreground shrink-0">
                      {(data.account.displayName || "?").trim().split(/\s+/).map(s => s[0]).join("").slice(0, 2).toUpperCase()}
                    </div>}
                <div className="min-w-0 flex-1">
                  <p className="text-lg font-bold flex items-center gap-2">
                    {data.account.displayName || "Unnamed rower"}
                    {data.account.isCreator && data.account.creatorBadgeVisible && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-medium px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-300">
                        <Sparkles className="h-3 w-3" /> Creator of app
                      </span>
                    )}
                  </p>
                  {data.profile.tagline && <p className="text-xs font-medium text-foreground/80 italic">{data.profile.tagline}</p>}
                  {data.profile.pronouns && <p className="text-xs text-muted-foreground">{data.profile.pronouns}</p>}
                  <span className={`mt-1 inline-block text-[11px] px-2 py-0.5 rounded-full font-medium ${
                    data.account.role === "coach"
                      ? "bg-purple-100 dark:bg-purple-900/30 text-purple-700 dark:text-purple-300"
                      : "bg-sky-100 dark:bg-sky-900/30 text-sky-700 dark:text-sky-300"
                  }`}>{data.account.role === "coach" ? "Coach" : "Athlete"}</span>
                </div>
              </div>

              <div className="rounded-lg border bg-muted/30 p-3 space-y-1">
                <Row label="Discipline"     value={DISCIPLINE_LABEL[data.profile.discipline] ?? data.profile.discipline} />
                <Row label="Sweep level"    value={data.profile.sweepExperience} />
                <Row label="Sculling level" value={data.profile.scullExperience} />
                <Row label="Side"           value={SIDE_LABEL[data.profile.sidePreference] ?? data.profile.sidePreference} />
                <Row label="Years rowing"   value={data.profile.yearsRowing ?? null} />
                <Row label="Age"            value={data.profile.age ?? null} />
              </div>

              {data.profile.bio && (
                <div>
                  <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">Bio</p>
                  <p className="text-sm whitespace-pre-wrap">{data.profile.bio}</p>
                </div>
              )}

              {/* Verified current memberships — pulled from team_members on the server,
                  not user-entered, so they can be trusted as official identity. */}
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1 flex items-center gap-1.5">
                  <ShieldCheck className="h-3 w-3 text-emerald-600" /> Verified team memberships
                </p>
                {data.memberships.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">Not currently a member of any team.</p>
                ) : (
                  <ul className="space-y-1">
                    {data.memberships.map(m => (
                      <li key={m.teamId} className="flex items-center gap-2 text-sm border rounded-lg bg-background px-3 py-1.5">
                        <span className="font-medium flex-1 truncate">{m.teamName}</span>
                        {m.isHeadCoach ? (
                          <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/40">
                            <Crown className="h-2.5 w-2.5" /> Head coach
                          </span>
                        ) : m.role === "coach" ? (
                          <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-700 dark:text-purple-300 border border-purple-500/30">
                            Coach
                          </span>
                        ) : (
                          <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-500/30">
                            Athlete
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-1 text-[10px] text-muted-foreground italic flex items-center gap-1">
                  <ShieldCheck className="h-2.5 w-2.5 text-emerald-600" /> Verified by House Cat Rowing — assigned by each team's head coach.
                </p>
              </div>

              {/* Self-reported rowing history (clubs / past teams). Distinguished
                  from the verified list above so viewers know it's user-entered. */}
              <div>
                <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1 flex items-center gap-1.5"><UsersIcon className="h-3 w-3" /> Rowing history (self-reported)</p>
                {data.history.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">No history listed.</p>
                ) : (
                  <ul className="space-y-1">
                    {data.history.map(h => (
                      <li key={h.id} className="text-sm border rounded-lg bg-background px-3 py-1.5">
                        <span className="font-medium">{h.teamName}</span>
                        <span className="ml-2 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-muted text-muted-foreground">{h.role}</span>
                        <span className="ml-2 text-xs text-muted-foreground">{h.startYear ?? "?"}–{h.endYear ?? "present"}</span>
                        {h.notes && <p className="text-xs text-muted-foreground italic mt-0.5">{h.notes}</p>}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
