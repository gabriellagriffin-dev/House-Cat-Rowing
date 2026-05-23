const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");

async function apiFetch(path: string, opts?: RequestInit) {
  const res = await fetch(`${BASE}/api${path}`, {
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(opts?.headers ?? {}) },
    ...opts,
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(body?.error ?? `API error ${res.status}`);
  }
  return res.json();
}

export interface ApiUser {
  clerkUserId: string;
  displayName: string;
  role: string;
  teamId: string | null;
  isCreator: boolean;
  creatorBadgeVisible: boolean;
}

export interface ApiTeam {
  id: string;
  name: string;
  inviteCode: string;
  createdBy: string;
}

export interface ApiTeamMember {
  clerkUserId: string;
  displayName: string;
  role: string;
  teamId: string | null;
}

export interface ApiTeamInfo {
  team: ApiTeam;
  members: ApiTeamMember[];
  me: ApiUser;
}

export interface ApiSession {
  id: string;
  userId: string;
  teamId: string | null;
  fileName: string;
  description: string;
  boatConfig: unknown;
  summary: { duration: number; strokeCount: number; avgRate: number };
  visibility: "private" | "team";
  dataPoints: number;
  createdAt: string;
}

// Users
export const getMe = (): Promise<ApiUser> => apiFetch("/users/me");
export const updateMe = (body: { displayName?: string; role?: string; creatorBadgeVisible?: boolean }): Promise<ApiUser> =>
  apiFetch("/users/me", { method: "PUT", body: JSON.stringify(body) });

// Admin (creator-only)
export interface AdminStats {
  users:    { total: number; coaches: number; rowers: number; creators: number; newLast7Days: number; latestSignupAt: string | null };
  sessions: { total: number; last24h: number; last7Days: number; sharedWithTeam: number; latestAt: string | null; avgStrokeRate: number | null; avgStrokeCount: number | null; avgDurationSec: number | null };
  teams:    { total: number };
  crewRows: { total: number };
  serverTime:    string;
  nodeVersion:   string;
  uptimeSeconds: number;
}
export const getAdminStats = (): Promise<AdminStats> => apiFetch("/admin/stats");

export interface AdminNotes { notes: string; updatedAt: string | null }
export const getAdminNotes = (): Promise<AdminNotes> => apiFetch("/admin/notes");

export const removeTeamMember = (teamId: string, userId: string): Promise<{ ok: true }> =>
  apiFetch(`/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}`, { method: "DELETE" });
export const regenerateTeamInviteCode = (teamId: string): Promise<{ id: string; name: string; inviteCode: string; createdBy: string; createdAt: string }> =>
  apiFetch(`/teams/${encodeURIComponent(teamId)}/regenerate-code`, { method: "POST" });
export const saveAdminNotes = (notes: string): Promise<AdminNotes> =>
  apiFetch("/admin/notes", { method: "PUT", body: JSON.stringify({ notes }) });

// Teams
export interface ApiTeamSummary {
  team: ApiTeam;
  members: ApiTeamMember[];
  myRole: string;
}
export const setMemberTeamRole = (teamId: string, userId: string, role: "athlete" | "coach"): Promise<{ teamId: string; userId: string; role: string }> =>
  apiFetch(`/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(userId)}/role`, { method: "PATCH", body: JSON.stringify({ role }) });
export const transferTeamOwnership = (teamId: string, newOwnerUserId: string): Promise<{ ok: true; teamId: string; newOwnerId: string }> =>
  apiFetch(`/teams/${encodeURIComponent(teamId)}/transfer-ownership`, { method: "POST", body: JSON.stringify({ userId: newOwnerUserId }) });

export interface ApiTeamSearchResult {
  id: string;
  name: string;
  memberCount: number;
  alreadyMember: boolean;
  requestPending: boolean;
}
export const searchTeams = (q: string): Promise<ApiTeamSearchResult[]> =>
  apiFetch(`/teams/search?q=${encodeURIComponent(q)}`);

