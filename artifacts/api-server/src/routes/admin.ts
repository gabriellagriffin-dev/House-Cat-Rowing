import { Router } from "express";
import { sql, eq, and, gte } from "drizzle-orm";
import {
  db,
  usersTable,
  sessionsTable,
  teamsTable,
  crewRowsTable,
} from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

/** Gate every admin route to users whose DB row is flagged isCreator. */
router.use(requireAuth, async (req, res, next) => {
  const userId = (req as AuthedRequest).userId;
  const rows = await db
    .select({ isCreator: usersTable.isCreator })
    .from(usersTable)
    .where(eq(usersTable.clerkUserId, userId));
  if (!rows[0]?.isCreator) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  next();
});

/** GET /api/admin/stats — high-level usage stats for the creator dashboard. */
router.get("/stats", async (_req, res) => {
  const now = new Date();
  const dayAgo  = new Date(now.getTime() - 24 * 3600 * 1000);
  const weekAgo = new Date(now.getTime() -  7 * 24 * 3600 * 1000);

  const [
    [{ count: userCount }],
    [{ count: coachCount }],
    [{ count: creatorCount }],
    [{ count: usersLast7 }],
    [{ count: sessionCount }],
    [{ count: sessionsLast24h }],
    [{ count: sessionsLast7 }],
    [{ count: teamCount }],
    [{ count: crewRowCount }],
    [{ avgRate, avgStrokes, avgDuration }],
  ] = await Promise.all([
    db.select({ count: sql<number>`count(*)::int` }).from(usersTable),
    db.select({ count: sql<number>`count(*)::int` }).from(usersTable).where(eq(usersTable.role, "coach")),
    db.select({ count: sql<number>`count(*)::int` }).from(usersTable).where(eq(usersTable.isCreator, true)),
    db.select({ count: sql<number>`count(*)::int` }).from(usersTable).where(gte(usersTable.createdAt, weekAgo)),
    db.select({ count: sql<number>`count(*)::int` }).from(sessionsTable),
    db.select({ count: sql<number>`count(*)::int` }).from(sessionsTable).where(gte(sessionsTable.createdAt, dayAgo)),
    db.select({ count: sql<number>`count(*)::int` }).from(sessionsTable).where(gte(sessionsTable.createdAt, weekAgo)),
    db.select({ count: sql<number>`count(*)::int` }).from(teamsTable),
    db.select({ count: sql<number>`count(*)::int` }).from(crewRowsTable),
    db.select({
      avgRate:     sql<number | null>`avg(((summary->>'avgRate')::numeric))::float`,
      avgStrokes:  sql<number | null>`avg(((summary->>'strokeCount')::numeric))::float`,
      avgDuration: sql<number | null>`avg(((summary->>'duration')::numeric))::float`,
    }).from(sessionsTable),
  ]);

  // Most recent signup + most recent session for an at-a-glance "last activity"
  const [latestUser] = await db
    .select({ createdAt: usersTable.createdAt })
    .from(usersTable)
    .orderBy(sql`${usersTable.createdAt} desc`)
    .limit(1);
  const [latestSession] = await db
    .select({ createdAt: sessionsTable.createdAt })
    .from(sessionsTable)
    .orderBy(sql`${sessionsTable.createdAt} desc`)
    .limit(1);

  // Sessions shared with a team (visibility = "team")
  const [{ count: sharedSessions } = { count: 0 }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(sessionsTable)
    .where(and(eq(sessionsTable.visibility, "team")));

  res.json({
    users: {
      total: userCount ?? 0,
      coaches: coachCount ?? 0,
      rowers: Math.max(0, (userCount ?? 0) - (coachCount ?? 0)),
      creators: creatorCount ?? 0,
      newLast7Days: usersLast7 ?? 0,
      latestSignupAt: latestUser?.createdAt ?? null,
    },
    sessions: {
      total: sessionCount ?? 0,
      last24h: sessionsLast24h ?? 0,
      last7Days: sessionsLast7 ?? 0,
      sharedWithTeam: sharedSessions ?? 0,
      latestAt: latestSession?.createdAt ?? null,
      avgStrokeRate: avgRate,
      avgStrokeCount: avgStrokes,
      avgDurationSec: avgDuration,
    },
    teams: {
      total: teamCount ?? 0,
    },
    crewRows: {
      total: crewRowCount ?? 0,
    },
    serverTime: now.toISOString(),
    nodeVersion: process.version,
    uptimeSeconds: Math.round(process.uptime()),
  });
});

/** GET /api/admin/notes — return the creator's saved notes */
router.get("/notes", async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const [row] = await db
    .select({ adminNotes: usersTable.adminNotes, updatedAt: usersTable.updatedAt })
    .from(usersTable)
    .where(eq(usersTable.clerkUserId, userId));
  res.json({ notes: row?.adminNotes ?? "", updatedAt: row?.updatedAt ?? null });
});

/** PUT /api/admin/notes — save the creator's notes (capped at 20k chars) */
router.put("/notes", async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const raw = (req.body as { notes?: unknown })?.notes;
  if (typeof raw !== "string") {
    res.status(400).json({ error: "notes must be a string" });
    return;
  }
  const notes = raw.slice(0, 20000);
  const [row] = await db
    .update(usersTable)
    .set({ adminNotes: notes })
    .where(eq(usersTable.clerkUserId, userId))
    .returning({ adminNotes: usersTable.adminNotes, updatedAt: usersTable.updatedAt });
  res.json({ notes: row?.adminNotes ?? "", updatedAt: row?.updatedAt ?? null });
});

export default router;
