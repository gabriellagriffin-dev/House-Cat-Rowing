import { Router } from "express";
import { eq, and, inArray, asc, ilike } from "drizzle-orm";
import { db, teamsTable, teamMembersTable, teamJoinRequestsTable, usersTable, sessionsTable, type User } from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

/** Fields safe to expose to teammates. Strips adminNotes + any future internal columns. */
function publicMember(u: User, perTeamRole?: string) {
  return {
    clerkUserId:         u.clerkUserId,
    displayName:         u.displayName,
    role:                perTeamRole ?? u.role,
    teamId:              u.teamId,
    isCreator:           u.isCreator,
    creatorBadgeVisible: u.creatorBadgeVisible,
  };
}

function makeCode(len = 6) {
  return Math.random().toString(36).slice(2, 2 + len).toUpperCase();
}

/**
 * Ensure that every team referenced by `users.teamId` for this user has a matching
 * `team_members` row. Older accounts (pre-multi-team) only have the legacy pointer.
 */
async function ensureLegacyMembership(userId: string): Promise<void> {
  const [me] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (!me?.teamId) return;
  const existing = await db
    .select()
    .from(teamMembersTable)
    .where(and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, me.teamId)));
  if (existing.length === 0) {
    await db.insert(teamMembersTable).values({
      teamId: me.teamId,
      userId,
      role: me.role === "coach" ? "coach" : "athlete",
    }).onConflictDoNothing();
  }
}

/** POST /api/teams — create a team (any user). Adds creator as a member and sets as active. */
router.post("/", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const { name } = req.body as { name: unknown };
  if (typeof name !== "string") {
    res.status(400).json({ error: "Team name required" });
    return;
  }
  const trimmed = name.trim().slice(0, 80);
  if (!trimmed) {
    res.status(400).json({ error: "Team name required" });
    return;
  }
  // Case-insensitive uniqueness check — prevents two teams from sharing a name
  // (modulo capitalisation/whitespace). Doing this in the app layer instead of a
  // DB unique index avoids a migration over potentially-duplicated existing data.
  const [existing] = await db.select({ id: teamsTable.id }).from(teamsTable).where(ilike(teamsTable.name, trimmed)).limit(1);
  if (existing) {
    res.status(409).json({ error: "A team with that name already exists" });
    return;
  }
  const id = crypto.randomUUID();
  const inviteCode = makeCode();
  const [team] = await db.insert(teamsTable).values({ id, name: trimmed, inviteCode, createdBy: userId }).returning();
  // Creator becomes the head coach, so their per-team role is "coach".
  await db.insert(teamMembersTable).values({ teamId: id, userId, role: "coach" }).onConflictDoNothing();
  await db.update(usersTable).set({ teamId: id }).where(eq(usersTable.clerkUserId, userId));
  res.json(team);
});

/** POST /api/teams/join — join by invite code. Adds membership and sets active if none. */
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
  // New members join as athletes by default; head coach can promote to "coach".
  await db.insert(teamMembersTable).values({ teamId: team.id, userId, role: "athlete" }).onConflictDoNothing();
  // If they had a pending request for this team, clear it — they're now a member.
  await db.delete(teamJoinRequestsTable).where(
    and(eq(teamJoinRequestsTable.userId, userId), eq(teamJoinRequestsTable.teamId, team.id)),
  );
  const [me] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (!me?.teamId) {
    await db.update(usersTable).set({ teamId: team.id }).where(eq(usersTable.clerkUserId, userId));
  }
  res.json(team);
});

/** DELETE /api/teams/leave — leave the user's currently active team. */
router.delete("/leave", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const [me] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (me?.teamId) {
    await db.delete(teamMembersTable).where(
      and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, me.teamId)),
    );
  }
  // Pick a fallback active team from remaining memberships, if any
  const remaining = await db.select().from(teamMembersTable).where(eq(teamMembersTable.userId, userId));
  const nextActive = remaining[0]?.teamId ?? null;
  await db.update(usersTable).set({ teamId: nextActive }).where(eq(usersTable.clerkUserId, userId));
  res.json({ ok: true, activeTeamId: nextActive });
});

