import { Router } from "express";
import { eq, asc } from "drizzle-orm";
import crypto from "node:crypto";
import { db, rowerProfilesTable, rowerTeamHistoryTable } from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

const VALID_EXPERIENCE = new Set(["none", "beginner", "intermediate", "advanced", "elite"]);
const VALID_SIDE = new Set(["port", "starboard", "either", "n/a"]);
const VALID_HISTORY_ROLE = new Set(["rower", "coach", "coxswain"]);

/** GET /api/users/me/rower-profile — returns profile + team history (JIT-creates profile) */
router.get("/", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  let [profile] = await db.select().from(rowerProfilesTable).where(eq(rowerProfilesTable.userId, userId));
  if (!profile) {
    [profile] = await db.insert(rowerProfilesTable).values({ userId }).returning();
  }
  const history = await db
    .select()
    .from(rowerTeamHistoryTable)
    .where(eq(rowerTeamHistoryTable.userId, userId))
    .orderBy(asc(rowerTeamHistoryTable.startYear));
  res.json({ profile, history });
});

/** PUT /api/users/me/rower-profile — upsert profile preferences */
router.put("/", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const b = req.body as {
    sweepExperience?: string;
    scullExperience?: string;
    sidePreference?: string;
    yearsRowing?: number | null;
    height?: number | null;
    weight?: number | null;
    bio?: string;
  };
  const updates: Record<string, unknown> = {};
  if (b.sweepExperience && VALID_EXPERIENCE.has(b.sweepExperience)) updates.sweepExperience = b.sweepExperience;
  if (b.scullExperience && VALID_EXPERIENCE.has(b.scullExperience)) updates.scullExperience = b.scullExperience;
  if (b.sidePreference && VALID_SIDE.has(b.sidePreference)) updates.sidePreference = b.sidePreference;
  if (b.yearsRowing === null || typeof b.yearsRowing === "number") updates.yearsRowing = b.yearsRowing;
  if (b.height === null || typeof b.height === "number") updates.height = b.height;
  if (b.weight === null || typeof b.weight === "number") updates.weight = b.weight;
  if (typeof b.bio === "string") updates.bio = b.bio.slice(0, 1000);

  const [existing] = await db.select().from(rowerProfilesTable).where(eq(rowerProfilesTable.userId, userId));
  if (!existing) {
    const [created] = await db.insert(rowerProfilesTable).values({ userId, ...updates }).returning();
    res.json(created);
    return;
  }
  const [updated] = await db
    .update(rowerProfilesTable)
    .set(updates)
    .where(eq(rowerProfilesTable.userId, userId))
    .returning();
  res.json(updated);
});

/** POST /api/users/me/rower-profile/teams — add a team-history entry */
router.post("/teams", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const { teamName, startYear, endYear, role, notes } = req.body as {
    teamName?: string; startYear?: number | null; endYear?: number | null; role?: string; notes?: string;
  };
  const name = (teamName ?? "").trim();
  if (!name) {
    res.status(400).json({ error: "teamName required" });
    return;
  }
  const entryRole = role && VALID_HISTORY_ROLE.has(role) ? role : "rower";
  const [created] = await db
    .insert(rowerTeamHistoryTable)
    .values({
      id: crypto.randomUUID(),
      userId,
      teamName: name.slice(0, 120),
      startYear: typeof startYear === "number" ? startYear : null,
      endYear:   typeof endYear   === "number" ? endYear   : null,
      role: entryRole,
      notes: (notes ?? "").slice(0, 500),
    })
    .returning();
  res.json(created);
});

/** DELETE /api/users/me/rower-profile/teams/:id — remove a team-history entry (owner only) */
router.delete("/teams/:id", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  const [entry] = await db.select().from(rowerTeamHistoryTable).where(eq(rowerTeamHistoryTable.id, id));
  if (!entry || entry.userId !== userId) {
    res.status(404).json({ error: "Not found" });
    return;
  }
  await db.delete(rowerTeamHistoryTable).where(eq(rowerTeamHistoryTable.id, id));
  res.status(204).end();
});

export default router;
