/**
 * Typed helpers around the shared api-server's /api/sessions endpoints.
 * The customFetch in @workspace/api-client-react already attaches the
 * Bearer token (wired up by AuthGuard in (tabs)/_layout.tsx via
 * setAuthTokenGetter), so we just call it with relative `/api/...` paths
 * and the configured base URL.
 */
import { customFetch } from "@workspace/api-client-react";

export type ServerSessionVisibility = "private" | "team";

/**
 * Server-side session row. Mirrors the Drizzle row shape returned by
 * GET /api/sessions. The summary blob is `unknown` here because the web
 * Analyzer writes a much richer object than the mobile app uses — we only
 * pluck the fields we know about when rendering.
 */
export interface ServerSession {
  id: string;
  userId: string;
  teamId: string | null;
  fileName: string;
  description: string;
  boatConfig: unknown;
  summary: unknown;
  visibility: ServerSessionVisibility;
  dataPoints: number;
  createdAt: string;
}

/**
 * The slice of `summary` that the web Analyzer reliably writes for every
 * session and that we surface in the mobile session list. Everything is
 * optional because we can't assume the server has a particular schema —
 * the mobile UI degrades to "—" when a field is missing.
 */
export interface ServerSessionSummary {
  duration?: number;
  strokeCount?: number;
  avgRate?: number;
  restFraction?: number;
}

export function extractSummary(s: ServerSession): ServerSessionSummary {
  const raw = s.summary;
  if (!raw || typeof raw !== "object") return {};
  const o = raw as Record<string, unknown>;
  return {
    duration: typeof o.duration === "number" ? o.duration : undefined,
    strokeCount: typeof o.strokeCount === "number" ? o.strokeCount : undefined,
    avgRate: typeof o.avgRate === "number" ? o.avgRate : undefined,
    restFraction:
      typeof o.restFraction === "number" ? o.restFraction : undefined,
  };
}

export function extractBoatClass(s: ServerSession): string {
  const raw = s.boatConfig;
  if (!raw || typeof raw !== "object") return "—";
  const o = raw as Record<string, unknown>;
  if (typeof o.boatClass === "string") return o.boatClass;
  if (typeof o.name === "string") return o.name;
  return "—";
}

export const listServerSessions = async (): Promise<ServerSession[]> => {
  // Defensive: server *should* return an array, but if it ever returns
  // a wrapped object or null we don't want the UI to crash on `.map`.
  const raw = await customFetch<unknown>("/api/sessions", { responseType: "json" });
  return Array.isArray(raw) ? (raw as ServerSession[]) : [];
};

export const deleteServerSession = (id: string): Promise<{ ok: true }> =>
  customFetch(`/api/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
    responseType: "json",
  });