/** DELETE /api/teams/:id/leave — leave a specific team. */
router.delete("/:id/leave", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  await db.delete(teamMembersTable).where(
    and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, teamId)),
  );
  const [me] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (me?.teamId === teamId) {
    const remaining = await db.select().from(teamMembersTable).where(eq(teamMembersTable.userId, userId));
    await db.update(usersTable).set({ teamId: remaining[0]?.teamId ?? null }).where(eq(usersTable.clerkUserId, userId));
  }
  res.json({ ok: true });
});

/** POST /api/teams/active — switch which team is "active" (must be a member). */
router.post("/active", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const { teamId } = req.body as { teamId: string | null };
  if (teamId === null) {
    await db.update(usersTable).set({ teamId: null }).where(eq(usersTable.clerkUserId, userId));
    res.json({ ok: true, activeTeamId: null });
    return;
  }
  const [membership] = await db.select().from(teamMembersTable).where(
    and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, teamId)),
  );
  if (!membership) {
    res.status(403).json({ error: "Not a member of that team" });
    return;
  }
  await db.update(usersTable).set({ teamId }).where(eq(usersTable.clerkUserId, userId));
  res.json({ ok: true, activeTeamId: teamId });
});

/** GET /api/teams/mine — active team detail (back-compat with the old single-team UI). */
router.get("/mine", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  await ensureLegacyMembership(userId);
  const [me] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (!me?.teamId) {
    res.json(null);
    return;
  }
  // Verify the active team still exists AND user is still a member; otherwise repair.
  const [membership] = await db.select().from(teamMembersTable).where(
    and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, me.teamId)),
  );
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, me.teamId));
  if (!team || !membership) {
    const fallback = await db.select().from(teamMembersTable).where(eq(teamMembersTable.userId, userId)).limit(1);
    const nextActive = fallback[0]?.teamId ?? null;
    await db.update(usersTable).set({ teamId: nextActive }).where(eq(usersTable.clerkUserId, userId));
    res.json(null);
    return;
  }
  // Members come from team_members joined with users
  const memberRows = await db.select().from(teamMembersTable).where(eq(teamMembersTable.teamId, me.teamId));
  const memberIds = memberRows.map(m => m.userId);
  const memberRows2 = memberIds.length === 0
    ? []
    : await db.select().from(usersTable).where(inArray(usersTable.clerkUserId, memberIds));
  const roleByUserId = new Map(memberRows.map(m => [m.userId, m.role]));
  const members = memberRows2.map(u => publicMember(u, roleByUserId.get(u.clerkUserId)));
  res.json({ team, members, me: publicMember(me) });
});

/** GET /api/teams/all — every team the user belongs to, with member rosters. */
router.get("/all", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  await ensureLegacyMembership(userId);
  const myMemberships = await db.select().from(teamMembersTable).where(eq(teamMembersTable.userId, userId));
  if (myMemberships.length === 0) {
    res.json([]);
    return;
  }
  const teamIds = myMemberships.map(m => m.teamId);
  const teams = await db.select().from(teamsTable).where(inArray(teamsTable.id, teamIds));
  const allMemberships = await db.select().from(teamMembersTable).where(inArray(teamMembersTable.teamId, teamIds));
  const allUserIds = Array.from(new Set(allMemberships.map(m => m.userId)));
  const users = allUserIds.length === 0
    ? []
    : await db.select().from(usersTable).where(inArray(usersTable.clerkUserId, allUserIds));
  const usersById = new Map(users.map(u => [u.clerkUserId, u]));
  const myRoleByTeam = new Map(myMemberships.map(m => [m.teamId, m.role]));
  const out = teams.map(team => {
    const members = allMemberships
      .filter(m => m.teamId === team.id)
      .map(m => {
        const u = usersById.get(m.userId);
        if (!u) return null;
        return publicMember(u, m.role);
      })
      .filter((u): u is NonNullable<typeof u> => !!u);
    return { team, members, myRole: myRoleByTeam.get(team.id) ?? "athlete" };
  });
  res.json(out);
});

