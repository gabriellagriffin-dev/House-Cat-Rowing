import { useEffect, useMemo, useState } from "react";
import { Users, Crown, ChevronDown, ChevronRight, Loader2, UserCircle2, Activity, Lock } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  getPublicRowerProfile,
  type ApiTeamSummary, type ApiSession, type ApiPublicProfile,
} from "@/lib/api";

interface Props {
  myUserId: string;
  allTeams: ApiTeamSummary[];
  teamSessions: ApiSession[];
  formatDuration: (s: number) => string;
}

const DISCIPLINE_LABEL: Record<string, string> = {
  sweep: "Sweep", scull: "Sculling", both: "Sweep & sculling", coxswain: "Coxswain", coach: "Coach",
};
const SIDE_LABEL: Record<string, string> = {
  port: "Port", starboard: "Starboard", either: "Either", "n/a": "Sculling only",
};

export default function CoachPanel({ myUserId, allTeams, teamSessions, formatDuration }: Props) {
  // Teams where I have the "coach" per-team role (head coach is always a coach).
  const ownedTeams = useMemo(
    () => allTeams.filter(t => t.myRole === "coach" || t.team.createdBy === myUserId),
    [allTeams, myUserId],
  );

  // Sessions shared with any team grouped by user
  const sessionsByUser = useMemo(() => {
    const m = new Map<string, ApiSession[]>();
    for (const s of teamSessions) {
      const arr = m.get(s.userId) ?? [];
      arr.push(s);
      m.set(s.userId, arr);
    }
    return m;
  }, [teamSessions]);

  if (ownedTeams.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 gap-3 text-center max-w-md mx-auto">
        <Crown className="h-10 w-10 text-muted-foreground/40" />
        <p className="font-semibold">No teams to coach</p>
        <p className="text-sm text-muted-foreground">
          This tab shows the public profile of every member on teams where you're a coach. Either create your own team
          (you'll automatically be the head coach) or ask a head coach to promote you to "coach" on their team.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6 max-w-4xl">
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Crown className="h-5 w-5 text-amber-500" /> Coach view
        </h2>
        <p className="text-sm text-muted-foreground">
          Members of the teams you head-coach, with the information they've chosen to share publicly. Private details
          (height, weight, sex) are never shown here.
        </p>
      </div>

      {ownedTeams.map(({ team, members }) => (
        <Card key={team.id}>
          <CardHeader className="pb-2">
            <CardTitle className="text-base flex items-center gap-2">
              <Users className="h-4 w-4 text-sky-500" /> {team.name}
              <span className="text-[10px] uppercase tracking-wide font-bold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/40 flex items-center gap-0.5">
                <Crown className="h-2.5 w-2.5" /> You're head coach
              </span>
            </CardTitle>
            <CardDescription>
              {members.length} member{members.length !== 1 ? "s" : ""}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            {members.map(m => (
              <MemberRow
                key={m.clerkUserId}
                userId={m.clerkUserId}
                displayName={m.displayName || "(unnamed)"}
                perTeamRole={m.role}
                isHead={m.clerkUserId === team.createdBy}
                isMe={m.clerkUserId === myUserId}
                sessions={sessionsByUser.get(m.clerkUserId) ?? []}
                formatDuration={formatDuration}
              />
            ))}
          </CardContent>
        </Card>
      ))}

      <p className="text-[11px] text-muted-foreground flex items-center gap-1.5">
        <Lock className="h-3 w-3" />
        Coaches only see information members have made public. Private fields (height, weight, sex) and any data members
        haven't filled in stay hidden.
      </p>
    </div>
  );
}

function MemberRow({
  userId, displayName, perTeamRole, isHead, isMe, sessions, formatDuration,
}: {
  userId: string;
  displayName: string;
  perTeamRole: string;
  isHead: boolean;
  isMe: boolean;
  sessions: ApiSession[];
  formatDuration: (s: number) => string;
}) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ApiPublicProfile | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || data || loading) return;
    setLoading(true);
    getPublicRowerProfile(userId)
      .then(setData)
      .catch(e => setError((e as Error).message))
      .finally(() => setLoading(false));
  }, [open, data, loading, userId]);

  const totalSec = sessions.reduce((a, s) => a + (s.summary?.duration ?? 0), 0);

  return (
    <div className="rounded-lg border bg-background">
      <button
        onClick={() => setOpen(o => !o)}
        className="w-full flex items-center gap-3 px-3 py-2 text-left hover:bg-muted/40 rounded-lg">
        {open ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
        {data?.profile.avatarUrl
          ? <img src={data.profile.avatarUrl} alt="" className="h-8 w-8 rounded-full object-cover border shrink-0" />
          : <UserCircle2 className="h-8 w-8 text-muted-foreground shrink-0" />}
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold truncate flex items-center gap-1.5">
            {displayName}
            {isHead && <Crown className="h-3 w-3 text-amber-500" />}
            {isMe && <span className="text-[10px] font-normal text-muted-foreground">(you)</span>}
          </p>
          {data?.profile.tagline && <p className="text-[11px] italic text-muted-foreground truncate">{data.profile.tagline}</p>}
          <p className="text-[11px] text-muted-foreground flex items-center gap-2">
            <span className="capitalize">{isHead ? "Head coach" : perTeamRole}</span>
            <span>·</span>
            <span className="flex items-center gap-1"><Activity className="h-3 w-3" /> {sessions.length} shared workout{sessions.length === 1 ? "" : "s"}{sessions.length > 0 && ` · ${formatDuration(totalSec)} total`}</span>
          </p>
        </div>
      </button>

      {open && (
        <div className="border-t px-3 py-3 space-y-3 bg-muted/20">
          {loading && <div className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> Loading public profile…</div>}
          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

          {data && (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5 text-xs">
                <Row label="Discipline"     value={DISCIPLINE_LABEL[data.profile.discipline] ?? data.profile.discipline} />
                <Row label="Sweep level"    value={data.profile.sweepExperience} />
                <Row label="Sculling level" value={data.profile.scullExperience} />
                <Row label="Side"           value={SIDE_LABEL[data.profile.sidePreference] ?? data.profile.sidePreference} />
                <Row label="Years rowing"   value={data.profile.yearsRowing} />
                <Row label="Age"            value={data.profile.age} />
                <Row label="Pronouns"       value={data.profile.pronouns} />
              </div>

              {data.profile.bio && (
                <div>
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide mb-1">Bio</p>
                  <p className="text-xs whitespace-pre-wrap">{data.profile.bio}</p>
                </div>
              )}

              <div>
                <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide mb-1">Teams & clubs</p>
                {data.history.length === 0 ? (
                  <p className="text-xs text-muted-foreground italic">Not shared.</p>
                ) : (
                  <ul className="space-y-1">
                    {data.history.map(h => (
                      <li key={h.id} className="text-xs border rounded-md bg-background px-2 py-1">
                        <span className="font-medium">{h.teamName}</span>
                        <span className="ml-1.5 text-[9px] uppercase tracking-wide px-1 py-0.5 rounded bg-muted text-muted-foreground">{h.role}</span>
                        <span className="ml-1.5 text-muted-foreground">{h.startYear ?? "?"}–{h.endYear ?? "present"}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              {sessions.length > 0 && (
                <div>
                  <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide mb-1">Shared workouts</p>
                  <ul className="space-y-1 max-h-48 overflow-y-auto">
                    {sessions.slice().sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? "")).map(s => (
                      <li key={s.id} className="text-xs border rounded-md bg-background px-2 py-1 flex items-center justify-between gap-2">
                        <span className="truncate">{s.fileName || "(untitled)"}</span>
                        <span className="text-muted-foreground shrink-0">
                          {s.summary?.strokeCount ?? 0} strokes · {formatDuration(s.summary?.duration ?? 0)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string | number | null | undefined }) {
  if (value === null || value === undefined || value === "") {
    return (
      <div className="flex gap-1.5">
        <span className="text-muted-foreground shrink-0">{label}</span>
        <span className="text-muted-foreground/50 italic">not shared</span>
      </div>
    );
  }
  return (
    <div className="flex gap-1.5">
      <span className="text-muted-foreground shrink-0">{label}</span>
      <span className="font-medium text-foreground truncate">{String(value)}</span>
    </div>
  );
}