// ── Join requests (no invite code needed) ──────────────────────────────────
export interface ApiMyJoinRequest { teamId: string; teamName: string; createdAt: string }
export interface ApiTeamJoinRequest { userId: string; displayName: string; createdAt: string }
export const requestJoinTeam = (teamId: string): Promise<{ status: "pending" | "already-member" }> =>
  apiFetch(`/teams/${encodeURIComponent(teamId)}/request-join`, { method: "POST" });
export const cancelJoinRequest = (teamId: string): Promise<{ ok: true }> =>
  apiFetch(`/teams/${encodeURIComponent(teamId)}/request-join`, { method: "DELETE" });
export const getMyJoinRequests = (): Promise<ApiMyJoinRequest[]> =>
  apiFetch(`/teams/my-join-requests`);
export const getTeamJoinRequests = (teamId: string): Promise<ApiTeamJoinRequest[]> =>
  apiFetch(`/teams/${encodeURIComponent(teamId)}/join-requests`);
export const approveJoinRequest = (teamId: string, userId: string): Promise<{ ok: true }> =>
  apiFetch(`/teams/${encodeURIComponent(teamId)}/join-requests/${encodeURIComponent(userId)}/approve`, { method: "POST" });
export const denyJoinRequest = (teamId: string, userId: string): Promise<{ ok: true }> =>
  apiFetch(`/teams/${encodeURIComponent(teamId)}/join-requests/${encodeURIComponent(userId)}`, { method: "DELETE" });
export const createTeam = (name: string): Promise<ApiTeam> =>
  apiFetch("/teams", { method: "POST", body: JSON.stringify({ name }) });
export const joinTeam = (inviteCode: string): Promise<ApiTeam> =>
  apiFetch("/teams/join", { method: "POST", body: JSON.stringify({ inviteCode }) });
export const leaveTeam = (): Promise<void> =>
  apiFetch("/teams/leave", { method: "DELETE" });
export const leaveSpecificTeam = (teamId: string): Promise<void> =>
  apiFetch(`/teams/${teamId}/leave`, { method: "DELETE" });
export const setActiveTeam = (teamId: string | null): Promise<void> =>
  apiFetch("/teams/active", { method: "POST", body: JSON.stringify({ teamId }) });
export const getMyTeam = (): Promise<ApiTeamInfo | null> => apiFetch("/teams/mine");
export const getAllMyTeams = (): Promise<ApiTeamSummary[]> => apiFetch("/teams/all");
export const getTeamSessions = (): Promise<ApiSession[]> => apiFetch("/teams/sessions");

// Crew rows
export interface ApiCrewRow {
  id: string;
  name: string;
  rowDate: string;
  boatClass: string;
  notes: string;
  createdBy: string;
  teamId: string | null;
  createdAt: string;
}
export interface ApiCrewRowMember {
  id: string;
  crewRowId: string;
  userId: string;
  seat: number;
  side: string;
  sessionId: string | null;
  status: "invited" | "joined" | "declined";
  invitedAt: string;
  joinedAt: string | null;
}
export interface ApiCrewRowDetail {
  crew: ApiCrewRow;
  members: ApiCrewRowMember[];
  users: ApiUser[];
  sessions: ApiSession[];
}
export const listCrewRows = (): Promise<ApiCrewRow[]> => apiFetch("/crew-rows");
export const getCrewRow = (id: string): Promise<ApiCrewRowDetail> => apiFetch(`/crew-rows/${id}`);
export const createCrewRow = (b: { name: string; rowDate?: string; boatClass?: string; notes?: string;
  invites?: { userId: string; seat: number; side: string }[]; }): Promise<ApiCrewRow> =>
  apiFetch("/crew-rows", { method: "POST", body: JSON.stringify(b) });
export const inviteCrewMember = (id: string, b: { userId: string; seat: number; side: string }): Promise<ApiCrewRowMember> =>
  apiFetch(`/crew-rows/${id}/invite`, { method: "POST", body: JSON.stringify(b) });
export const respondToCrewInvite = (id: string, b: { accept: boolean; sessionId?: string; seat?: number; side?: string }): Promise<ApiCrewRowMember> =>
  apiFetch(`/crew-rows/${id}/respond`, { method: "POST", body: JSON.stringify(b) });