/** GET /api/teams/search?q=… — find teams by name (case-insensitive substring). */
router.get("/search", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const q = String(req.query.q ?? "").trim();
  if (q.length < 2) {
    res.json([]);
    return;
  }
  const matches = await db
    .select({ id: teamsTable.id, name: teamsTable.name })
    .from(teamsTable)
    .where(ilike(teamsTable.name, `%${q}%`))
    .limit(20);
  if (matches.length === 0) {
    res.json([]);
    return;
  }
  const teamIds = matches.map(t => t.id);
  // Member counts + which ones the requester is already on
  const allMembers = await db
    .select({ teamId: teamMembersTable.teamId, userId: teamMembersTable.userId })
    .from(teamMembersTable)
    .where(inArray(teamMembersTable.teamId, teamIds));
  const countByTeam = new Map<string, number>();
  const isMember   = new Set<string>();
  for (const m of allMembers) {
    countByTeam.set(m.teamId, (countByTeam.get(m.teamId) ?? 0) + 1);
    if (m.userId === userId) isMember.add(m.teamId);
  }
  // Also flag teams the caller has already requested to join (pending head-coach approval).
  const myRequests = await db
    .select({ teamId: teamJoinRequestsTable.teamId })
    .from(teamJoinRequestsTable)
    .where(and(eq(teamJoinRequestsTable.userId, userId), inArray(teamJoinRequestsTable.teamId, teamIds)));
  const requestPending = new Set(myRequests.map(r => r.teamId));
  res.json(matches.map(t => ({
    id: t.id,
    name: t.name,
    memberCount: countByTeam.get(t.id) ?? 0,
    alreadyMember: isMember.has(t.id),
    requestPending: requestPending.has(t.id),
  })));
});

/**
 * POST /api/teams/:id/request-join — ask the head coach to let you in.
 * Used when a user finds a team by name (search) but doesn't have an invite code.
 * Idempotent: returns `{ status: "already-member" | "pending" }`.
 */
router.post("/:id/request-join", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamId));
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  const [existingMembership] = await db.select().from(teamMembersTable).where(
    and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, teamId)),
  );
  if (existingMembership) {
    res.json({ status: "already-member" as const });
    return;
  }
  await db
    .insert(teamJoinRequestsTable)
    .values({ teamId, userId })
    .onConflictDoNothing();
  res.json({ status: "pending" as const });
});

/** DELETE /api/teams/:id/request-join — cancel my own pending join request. */
router.delete("/:id/request-join", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  await db.delete(teamJoinRequestsTable).where(
    and(eq(teamJoinRequestsTable.userId, userId), eq(teamJoinRequestsTable.teamId, teamId)),
  );
  res.json({ ok: true });
});

/** GET /api/teams/my-join-requests — list teams I've asked to join (still pending). */
router.get("/my-join-requests", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const rows = await db
    .select({
      teamId:    teamJoinRequestsTable.teamId,
      createdAt: teamJoinRequestsTable.createdAt,
      teamName:  teamsTable.name,
    })
    .from(teamJoinRequestsTable)
    .innerJoin(teamsTable, eq(teamJoinRequestsTable.teamId, teamsTable.id))
    .where(eq(teamJoinRequestsTable.userId, userId))
    .orderBy(asc(teamJoinRequestsTable.createdAt));
  res.json(rows);
});

/**
 * GET /api/teams/:id/join-requests — head coach lists pending requests for their team.
 * Returns each requester's display name + avatar so the coach can decide.
 */
router.get("/:id/join-requests", requireAuth, async (req, res) => {
  const callerId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamId));
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  if (team.createdBy !== callerId) {
    res.status(403).json({ error: "Only the head coach can view join requests" });
    return;
  }
  const rows = await db
    .select({
      userId:      teamJoinRequestsTable.userId,
      createdAt:   teamJoinRequestsTable.createdAt,
      displayName: usersTable.displayName,
    })
    .from(teamJoinRequestsTable)
    .innerJoin(usersTable, eq(teamJoinRequestsTable.userId, usersTable.clerkUserId))
    .where(eq(teamJoinRequestsTable.teamId, teamId))
    .orderBy(asc(teamJoinRequestsTable.createdAt));
  res.json(rows);
});

