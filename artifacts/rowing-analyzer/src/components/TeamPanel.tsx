import { useState } from "react";
import { useEffect } from "react";
import { Users, Plus, LogIn, Copy, LogOut, Shield, CheckCircle2, Star, Crown, UserMinus, RefreshCw, List, UserCircle2, ChevronDown, ChevronRight, Waves, Search, Loader2, Mail, X, Check, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import TeammateProfileDialog from "@/components/TeammateProfileDialog";
import {
  ApiTeamInfo, ApiSession, ApiTeamSummary,
  createTeam, joinTeam, leaveSpecificTeam, setActiveTeam,
  removeTeamMember, regenerateTeamInviteCode,
  searchTeams,
  setMemberTeamRole, transferTeamOwnership,
  requestJoinTeam, cancelJoinRequest, getMyJoinRequests,
  getTeamJoinRequests, approveJoinRequest, denyJoinRequest,
  type ApiTeamSearchResult, type ApiMyJoinRequest, type ApiTeamJoinRequest,
} from "@/lib/api";

interface TeamPanelProps {
  teamInfo: ApiTeamInfo | null;
  allTeams: ApiTeamSummary[];
  teamSessions: ApiSession[];
  userRole: string;
  myUserId: string;
  onTeamChanged: () => void;
  formatDuration: (s: number) => string;
  onJumpToSync?: () => void;
}

export default function TeamPanel({
  teamInfo, allTeams, teamSessions, userRole, myUserId, onTeamChanged, formatDuration, onJumpToSync,
}: TeamPanelProps) {
  const [name, setName] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [copiedFor, setCopiedFor] = useState<string | null>(null);
  const [viewingUserId, setViewingUserId] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<ApiTeamSearchResult[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [joiningId, setJoiningId] = useState<string | null>(null);
  const [myRequests, setMyRequests] = useState<ApiMyJoinRequest[]>([]);
  const [pendingByTeam, setPendingByTeam] = useState<Record<string, ApiTeamJoinRequest[]>>({});
  const [requestActing, setRequestActing] = useState<string | null>(null);  // "teamId:userId"

  // Refresh my pending requests, and pending requests on every team I head-coach.
  useEffect(() => {
    let alive = true;
    getMyJoinRequests().then(r => { if (alive) setMyRequests(r); }).catch(() => {});
    const owned = allTeams.filter(t => t.team.createdBy === myUserId).map(t => t.team.id);
    Promise.all(owned.map(id => getTeamJoinRequests(id).then(rows => [id, rows] as const).catch(() => [id, [] as ApiTeamJoinRequest[]] as const)))
      .then(pairs => { if (alive) setPendingByTeam(Object.fromEntries(pairs)); });
    return () => { alive = false; };
  }, [allTeams, myUserId]);

  // Debounced team search
  useEffect(() => {
    const q = search.trim();
    if (q.length < 2) { setSearchResults(null); return; }
    setSearching(true);
    const t = setTimeout(() => {
      searchTeams(q)
        .then(r => setSearchResults(r))
        .catch(() => setSearchResults([]))
        .finally(() => setSearching(false));
    }, 250);
    return () => clearTimeout(t);
  }, [search]);

  async function handleChangeRole(teamId: string, targetUserId: string, role: "athlete" | "coach") {
    setBusy(true); setError("");
    try { await setMemberTeamRole(teamId, targetUserId, role); onTeamChanged(); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Could not change role"); }
    finally { setBusy(false); }
  }

  async function handleTransferOwnership(teamId: string, targetUserId: string, label: string) {
    if (!confirm(
      `Make ${label} the head coach of this team?\n\n`
      + "You'll stay on the team as a coach, but you'll lose the ability to remove members, "
      + "change roles, transfer ownership, or regenerate the invite code. This cannot be undone "
      + "unless the new head coach transfers it back."
    )) return;
    setBusy(true); setError("");
    try { await transferTeamOwnership(teamId, targetUserId); onTeamChanged(); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Could not transfer ownership"); }
    finally { setBusy(false); }
  }

  async function refreshRequests() {
    try {
      const mine = await getMyJoinRequests();
      setMyRequests(mine);
    } catch { /* non-critical */ }
    const owned = allTeams.filter(t => t.team.createdBy === myUserId).map(t => t.team.id);
    const pairs = await Promise.all(owned.map(id =>
      getTeamJoinRequests(id).then(rows => [id, rows] as const).catch(() => [id, [] as ApiTeamJoinRequest[]] as const)
    ));
    setPendingByTeam(Object.fromEntries(pairs));
  }

  async function handleRequestJoin(teamId: string) {
    setJoiningId(teamId); setError("");
    try {
      const r = await requestJoinTeam(teamId);
      if (r.status === "already-member") {
        onTeamChanged();
        setSearch(""); setSearchResults(null);
      } else {
        await refreshRequests();
        // Re-run the search so the row flips to "Requested".
        if (search.trim().length >= 2) {
          searchTeams(search.trim()).then(setSearchResults).catch(() => {});
        }
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not send request");
    } finally {
      setJoiningId(null);
    }
  }

  async function handleCancelRequest(teamId: string) {
    setJoiningId(teamId); setError("");
    try {
      await cancelJoinRequest(teamId);
      await refreshRequests();
      if (search.trim().length >= 2) {
        searchTeams(search.trim()).then(setSearchResults).catch(() => {});
      }
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not cancel request");
    } finally {
      setJoiningId(null);
    }
  }

  async function handleApproveRequest(teamId: string, targetUserId: string) {
    setRequestActing(`${teamId}:${targetUserId}`); setError("");
    try {
      await approveJoinRequest(teamId, targetUserId);
      await refreshRequests();
      onTeamChanged();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not approve request");
    } finally {
      setRequestActing(null);
    }
  }

  async function handleDenyRequest(teamId: string, targetUserId: string, label: string) {
    if (!confirm(`Deny ${label}'s request to join? They can request again later.`)) return;
    setRequestActing(`${teamId}:${targetUserId}`); setError("");
    try {
      await denyJoinRequest(teamId, targetUserId);
      await refreshRequests();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Could not deny request");
    } finally {
      setRequestActing(null);
    }
  }

  const activeTeamId = teamInfo?.team.id ?? null;

  async function handleCreate() {
    if (!name.trim()) return;
    setBusy(true); setError("");
    try { await createTeam(name.trim()); onTeamChanged(); setName(""); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Failed"); }
    finally { setBusy(false); }
  }

  async function handleJoin() {
    if (code.trim().length !== 6) return;
    setBusy(true); setError("");
    try { await joinTeam(code.trim().toUpperCase()); onTeamChanged(); setCode(""); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Invalid code"); }
    finally { setBusy(false); }
  }

  async function handleLeave(teamId: string, teamName: string) {
    if (!confirm(`Leave "${teamName}"?`)) return;
    setBusy(true);
    try { await leaveSpecificTeam(teamId); onTeamChanged(); }
    finally { setBusy(false); }
  }

  async function handleKick(teamId: string, targetId: string, label: string) {
    if (!confirm(`Remove ${label} from this team? They'll lose access to shared sessions immediately.`)) return;
    setBusy(true); setError("");
    try { await removeTeamMember(teamId, targetId); onTeamChanged(); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Could not remove member"); }
    finally { setBusy(false); }
  }

  async function handleRegenerate(teamId: string) {
    if (!confirm("Generate a new invite code? The old code will stop working immediately.")) return;
    setBusy(true); setError("");
    try { await regenerateTeamInviteCode(teamId); onTeamChanged(); }
    catch (e: unknown) { setError(e instanceof Error ? e.message : "Could not regenerate code"); }
    finally { setBusy(false); }
  }

  async function handleSetActive(teamId: string) {
    if (teamId === activeTeamId) return;
    setBusy(true);
    try { await setActiveTeam(teamId); onTeamChanged(); }
    finally { setBusy(false); }
  }

  function copyInvite(teamId: string, inviteCode: string) {
    navigator.clipboard.writeText(inviteCode);
    setCopiedFor(teamId);
    setTimeout(() => setCopiedFor(c => (c === teamId ? null : c)), 2000);
  }

  const isCoach = userRole === "coach";

  return (
    <div className="space-y-6 max-w-3xl">
      {/* Header */}
      <div>
        <h2 className="text-lg font-semibold flex items-center gap-2">
          <Users className="h-5 w-5 text-primary" /> Your teams
        </h2>
        <p className="text-sm text-muted-foreground">
          You can belong to as many teams as you like. Your <span className="font-medium text-foreground">active team</span> is
          the one new sessions and team rows are shared with by default — switch any time.
        </p>
      </div>

      {/* Teams list */}
      {allTeams.length === 0 ? (
        <Card>
          <CardContent className="p-6 text-sm text-muted-foreground text-center">
            You're not on any teams yet. Create one or join with an invite code below.
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-3">
          {allTeams.map(({ team, members }) => {
            const isActive = team.id === activeTeamId;
            const iOwn = team.createdBy === myUserId;
            return (
              <Card key={team.id} className={isActive ? "border-primary/60" : ""}>
                <CardHeader className="pb-3">
                  <div className="flex items-start justify-between gap-3 flex-wrap">
                    <div className="min-w-0">
                      <CardTitle className="text-base flex items-center gap-2 flex-wrap">
                        <Users className="h-4 w-4 text-sky-500 shrink-0" />
                        <span className="truncate">{team.name}</span>
                        {isActive && (
                          <span className="text-[10px] uppercase tracking-wide font-bold px-1.5 py-0.5 rounded bg-primary/10 text-primary border border-primary/30">
                            Active
                          </span>
                        )}
                        {iOwn && (
                          <span className="text-[10px] uppercase tracking-wide font-bold px-1.5 py-0.5 rounded bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/40 flex items-center gap-0.5">
                            <Crown className="h-2.5 w-2.5" /> Head coach
                          </span>
                        )}
                      </CardTitle>
                      <CardDescription>
                        {members.length} member{members.length !== 1 ? "s" : ""}
                      </CardDescription>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {!isActive && (
                        <Button variant="outline" size="sm" onClick={() => handleSetActive(team.id)} disabled={busy}>
                          <Star className="h-3.5 w-3.5 mr-1" /> Set active
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleLeave(team.id, team.name)}
                        disabled={busy}
                        className="text-muted-foreground hover:text-red-500">
                        <LogOut className="h-3.5 w-3.5 mr-1" /> Leave
                      </Button>
                    </div>
                  </div>
                </CardHeader>
                <CardContent className="space-y-3">
                  {/* Invite code */}
                  <div className="flex items-center gap-3 bg-muted/40 rounded-lg px-3 py-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-[10px] text-muted-foreground font-medium uppercase tracking-wide mb-0.5">Invite code</p>
                      <p className="font-mono font-bold text-base tracking-widest text-sky-600">{team.inviteCode}</p>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => copyInvite(team.id, team.inviteCode)}>
                      {copiedFor === team.id
                        ? <><CheckCircle2 className="h-3.5 w-3.5 mr-1" /> Copied</>
                        : <><Copy className="h-3.5 w-3.5 mr-1" /> Copy</>}
                    </Button>
                    {iOwn && (
                      <Button variant="ghost" size="sm" onClick={() => handleRegenerate(team.id)} disabled={busy}
                        title="Generate a new invite code (old code stops working)">
                        <RefreshCw className="h-3.5 w-3.5" />
                      </Button>
                    )}
                  </div>

                  {iOwn && (
                    <p className="text-[11px] text-muted-foreground -mt-1 flex items-center gap-1">
                      <Crown className="h-3 w-3 text-amber-500" />
                      You're the head coach — assign each member's role, transfer the head-coach seat, or remove members below.
                    </p>
                  )}

                  {/* Pending join requests — head coach only */}
                  {iOwn && (pendingByTeam[team.id]?.length ?? 0) > 0 && (
                    <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 px-3 py-2">
                      <p className="text-[10px] font-semibold text-amber-700 dark:text-amber-300 uppercase tracking-wide mb-1.5 flex items-center gap-1">
                        <Mail className="h-3 w-3" /> Pending join requests ({pendingByTeam[team.id]!.length})
                      </p>
                      <ul className="space-y-1.5">
                        {pendingByTeam[team.id]!.map(req => {
                          const acting = requestActing === `${team.id}:${req.userId}`;
                          return (
                            <li key={req.userId} className="flex items-center gap-2 text-sm bg-background border rounded-md px-2.5 py-1.5">
                              <button
                                className="flex-1 min-w-0 text-left hover:underline truncate"
                                onClick={() => setViewingUserId(req.userId)}
                                title="View profile">
                                <span className="font-medium">{req.displayName || "Unnamed rower"}</span>
                              </button>
                              <Button size="sm" variant="outline"
                                onClick={() => handleApproveRequest(team.id, req.userId)}
                                disabled={acting || busy}
                                className="h-7 px-2 text-emerald-700 dark:text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/10">
                                {acting ? <Loader2 className="h-3 w-3 animate-spin" /> : <><Check className="h-3 w-3 mr-1" /> Approve</>}
                              </Button>
                              <Button size="sm" variant="ghost"
                                onClick={() => handleDenyRequest(team.id, req.userId, req.displayName || "this rower")}
                                disabled={acting || busy}
                                className="h-7 px-2 text-muted-foreground hover:text-red-500">
                                <X className="h-3 w-3 mr-1" /> Deny
                              </Button>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  )}

                  {/* Members */}
                  <div>
                    <p className="text-[10px] font-semibold text-muted-foreground uppercase tracking-wide mb-1.5">Members</p>
                    {iOwn ? (
                      <ul className="space-y-1.5">
                        {members.map(m => {
                          const isMe = m.clerkUserId === myUserId;
                          const isHead = m.clerkUserId === team.createdBy;
                          return (
                            <li key={m.clerkUserId} className={`flex items-center gap-2 rounded-lg border px-2.5 py-1.5 ${
                              isMe ? "bg-primary/5 border-primary/30" : "bg-background border-border"
                            }`}>
                              <button
                                onClick={() => setViewingUserId(m.clerkUserId)}
                                className="flex-1 min-w-0 text-left text-sm font-medium truncate hover:underline">
                                {m.displayName || "(unnamed)"}
                                {isMe && <span className="ml-1 text-[10px] text-muted-foreground font-normal">(you)</span>}
                              </button>
                              {isHead ? (
                                <span className="text-[11px] px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/40 font-semibold inline-flex items-center gap-1">
                                  <Crown className="h-3 w-3" /> Head coach
                                </span>
                              ) : (
                                <>
                                  <select
                                    value={m.role === "coach" ? "coach" : "athlete"}
                                    onChange={e => handleChangeRole(team.id, m.clerkUserId, e.target.value as "athlete" | "coach")}
                                    disabled={busy}
                                    className="text-xs border rounded-md px-1.5 py-1 bg-background"
                                    title="Change role on this team">
                                    <option value="athlete">Athlete</option>
                                    <option value="coach">Coach</option>
                                  </select>
                                  <button
                                    onClick={() => handleTransferOwnership(team.id, m.clerkUserId, m.displayName || "this member")}
                                    disabled={busy}
                                    title="Make head coach (transfer ownership)"
                                    className="p-1 rounded hover:bg-amber-500/15 text-muted-foreground hover:text-amber-600">
                                    <Crown className="h-3.5 w-3.5" />
                                  </button>
                                  <button
                                    onClick={() => handleKick(team.id, m.clerkUserId, m.displayName || "this member")}
                                    disabled={busy}
                                    title="Remove from team"
                                    className="p-1 rounded hover:bg-red-500/15 text-muted-foreground hover:text-red-500">
                                    <UserMinus className="h-3.5 w-3.5" />
                                  </button>
                                </>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {members.map(m => {
                          const isMe = m.clerkUserId === myUserId;
                          const isHead = m.clerkUserId === team.createdBy;
                          return (
                            <span key={m.clerkUserId}
                              className={`pl-2 pr-2 py-1 rounded-md text-xs border flex items-center gap-1 transition-colors ${
                                isMe
                                  ? "bg-primary/10 border-primary/40 text-primary font-semibold"
                                  : "bg-background border-border text-foreground"
                              }`}>
                              <button
                                onClick={() => setViewingUserId(m.clerkUserId)}
                                title="View profile"
                                className="flex items-center gap-1 hover:underline cursor-pointer">
                                {m.displayName || "(unnamed)"}
                                {isHead && <Crown className="h-2.5 w-2.5 text-amber-500" />}
                                {!isHead && m.role === "coach" && <span className="text-[10px] opacity-70">coach</span>}
                                {isMe && <span className="text-[10px] opacity-70">you</span>}
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}

      {/* Add / join cards — always available */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-1.5"><Plus className="h-4 w-4 text-primary" /> Create a new team</CardTitle>
            <CardDescription className="text-xs">You'll get an invite code to share.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <input
              value={name}
              onChange={e => setName(e.target.value)}
              placeholder="Team name"
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
              onKeyDown={e => e.key === "Enter" && handleCreate()}
            />
            <Button className="w-full" size="sm" onClick={handleCreate} disabled={busy || !name.trim()}>
              {busy ? "Creating…" : "Create team"}
            </Button>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-1.5"><LogIn className="h-4 w-4 text-primary" /> Join with code</CardTitle>
            <CardDescription className="text-xs">Enter a 6-character invite code.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <input
              value={code}
              onChange={e => setCode(e.target.value.toUpperCase().slice(0, 6))}
              placeholder="XXXXXX"
              maxLength={6}
              className="w-full text-sm border border-border rounded-lg px-3 py-2 bg-background text-foreground uppercase tracking-widest font-mono focus:outline-none focus:ring-2 focus:ring-primary/40"
              onKeyDown={e => e.key === "Enter" && handleJoin()}
            />
            <Button className="w-full" size="sm" onClick={handleJoin} disabled={busy || code.trim().length !== 6}>
              {busy ? "Joining…" : "Join team"}
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Search teams */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-1.5"><Search className="h-4 w-4 text-primary" /> Search for a team</CardTitle>
          <CardDescription className="text-xs">Find any team by name and ask its head coach to let you in — no invite code needed.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <div className="relative">
            <Search className="absolute left-2.5 top-2.5 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
            <input
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Type at least 2 characters…"
              className="w-full text-sm border border-border rounded-lg pl-8 pr-3 py-2 bg-background text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40"
            />
            {searching && <Loader2 className="absolute right-2.5 top-2.5 h-3.5 w-3.5 animate-spin text-muted-foreground" />}
          </div>
          {searchResults !== null && (
            searchResults.length === 0 ? (
              <p className="text-xs text-muted-foreground py-2 text-center">No teams match "{search.trim()}".</p>
            ) : (
              <ul className="space-y-1.5">
                {searchResults.map(r => (
                  <li key={r.id} className="flex items-center gap-3 rounded-lg border bg-background px-3 py-2">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold truncate">{r.name}</p>
                      <p className="text-[11px] text-muted-foreground">{r.memberCount} member{r.memberCount === 1 ? "" : "s"}</p>
                    </div>
                    {r.alreadyMember ? (
                      <span className="text-[11px] px-2 py-1 rounded-md bg-muted text-muted-foreground font-medium inline-flex items-center gap-1">
                        <CheckCircle2 className="h-3 w-3" /> Joined
                      </span>
                    ) : r.requestPending ? (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] px-2 py-1 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/40 font-medium inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" /> Requested
                        </span>
                        <Button size="sm" variant="ghost"
                          onClick={() => handleCancelRequest(r.id)}
                          disabled={joiningId === r.id || busy}
                          title="Cancel my request">
                          {joiningId === r.id ? <Loader2 className="h-3 w-3 animate-spin" /> : <X className="h-3 w-3" />}
                        </Button>
                      </div>
                    ) : (
                      <Button size="sm" variant="outline"
                        onClick={() => handleRequestJoin(r.id)}
                        disabled={joiningId === r.id || busy}>
                        {joiningId === r.id
                          ? <><Loader2 className="h-3 w-3 mr-1 animate-spin" /> Requesting…</>
                          : <><Mail className="h-3 w-3 mr-1" /> Request to join</>}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )
          )}
        </CardContent>
      </Card>

      {/* My pending join requests */}
      {myRequests.length > 0 && (
        <Card className="border-amber-500/40">
          <CardHeader className="pb-2">
            <CardTitle className="text-sm flex items-center gap-1.5">
              <Clock className="h-4 w-4 text-amber-500" /> Your pending join requests ({myRequests.length})
            </CardTitle>
            <CardDescription className="text-xs">
              Waiting for the head coach to approve. You can cancel any request before it's reviewed.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1.5">
              {myRequests.map(r => (
                <li key={r.teamId} className="flex items-center gap-2 text-sm border rounded-lg bg-background px-3 py-1.5">
                  <span className="flex-1 truncate font-medium">{r.teamName}</span>
                  <span className="text-[11px] text-muted-foreground hidden sm:inline">
                    Sent {new Date(r.createdAt).toLocaleDateString()}
                  </span>
                  <Button size="sm" variant="ghost"
                    onClick={() => handleCancelRequest(r.teamId)}
                    disabled={joiningId === r.teamId || busy}
                    className="h-7 px-2 text-muted-foreground hover:text-red-500">
                    {joiningId === r.teamId ? <Loader2 className="h-3 w-3 animate-spin" /> : <><X className="h-3 w-3 mr-1" /> Cancel</>}
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      )}

      {error && <p className="text-xs text-red-500">{error}</p>}

      {/* Coach-only dashboard (active team) */}
      {isCoach && teamInfo && (
        <CoachDashboard
          teamInfo={teamInfo}
          teamSessions={teamSessions}
          formatDuration={formatDuration}
          onJumpToSync={onJumpToSync}
          onViewProfile={(uid) => setViewingUserId(uid)}
        />
      )}
      {viewingUserId && <TeammateProfileDialog userId={viewingUserId} onClose={() => setViewingUserId(null)} />}
    </div>
  );
}

/* ──────────────────────────────────────────────────────────────────────────
 * CoachDashboard — visible only to coaches on their active team.
 * Two views: a flat session list, and a per-rower breakdown that aggregates
 * each rower's shared workouts.  Also surfaces a callout pointing to the
 * crew-sync analysis (Team Rows sub-tab).
 * ──────────────────────────────────────────────────────────────────────── */
function CoachDashboard({
  teamInfo, teamSessions, formatDuration, onJumpToSync, onViewProfile,
}: {
  teamInfo: ApiTeamInfo;
  teamSessions: ApiSession[];
  formatDuration: (s: number) => string;
  onJumpToSync?: () => void;
  onViewProfile: (userId: string) => void;
}) {
  const [view, setView] = useState<"list" | "byRower">("byRower");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  function toggle(uid: string) {
    setExpanded(prev => {
      const next = new Set(prev);
      if (next.has(uid)) next.delete(uid); else next.add(uid);
      return next;
    });
  }

  // Group by rower (only rowers, not coaches, get aggregated cards — but coaches who shared sessions still show up)
  const byRower = new Map<string, { displayName: string; role: string; sessions: ApiSession[] }>();
  for (const m of teamInfo.members) {
    byRower.set(m.clerkUserId, { displayName: m.displayName || "(unnamed)", role: m.role, sessions: [] });
  }
  for (const s of teamSessions) {
    const entry = byRower.get(s.userId);
    if (entry) entry.sessions.push(s);
    else byRower.set(s.userId, { displayName: "Unknown", role: "rower", sessions: [s] });
  }
  // Sort: members with sessions first, by session count desc; then alpha
  const rowerEntries = Array.from(byRower.entries())
    .sort(([, a], [, b]) => {
      if (b.sessions.length !== a.sessions.length) return b.sessions.length - a.sessions.length;
      return a.displayName.localeCompare(b.displayName);
    });

  function agg(sessions: ApiSession[]) {
    if (sessions.length === 0) return { count: 0, totalDur: 0, totalStrokes: 0, avgRate: null as number | null, latest: null as string | null };
    let totalDur = 0, totalStrokes = 0, weightedRate = 0, latest = sessions[0]!.createdAt;
    for (const s of sessions) {
      totalDur += s.summary.duration;
      totalStrokes += s.summary.strokeCount;
      weightedRate += s.summary.avgRate * s.summary.duration;
      if (s.createdAt > latest) latest = s.createdAt;
    }
    return {
      count: sessions.length,
      totalDur, totalStrokes,
      avgRate: totalDur > 0 ? weightedRate / totalDur : null,
      latest,
    };
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Shield className="h-4 w-4 text-purple-500" /> Coach view
              <span className="text-xs font-normal text-muted-foreground">({teamInfo.team.name})</span>
            </CardTitle>
            <CardDescription>Workouts your rowers have shared with the team, and crew-sync analysis.</CardDescription>
          </div>
          <div className="inline-flex rounded-lg border bg-muted p-0.5 text-xs">
            <button onClick={() => setView("byRower")}
              className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition-colors ${view === "byRower" ? "bg-background shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"}`}>
              <UserCircle2 className="h-3.5 w-3.5" /> By rower
            </button>
            <button onClick={() => setView("list")}
              className={`px-2.5 py-1 rounded-md flex items-center gap-1 transition-colors ${view === "list" ? "bg-background shadow-sm font-semibold" : "text-muted-foreground hover:text-foreground"}`}>
              <List className="h-3.5 w-3.5" /> All sessions
            </button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* Crew sync callout */}
        <button
          onClick={() => onJumpToSync?.()}
          disabled={!onJumpToSync}
          className="w-full text-left rounded-lg border border-sky-300/60 dark:border-sky-700/50 bg-sky-50/50 dark:bg-sky-900/10 px-3 py-2 flex items-center gap-3 hover:bg-sky-100/70 dark:hover:bg-sky-900/20 transition-colors disabled:opacity-60 disabled:cursor-default">
          <Waves className="h-5 w-5 text-sky-600 dark:text-sky-400 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-semibold">See how well rowers sync when they rowed together</p>
            <p className="text-[11px] text-muted-foreground">Crew rows pair team-mates' linked sessions and produce a 0–100 sync score across stroke rate, catch, finish and symmetry.</p>
          </div>
          {onJumpToSync && <ChevronRight className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0" />}
        </button>

        {teamSessions.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">No shared workouts yet — rowers can share a session from the analyzer's "Share with team" toggle.</p>
        ) : view === "list" ? (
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
                {[...teamSessions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(s => {
                  const member = teamInfo.members.find(m => m.clerkUserId === s.userId);
                  return (
                    <tr key={s.id} className="border-b border-border/50">
                      <td className="py-2.5 pr-4 font-medium truncate max-w-[160px]">{s.fileName.replace(/\.[^/.]+$/, "")}</td>
                      <td className="py-2.5 px-3 text-xs">
                        <button onClick={() => onViewProfile(s.userId)} className="text-sky-600 hover:underline">
                          {member?.displayName || "Unknown"}
                        </button>
                      </td>
                      <td className="text-center py-2.5 px-3 text-muted-foreground">{formatDuration(s.summary.duration)}</td>
                      <td className="text-center py-2.5 px-3">{s.summary.strokeCount.toLocaleString()}</td>
                      <td className="text-right py-2.5 pl-3 font-medium text-sky-600">{s.summary.avgRate.toFixed(1)} spm</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="space-y-2">
            {rowerEntries.map(([uid, info]) => {
              const a = agg(info.sessions);
              const isOpen = expanded.has(uid);
              const hasNone = info.sessions.length === 0;
              return (
                <div key={uid} className="rounded-lg border bg-background">
                  <button
                    onClick={() => !hasNone && toggle(uid)}
                    disabled={hasNone}
                    className={`w-full px-3 py-2 flex items-center gap-3 ${hasNone ? "cursor-default opacity-70" : "hover:bg-muted/50"}`}>
                    {hasNone
                      ? <span className="w-4" />
                      : isOpen ? <ChevronDown className="h-4 w-4 text-muted-foreground" /> : <ChevronRight className="h-4 w-4 text-muted-foreground" />}
                    <div className="flex-1 min-w-0 text-left">
                      <p className="text-sm font-semibold flex items-center gap-2">
                        <span onClick={e => { e.stopPropagation(); onViewProfile(uid); }} className="hover:underline cursor-pointer text-sky-600">
                          {info.displayName}
                        </span>
                        {info.role === "coach" && <span className="text-[10px] px-1.5 py-0.5 rounded bg-purple-500/10 text-purple-600 border border-purple-500/30 uppercase tracking-wide">coach</span>}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {hasNone
                          ? "No shared workouts"
                          : `${a.count} workout${a.count !== 1 ? "s" : ""} · ${formatDuration(a.totalDur)} total · ${a.totalStrokes.toLocaleString()} strokes${a.avgRate !== null ? ` · ${a.avgRate.toFixed(1)} spm avg` : ""}`}
                      </p>
                    </div>
                    {!hasNone && a.latest && (
                      <span className="text-[11px] text-muted-foreground hidden sm:inline">
                        Last: {new Date(a.latest).toLocaleDateString()}
                      </span>
                    )}
                  </button>
                  {isOpen && !hasNone && (
                    <div className="border-t bg-muted/30 px-3 py-2">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="text-muted-foreground uppercase tracking-wide">
                            <th className="text-left py-1 pr-3 font-medium">Date</th>
                            <th className="text-left py-1 pr-3 font-medium">Session</th>
                            <th className="text-center py-1 px-2 font-medium">Duration</th>
                            <th className="text-center py-1 px-2 font-medium">Strokes</th>
                            <th className="text-right py-1 pl-2 font-medium">Rate</th>
                          </tr>
                        </thead>
                        <tbody>
                          {[...info.sessions].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(s => (
                            <tr key={s.id} className="border-t border-border/40">
                              <td className="py-1.5 pr-3 text-muted-foreground whitespace-nowrap">{new Date(s.createdAt).toLocaleDateString()}</td>
                              <td className="py-1.5 pr-3 truncate max-w-[180px]">{s.fileName.replace(/\.[^/.]+$/, "")}</td>
                              <td className="text-center py-1.5 px-2 text-muted-foreground">{formatDuration(s.summary.duration)}</td>
                              <td className="text-center py-1.5 px-2">{s.summary.strokeCount.toLocaleString()}</td>
                              <td className="text-right py-1.5 pl-2 font-medium text-sky-600">{s.summary.avgRate.toFixed(1)} spm</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
