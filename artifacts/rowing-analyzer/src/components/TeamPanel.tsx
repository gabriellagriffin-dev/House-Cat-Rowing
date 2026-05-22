import { useState } from "react";
import { Users, Plus, LogIn, Copy, LogOut, Shield } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import {
  ApiTeamInfo, ApiSession,
  createTeam, joinTeam, leaveTeam,
} from "@/lib/api";

interface TeamPanelProps {
  teamInfo: ApiTeamInfo | null;
  teamSessions: ApiSession[];
  userRole: string;
  onTeamChanged: () => void;
  formatDuration: (s: number) => string;
}

export default function TeamPanel({ teamInfo, teamSessions, userRole, onTeamChanged, formatDuration }: TeamPanelProps) {
  const [mode, setMode] = useState<"idle" | "create" | "join">("idle");
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);

  async function handleCreate() {
    if (!name.trim()) return;
    setBusy(true); setError("");
    try { await createTeam(name.trim()); onTeamChanged(); setMode("idle"); setName(""); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Failed"); }
    finally { setBusy(false); }
  }

  async function handleJoin() {
    if (!code.trim()) return;
    setBusy(true); setError("");
    try { await joinTeam(code.trim()); onTeamChanged(); setMode("idle"); setCode(""); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Invalid code"); }
    finally { setBusy(false); }
  }

  async function handleLeave() {
    if (!confirm("Leave team?")) return;
    setBusy(true);
    try { await leaveTeam(); onTeamChanged(); }
    finally { setBusy(false); }
  }

  function copyInvite() {
    if (!teamInfo) return;
    navigator.clipboard.writeText(teamInfo.team.inviteCode);
    setCopied(true); setTimeout(() => setCopied(false), 2000);
  }

  if (!teamInfo) {
    return (
      <div className="max-w-xl mx-auto space-y-4">
        <div className="text-center py-12 space-y-3">
          <div className="h-14 w-14 bg-sky-50 dark:bg-sky-900/20 rounded-full flex items-center justify-center mx-auto">
            <Users className="h-7 w-7 text-sky-500" />
          </div>
          <h2 className="font-semibold text-lg">Join or create a team</h2>
          <p className="text-sm text-muted-foreground">Teams let coaches see shared sessions from all rowers in the group.</p>
        </div>

        {mode === "idle" && (
          <div className="flex flex-col sm:flex-row gap-3 justify-center">
            <Button className="bg-sky-500 hover:bg-sky-600 text-white" onClick={() => setMode("create")}>
              <Plus className="h-4 w-4 mr-2" /> Create team
            </Button>
            <Button variant="outline" onClick={() => setMode("join")}>
              <LogIn className="h-4 w-4 mr-2" /> Join with code
            </Button>
          </div>
        )}

        {mode === "create" && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Create a team</CardTitle>
              <CardDescription>You'll get an invite code to share with your rowers.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <input
                autoFocus
                value={name}
                onChange={e => setName(e.target.value)}
                placeholder="Team name"
                className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-sky-500/40"
                onKeyDown={e => e.key === "Enter" && handleCreate()}
              />
              {error && <p className="text-xs text-red-500">{error}</p>}
              <div className="flex gap-2">
                <Button className="flex-1 bg-sky-500 hover:bg-sky-600 text-white" onClick={handleCreate} disabled={busy || !name.trim()}>
                  {busy ? "Creating…" : "Create"}
                </Button>
                <Button variant="outline" onClick={() => { setMode("idle"); setError(""); }}>Cancel</Button>
              </div>
            </CardContent>
          </Card>
        )}

        {mode === "join" && (
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Join a team</CardTitle>
              <CardDescription>Enter the 6-character invite code from your coach.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              <input
                autoFocus
                value={code}
                onChange={e => setCode(e.target.value.toUpperCase())}
                placeholder="XXXXXX"
                maxLength={6}
                className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background text-foreground uppercase tracking-widest font-mono focus:outline-none focus:ring-2 focus:ring-sky-500/40"
                onKeyDown={e => e.key === "Enter" && handleJoin()}
              />
              {error && <p className="text-xs text-red-500">{error}</p>}
              <div className="flex gap-2">
                <Button className="flex-1 bg-sky-500 hover:bg-sky-600 text-white" onClick={handleJoin} disabled={busy || code.length !== 6}>
                  {busy ? "Joining…" : "Join"}
                </Button>
                <Button variant="outline" onClick={() => { setMode("idle"); setError(""); }}>Cancel</Button>
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    );
  }

  const { team, members } = teamInfo;
  const isCoach = userRole === "coach";

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Team card */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-base flex items-center gap-2">
                <Users className="h-4 w-4 text-sky-500" /> {team.name}
              </CardTitle>
              <CardDescription>{members.length} member{members.length !== 1 ? "s" : ""}</CardDescription>
            </div>
            <Button variant="ghost" size="sm" onClick={handleLeave} disabled={busy} className="text-muted-foreground hover:text-red-500">
              <LogOut className="h-4 w-4 mr-1" /> Leave
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Invite code */}
          <div className="flex items-center gap-3 bg-muted/40 rounded-lg px-4 py-3">
            <div className="flex-1">
              <p className="text-xs text-muted-foreground font-medium mb-0.5">Invite code</p>
              <p className="font-mono font-bold text-lg tracking-widest text-sky-600">{team.inviteCode}</p>
            </div>
            <Button variant="outline" size="sm" onClick={copyInvite}>
              <Copy className="h-3.5 w-3.5 mr-1" /> {copied ? "Copied!" : "Copy"}
            </Button>
          </div>

          {/* Members */}
          <div>
            <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2">Members</p>
            <div className="space-y-1">
              {members.map(m => (
                <div key={m.clerkUserId} className="flex items-center gap-3 py-1.5">
                  <div className="h-7 w-7 rounded-full bg-sky-100 dark:bg-sky-900/30 text-sky-700 dark:text-sky-300 flex items-center justify-center text-xs font-bold shrink-0">
                    {(m.displayName || "?").slice(0, 2).toUpperCase()}
                  </div>
                  <span className="text-sm flex-1 font-medium">{m.displayName || "(unnamed)"}</span>
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                    m.role === "coach"
                      ? "bg-purple-100 dark:bg-purple-900/30 text-purple-700"
                      : "bg-sky-50 dark:bg-sky-900/20 text-sky-600"
                  }`}>
                    {m.role}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Team sessions (coach only) */}
      {isCoach && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Shield className="h-4 w-4 text-purple-500" /> Shared sessions
            </CardTitle>
            <CardDescription>Sessions shared with the team by all rowers.</CardDescription>
          </CardHeader>
          <CardContent>
            {teamSessions.length === 0 ? (
              <p className="text-sm text-muted-foreground py-6 text-center">No shared sessions yet. Rowers can share sessions from the Workouts tab.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-xs text-muted-foreground uppercase tracking-wide">
                      <th className="text-left py-2 pr-4 font-medium">Session</th>
                      <th className="text-left py-2 px-3 font-medium">Rower</th>
                      <th className="text-center py-2 px-3 font-medium">Duration</th>
                      <th className="text-center py-2 px-3 font-medium">Strokes</th>
                      <th className="text-right py-2 pl-3 font-medium">Rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {teamSessions.map(s => {
                      const member = members.find(m => m.clerkUserId === s.userId);
                      return (
                        <tr key={s.id} className="border-b border-border/50">
                          <td className="py-2.5 pr-4 font-medium truncate max-w-[160px]">{s.fileName.replace(/\.[^/.]+$/, "")}</td>
                          <td className="py-2.5 px-3 text-xs text-muted-foreground">{member?.displayName || "Unknown"}</td>
                          <td className="text-center py-2.5 px-3 text-muted-foreground">{formatDuration(s.summary.duration)}</td>
                          <td className="text-center py-2.5 px-3">{s.summary.strokeCount.toLocaleString()}</td>
                          <td className="text-right py-2.5 pl-3 font-medium text-sky-600">{s.summary.avgRate.toFixed(1)} spm</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