/** POST /api/teams/:id/join-requests/:userId/approve — head coach approves a pending request. */
router.post("/:id/join-requests/:userId/approve", requireAuth, async (req, res) => {
  const callerId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  const targetId = req.params.userId as string;
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamId));
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  if (team.createdBy !== callerId) {
    res.status(403).json({ error: "Only the head coach can approve join requests" });
    return;
  }
  const [request] = await db.select().from(teamJoinRequestsTable).where(
    and(eq(teamJoinRequestsTable.teamId, teamId), eq(teamJoinRequestsTable.userId, targetId)),
  );
  if (!request) {
    res.status(404).json({ error: "No pending request from that user" });
    return;
  }
  await db.insert(teamMembersTable).values({ teamId, userId: targetId, role: "athlete" }).onConflictDoNothing();
  await db.delete(teamJoinRequestsTable).where(
    and(eq(teamJoinRequestsTable.teamId, teamId), eq(teamJoinRequestsTable.userId, targetId)),
  );
  // If they didn't have an active team, make this one active.
  const [target] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, targetId));
  if (target && !target.teamId) {
    await db.update(usersTable).set({ teamId }).where(eq(usersTable.clerkUserId, targetId));
  }
  res.json({ ok: true });
});

/** DELETE /api/teams/:id/join-requests/:userId — head coach denies (or removes) a pending request. */
router.delete("/:id/join-requests/:userId", requireAuth, async (req, res) => {
  const callerId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  const targetId = req.params.userId as string;
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamId));
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  if (team.createdBy !== callerId) {
    res.status(403).json({ error: "Only the head coach can deny join requests" });
    return;
  }
  await db.delete(teamJoinRequestsTable).where(
    and(eq(teamJoinRequestsTable.teamId, teamId), eq(teamJoinRequestsTable.userId, targetId)),
  );
  res.json({ ok: true });
});

/**
 * PATCH /api/teams/:id/members/:userId/role — head coach assigns a member's per-team role.
 * Only the team creator (head coach) may call this. The head coach's own role cannot be
 * changed away from "coach"; transfer ownership first.
 */
router.patch("/:id/members/:userId/role", requireAuth, async (req, res) => {
  const callerId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  const targetId = req.params.userId as string;
  const { role: rawRole } = req.body as { role: string };
  // Accept "rower" as a legacy alias for "athlete".
  const role = rawRole === "rower" ? "athlete" : rawRole;
  if (role !== "athlete" && role !== "coach") {
    res.status(400).json({ error: "role must be athlete or coach" });
    return;
  }
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamId));
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  if (team.createdBy !== callerId) {
    res.status(403).json({ error: "Only the head coach can change member roles" });
    return;
  }
  if (targetId === team.createdBy && role !== "coach") {
    res.status(400).json({ error: "The head coach is always a coach — transfer ownership first" });
    return;
  }
  const [membership] = await db.select().from(teamMembersTable).where(
    and(eq(teamMembersTable.userId, targetId), eq(teamMembersTable.teamId, teamId)),
  );
  if (!membership) {
    res.status(404).json({ error: "User is not a member of that team" });
    return;
  }
  const [updated] = await db.update(teamMembersTable)
    .set({ role })
    .where(and(eq(teamMembersTable.userId, targetId), eq(teamMembersTable.teamId, teamId)))
    .returning();
  res.json(updated);
});

/**
 * POST /api/teams/:id/transfer-ownership — head coach hands the team over to another member.
 * The new head coach is auto-promoted to "coach"; the previous head coach keeps their
 * "coach" role but loses admin privileges (removing members, changing roles, transferring,
 * regenerating the invite code).
 */
