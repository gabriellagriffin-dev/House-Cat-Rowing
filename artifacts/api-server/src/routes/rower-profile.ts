import { Router } from "express";
import { eq, asc, and, inArray } from "drizzle-orm";
import crypto from "node:crypto";
import { db, rowerProfilesTable, rowerTeamHistoryTable, teamMembersTable, teamsTable, usersTable } from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

const VALID_EXPERIENCE = new Set(["none", "beginner", "intermediate", "advanced", "elite"]);
const VALID_SIDE = new Set(["port", "starboard", "either", "n/a"]);
const VALID_HISTORY_ROLE = new Set(["rower", "coach", "coxswain"]);
const VALID_DISCIPLINE = new Set(["sweep", "scull", "both", "coxswain", "coach"]);
const VALID_SEX = new Set(["", "female", "male", "nonbinary", "intersex", "prefer-not-to-say", "other"]);

/** Fields the owner can see but teammates cannot. */
const PRIVATE_FIELDS = ["sex", "height", "weight"] as const;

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
    age?: number | null;
    pronouns?: string;
    discipline?: string;
    sex?: string;
    avatarUrl?: string;
    tagline?: string;
  };
  const updates: Record<string, unknown> = {};
  if (b.sweepExperience && VALID_EXPERIENCE.has(b.sweepExperience)) updates.sweepExperience = b.sweepExperience;
  if (b.scullExperience && VALID_EXPERIENCE.has(b.scullExperience)) updates.scullExperience = b.scullExperience;
  if (b.sidePreference && VALID_SIDE.has(b.sidePreference)) updates.sidePreference = b.sidePreference;
  // Integer columns in Postgres reject fractional values with a 500. Coerce to
  // whole numbers here as a safety net — clients may still send legacy fractional
  // values from older buggy state. `Number.isFinite` guards against NaN/Infinity.
  const toInt = (n: number | null | undefined): number | null | undefined =>
    n === null || n === undefined ? n : Number.isFinite(n) ? Math.round(n) : undefined;
  if (b.yearsRowing === null || typeof b.yearsRowing === "number") updates.yearsRowing = toInt(b.yearsRowing);
  if (b.height === null || typeof b.height === "number") updates.height = toInt(b.height);
  if (b.weight === null || typeof b.weight === "number") updates.weight = toInt(b.weight);
  if (typeof b.bio === "string") updates.bio = b.bio.slice(0, 1000);
  if (b.age === null || (typeof b.age === "number" && b.age >= 0 && b.age < 130)) updates.age = toInt(b.age);
  if (typeof b.pronouns === "string") updates.pronouns = b.pronouns.slice(0, 40);
  if (b.discipline && VALID_DISCIPLINE.has(b.discipline)) updates.discipline = b.discipline;
  if (typeof b.sex === "string" && VALID_SEX.has(b.sex)) updates.sex = b.sex;
  if (typeof b.avatarUrl === "string") {
    const v = b.avatarUrl;
    if (v === "") {
      updates.avatarUrl = "";
    } else {
      // Allow only base64-encoded raster image data URLs (jpeg/png/webp).
      // SVG and other active image types are rejected to avoid script-in-image risks.
      const m = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+=*)$/.exec(v);
      if (!m) {
        res.status(400).json({ error: "Avatar must be a base64-encoded JPEG, PNG, or WebP data URL." });
        return;
      }
      // Estimate decoded byte size from base64 length (~3/4) and cap at ~150KB decoded.
      const decodedBytes = Math.floor(m[2].length * 3 / 4);
      if (decodedBytes > 150_000 || v.length > 220_000) {
        res.status(400).json({ error: "Avatar image is too large — please use a smaller photo." });
        return;
      }
      updates.avatarUrl = v;
    }
  }
  if (typeof b.tagline === "string") updates.tagline = b.tagline.slice(0, 80);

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

/**
 * GET /api/users/me/rower-profile/by-user/:userId
 * Returns a teammate's profile + history + basic account info.
 * Authorized only if the requester and the target share at least one team
 * (or the requester is asking about themselves).
 */
router.get("/by-user/:userId", requireAuth, async (req, res) => {
  const requesterId = (req as AuthedRequest).userId;
  const targetId = req.params.userId as string;

  if (targetId !== requesterId) {
    // Check shared team
    const myTeams = await db
      .select({ teamId: teamMembersTable.teamId })
      .from(teamMembersTable)
      .where(eq(teamMembersTable.userId, requesterId));
    const myTeamIds = myTeams.map(t => t.teamId);
    if (myTeamIds.length === 0) {
      res.status(403).json({ error: "Not on the same team" });
      return;
    }
    const shared = await db
      .select({ teamId: teamMembersTable.teamId })
      .from(teamMembersTable)
      .where(and(
        eq(teamMembersTable.userId, targetId),
        inArray(teamMembersTable.teamId, myTeamIds),
      ));
    if (shared.length === 0) {
      res.status(403).json({ error: "Not on the same team" });
      return;
    }
  }

  const [account] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, targetId));
  if (!account) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  let [profile] = await db.select().from(rowerProfilesTable).where(eq(rowerProfilesTable.userId, targetId));
  if (!profile) {
    // Don't auto-create for someone else — return defaults shape via empty
    profile = {
      userId: targetId, sweepExperience: "none", scullExperience: "none",
      sidePreference: "either", yearsRowing: null, height: null, weight: null,
      bio: "", age: null, pronouns: "", discipline: "both", sex: "",
      avatarUrl: "", tagline: "",
      updatedAt: new Date(),
    };
  }
  // Strip private fields before returning to teammates.
  const publicProfile = { ...profile };
  for (const k of PRIVATE_FIELDS) {
    (publicProfile as Record<string, unknown>)[k] = k === "sex" ? "" : null;
  }
  const history = await db
    .select()
    .from(rowerTeamHistoryTable)
    .where(eq(rowerTeamHistoryTable.userId, targetId))
    .orderBy(asc(rowerTeamHistoryTable.startYear));

  // Verified current team memberships — joined from team_members + teams so the
  // viewer can confirm the person's official affiliations and per-team role.
  const memberRows = await db
    .select({
      teamId:    teamMembersTable.teamId,
      role:      teamMembersTable.role,
      joinedAt:  teamMembersTable.joinedAt,
      teamName:  teamsTable.name,
      createdBy: teamsTable.createdBy,
    })
    .from(teamMembersTable)
    .innerJoin(teamsTable, eq(teamMembersTable.teamId, teamsTable.id))
    .where(eq(teamMembersTable.userId, targetId))
    .orderBy(asc(teamsTable.name));
  const memberships = memberRows.map(r => ({
    teamId:      r.teamId,
    teamName:    r.teamName,
    role:        r.role === "rower" ? "athlete" : r.role,
    isHeadCoach: r.createdBy === targetId,
    joinedAt:    r.joinedAt,
  }));

  res.json({
    account: {
      clerkUserId: account.clerkUserId,
      displayName: account.displayName,
      role: account.role,
      isCreator: account.isCreator,
      creatorBadgeVisible: account.creatorBadgeVisible,
    },
    profile: publicProfile,
    history,
    memberships,
  });
});

export default router;
