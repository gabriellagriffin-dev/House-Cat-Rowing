import { Router } from "express";
import { eq, and } from "drizzle-orm";
import { db, teamsTable, usersTable, sessionsTable } from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

function makeCode(len = 6) {
  return Math.random().toString(36).slice(2, 2 + len).toUpperCase();
}

/** POST /api/teams — create a team (any user) */
router.post("/", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const { name } = req.body as { name: string };
  if (!name?.trim()) {
    res.status(400).json({ error: "Team name required" });
    return;
  }
  const id = crypto.randomUUID();
  const inviteCode = makeCode();
  const [team] = await db.insert(teamsTable).values({ id, name: name.trim(), inviteCode, createdBy: userId }).returning();
  // Creator joins their own team
  await db.update(usersTable).set({ teamId: id }).where(eq(usersTable.clerkUserId, userId));
  res.json(team);
});

/** POST /api/teams/join — join by invite code */
router.post("/join", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const { inviteCode } = req.body as { inviteCode: string };
  if (!inviteCode?.trim()) {
    res.status(400).json({ error: "Invite code required" });
    return;
  }
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.inviteCode, inviteCode.trim().toUpperCase()));
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  await db.update(usersTable).set({ teamId: team.id }).where(eq(usersTable.clerkUserId, userId));
  res.json(team);
});

/** DELETE /api/teams/leave — leave current team */
router.delete("/leave", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  await db.update(usersTable).set({ teamId: null }).where(eq(usersTable.clerkUserId, userId));
  res.json({ ok: true });
});

/** GET /api/teams/mine — get my team + all member summaries */
router.get("/mine", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const [me] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (!me?.teamId) {
    res.json(null);
    return;
  }
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, me.teamId));
  if (!team) {
    res.json(null);
    return;
  }
  const members = await db.select().from(usersTable).where(eq(usersTable.teamId, me.teamId));
  res.json({ team, members, me });
});

/** GET /api/teams/sessions — coach: all team sessions visible to team */
router.get("/sessions", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const [me] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (!me?.teamId) {
    res.status(403).json({ error: "Not in a team" });
    return;
  }
  const teamSessions = await db
    .select()
    .from(sessionsTable)
    .where(and(eq(sessionsTable.teamId, me.teamId), eq(sessionsTable.visibility, "team")));
  res.json(teamSessions);
});

export default router;