router.post("/:id/transfer-ownership", requireAuth, async (req, res) => {
  const callerId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  const { userId: newOwnerId } = req.body as { userId: string };
  if (!newOwnerId) {
    res.status(400).json({ error: "userId required" });
    return;
  }
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamId));
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  if (team.createdBy !== callerId) {
    res.status(403).json({ error: "Only the current head coach can transfer ownership" });
    return;
  }
  if (newOwnerId === callerId) {
    res.status(400).json({ error: "You're already the head coach" });
    return;
  }
  const [targetMembership] = await db.select().from(teamMembersTable).where(
    and(eq(teamMembersTable.userId, newOwnerId), eq(teamMembersTable.teamId, teamId)),
  );
  if (!targetMembership) {
    res.status(400).json({ error: "New head coach must already be a team member" });
    return;
  }
  await db.update(teamsTable).set({ createdBy: newOwnerId }).where(eq(teamsTable.id, teamId));
  // Promote the new head coach to "coach" (they may have been a rower).
  await db.update(teamMembersTable)
    .set({ role: "coach" })
    .where(and(eq(teamMembersTable.userId, newOwnerId), eq(teamMembersTable.teamId, teamId)));
  res.json({ ok: true, teamId, newOwnerId });
});

/** DELETE /api/teams/:id/members/:userId — team creator removes a member. */
router.delete("/:id/members/:userId", requireAuth, async (req, res) => {
  const callerId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  const targetId = req.params.userId as string;
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamId));
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  if (team.createdBy !== callerId) {
    res.status(403).json({ error: "Only the team creator can remove members" });
    return;
  }
  if (targetId === team.createdBy) {
    res.status(400).json({ error: "The team creator cannot be removed" });
    return;
  }
  await db.delete(teamMembersTable).where(
    and(eq(teamMembersTable.userId, targetId), eq(teamMembersTable.teamId, teamId)),
  );
  // If the removed user's active team was this team, pick a fallback for them.
  const [target] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, targetId));
  if (target?.teamId === teamId) {
    const remaining = await db.select().from(teamMembersTable).where(eq(teamMembersTable.userId, targetId)).limit(1);
    await db.update(usersTable).set({ teamId: remaining[0]?.teamId ?? null }).where(eq(usersTable.clerkUserId, targetId));
  }
  res.json({ ok: true });
});

/** POST /api/teams/:id/regenerate-code — team creator rotates the invite code. */
router.post("/:id/regenerate-code", requireAuth, async (req, res) => {
  const callerId = (req as AuthedRequest).userId;
  const teamId = req.params.id as string;
  const [team] = await db.select().from(teamsTable).where(eq(teamsTable.id, teamId));
  if (!team) {
    res.status(404).json({ error: "Team not found" });
    return;
  }
  if (team.createdBy !== callerId) {
    res.status(403).json({ error: "Only the team creator can regenerate the invite code" });
    return;
  }
  // Loop in case of unique-constraint collision
  let newCode = makeCode();
  for (let i = 0; i < 5; i++) {
    const [clash] = await db.select().from(teamsTable).where(eq(teamsTable.inviteCode, newCode));
    if (!clash) break;
    newCode = makeCode();
  }
  const [updated] = await db.update(teamsTable).set({ inviteCode: newCode }).where(eq(teamsTable.id, teamId)).returning();
  res.json(updated);
});

/** GET /api/teams/sessions — coach: all sessions shared with the active team. */
router.get("/sessions", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  await ensureLegacyMembership(userId);
  const [me] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (!me?.teamId) {
    res.status(403).json({ error: "Not in a team" });
    return;
  }
  // Verify current membership of the active team before exposing shared sessions.
  const [membership] = await db.select().from(teamMembersTable).where(
    and(eq(teamMembersTable.userId, userId), eq(teamMembersTable.teamId, me.teamId)),
  );
  if (!membership) {
    res.status(403).json({ error: "Not a member of active team" });
    return;
  }
  // Only coaches (per-team role) and the head coach can see every team-mate's shared workouts.
  const [activeTeam] = await db.select().from(teamsTable).where(eq(teamsTable.id, me.teamId));
  const isHeadCoach = activeTeam?.createdBy === userId;
  const isCoach = membership.role === "coach";
  if (!isCoach && !isHeadCoach) {
    res.status(403).json({ error: "Only coaches can view team-shared sessions" });
    return;
  }
  const teamSessions = await db
    .select()
    .from(sessionsTable)
    .where(and(eq(sessionsTable.teamId, me.teamId), eq(sessionsTable.visibility, "team")));
  res.json(teamSessions);
});

export default router;
