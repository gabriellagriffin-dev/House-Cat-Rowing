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
export const updateMe = (body: { displayName?: string; role?: string }): Promise<ApiUser> =>
  apiFetch("/users/me", { method: "PUT", body: JSON.stringify(body) });

// Teams
export const createTeam = (name: string): Promise<ApiTeam> =>
  apiFetch("/teams", { method: "POST", body: JSON.stringify({ name }) });
export const joinTeam = (inviteCode: string): Promise<ApiTeam> =>
  apiFetch("/teams/join", { method: "POST", body: JSON.stringify({ inviteCode }) });
export const leaveTeam = (): Promise<void> =>
  apiFetch("/teams/leave", { method: "DELETE" });
export const getMyTeam = (): Promise<ApiTeamInfo | null> => apiFetch("/teams/mine");
export const getTeamSessions = (): Promise<ApiSession[]> => apiFetch("/teams/sessions");

// Sessions
export const listSessions = (): Promise<ApiSession[]> => apiFetch("/sessions");
export const saveSession = (s: {
  id: string; fileName: string; description: string;
  boatConfig: unknown; summary: unknown; visibility: "private" | "team"; dataPoints: number;
}): Promise<ApiSession> => apiFetch("/sessions", { method: "POST", body: JSON.stringify(s) });
export const setVisibility = (id: string, visibility: "private" | "team"): Promise<ApiSession> =>
  apiFetch(`/sessions/${id}/visibility`, { method: "PATCH", body: JSON.stringify({ visibility }) });
export const deleteSession = (id: string): Promise<void> =>
  apiFetch(`/sessions/${id}`, { method: "DELETE" });
