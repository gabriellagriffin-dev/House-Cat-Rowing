import { Router } from "express";
import { eq, and } from "drizzle-orm";
import { db, sessionsTable, usersTable, teamMembersTable } from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

/** GET /api/sessions — list my sessions (no raw data, summary only) */
router.get("/", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const rows = await db
    .select()
    .from(sessionsTable)
    .where(eq(sessionsTable.userId, userId))
    .orderBy(sessionsTable.createdAt);
  res.json(rows);
});

/** POST /api/sessions — save a session (summary + config, no raw waveform) */
router.post("/", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const { id, fileName, description, boatConfig, summary, visibility, dataPoints } =
    req.body as {
      id: string;
      fileName: string;
      description: string;
      boatConfig: unknown;
      summary: unknown;
      visibility: "private" | "team";
      dataPoints: number;
    };

  // Get user's current teamId
  const [user] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  const teamId = user?.teamId ?? null;

  // Upsert: check first to avoid Drizzle text-PK onConflict type issues
  const existing = await db.select({ id: sessionsTable.id }).from(sessionsTable).where(eq(sessionsTable.id, id));
  let saved;
  if (existing.length > 0) {
    [saved] = await db
      .update(sessionsTable)
      .set({ description, boatConfig, summary, visibility, dataPoints, teamId })
      .where(and(eq(sessionsTable.id, id), eq(sessionsTable.userId, userId)))
      .returning();
  } else {
    [saved] = await db
      .insert(sessionsTable)
      .values({ id, userId, teamId, fileName, description, boatConfig, summary, visibility, dataPoints })
      .returning();
  }
  res.json(saved);
});

/** PATCH /api/sessions/:id/visibility — toggle private/team */
router.patch("/:id/visibility", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  const { visibility } = req.body as { visibility: "private" | "team" };
  if (visibility !== "private" && visibility !== "team") {
    res.status(400).json({ error: "visibility must be private or team" });
    return;
  }
  const [updated] = await db
    .update(sessionsTable)
    .set({ visibility })
    .where(and(eq(sessionsTable.id, id), eq(sessionsTable.userId, userId)))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  res.json(updated);
});

/**
 * PATCH /api/sessions/:id/team — change which team a workout is shared with.
 * Accepts `{ teamId: string | null }`. The user must be a member of the chosen team
 * (so they can't expose data to a team they don't belong to). `null` un-scopes
 * the workout from any team — the visibility toggle still controls whether
 * coaches see it, but with no team it won't surface in any coach's view.
 */
router.patch("/:id/team", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  const { teamId } = req.body as { teamId: string | null };
  if (teamId !== null && (typeof teamId !== "string" || teamId.trim() === "")) {
    res.status(400).json({ error: "teamId must be a non-empty string or null" });
    return;
  }
  if (teamId !== null) {
    const [membership] = await db.select().from(teamMembersTable).where(
      and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, teamId)),
    );
    if (!membership) {
      res.status(403).json({ error: "You're not a member of that team" });
      return;
    }
  }
  const [updated] = await db
    .update(sessionsTable)
    .set({ teamId })
    .where(and(eq(sessionsTable.id, id), eq(sessionsTable.userId, userId)))
    .returning();
  if (!updated) {
    res.status(404).json({ error: "Session not found" });
    return;
  }
  res.json(updated);
});

/** DELETE /api/sessions/:id */
router.delete("/:id", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  await db
    .delete(sessionsTable)
    .where(and(eq(sessionsTable.id, id), eq(sessionsTable.userId, userId)));
  res.json({ ok: true });
});

export default router;