export const linkSessionToCrewRow = (id: string, sessionId: string | null): Promise<ApiCrewRowMember> =>
  apiFetch(`/crew-rows/${id}/link-session`, { method: "POST", body: JSON.stringify({ sessionId }) });
export const deleteCrewRow = (id: string): Promise<void> =>
  apiFetch(`/crew-rows/${id}`, { method: "DELETE" });
export const removeCrewMember = (id: string, memberUserId: string): Promise<void> =>
  apiFetch(`/crew-rows/${id}/members/${memberUserId}`, { method: "DELETE" });

// Rower profile
export interface ApiRowerProfile {
  userId: string;
  sweepExperience: string;
  scullExperience: string;
  sidePreference: string;
  yearsRowing: number | null;
  height: number | null;
  weight: number | null;
  bio: string;
  age: number | null;
  pronouns: string;
  discipline: string;          // "sweep" | "scull" | "both" | "coxswain" | "coach"
  sex: string;                 // private — only returned to the owner
  avatarUrl: string;           // data: URL or "" — public
  tagline: string;             // short line under the avatar — public
  updatedAt: string;
}
export interface ApiPublicMembership {
  teamId: string;
  teamName: string;
  role: string;          // "coach" | "athlete"
  isHeadCoach: boolean;  // true if this user is the team creator
  joinedAt: string;
}
export interface ApiPublicProfile {
  account: { clerkUserId: string; displayName: string; role: string; isCreator: boolean; creatorBadgeVisible: boolean };
  profile: ApiRowerProfile;
  history: ApiRowerTeamHistory[];
  memberships: ApiPublicMembership[];
}
export const getPublicRowerProfile = (userId: string): Promise<ApiPublicProfile> =>
  apiFetch(`/users/me/rower-profile/by-user/${encodeURIComponent(userId)}`);
export interface ApiRowerTeamHistory {
  id: string;
  userId: string;
  teamName: string;
  startYear: number | null;
  endYear: number | null;
  role: string;
  notes: string;
  createdAt: string;
}
export interface ApiRowerProfileBundle {
  profile: ApiRowerProfile;
  history: ApiRowerTeamHistory[];
}
export const getRowerProfile = (): Promise<ApiRowerProfileBundle> =>
  apiFetch("/users/me/rower-profile");
export const updateRowerProfile = (b: Partial<Omit<ApiRowerProfile, "userId" | "updatedAt">>): Promise<ApiRowerProfile> =>
  apiFetch("/users/me/rower-profile", { method: "PUT", body: JSON.stringify(b) });
export const addRowerTeamHistory = (b: { teamName: string; startYear?: number | null; endYear?: number | null; role?: string; notes?: string }): Promise<ApiRowerTeamHistory> =>
  apiFetch("/users/me/rower-profile/teams", { method: "POST", body: JSON.stringify(b) });
export const removeRowerTeamHistory = (id: string): Promise<void> =>
  apiFetch(`/users/me/rower-profile/teams/${id}`, { method: "DELETE" });

// Sessions
export const listSessions = (): Promise<ApiSession[]> => apiFetch("/sessions");
export const saveSession = (s: {
  id: string; fileName: string; description: string;
  boatConfig: unknown; summary: unknown; visibility: "private" | "team"; dataPoints: number;
}): Promise<ApiSession> => apiFetch("/sessions", { method: "POST", body: JSON.stringify(s) });
export const setVisibility = (id: string, visibility: "private" | "team"): Promise<ApiSession> =>
  apiFetch(`/sessions/${id}/visibility`, { method: "PATCH", body: JSON.stringify({ visibility }) });
export const setSessionTeam = (id: string, teamId: string | null): Promise<ApiSession> =>
  apiFetch(`/sessions/${id}/team`, { method: "PATCH", body: JSON.stringify({ teamId }) });
export const deleteSession = (id: string): Promise<void> =>
  apiFetch(`/sessions/${id}`, { method: "DELETE" });
