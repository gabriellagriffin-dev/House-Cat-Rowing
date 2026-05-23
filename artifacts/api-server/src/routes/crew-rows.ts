import { Router } from "express";
import { eq, and, inArray, or } from "drizzle-orm";
import {
  db,
  crewRowsTable,
  crewRowMembersTable,
  sessionsTable,
  usersTable,
  teamMembersTable,
} from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

/** GET /api/crew-rows — list crew rows I'm part of (organizer or invited). */
router.get("/", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  // Memberships for me
  const myMemberships = await db
    .select()
    .from(crewRowMembersTable)
    .where(eq(crewRowMembersTable.userId, userId));
  const ids = new Set(myMemberships.map(m => m.crewRowId));
  // Crew rows I organized (in case I haven't added myself yet)
  const organized = await db
    .select()
    .from(crewRowsTable)
    .where(eq(crewRowsTable.createdBy, userId));
  organized.forEach(c => ids.add(c.id));
  if (ids.size === 0) {
    res.json([]);
    return;
  }
  const rows = await db
    .select()
    .from(crewRowsTable)
    .where(inArray(crewRowsTable.id, Array.from(ids)));
  res.json(rows);
});

/** GET /api/crew-rows/:id — full detail: crew row + members (+ user display names + linked session summaries). */
router.get("/:id", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  const [crew] = await db.select().from(crewRowsTable).where(eq(crewRowsTable.id, id));
  if (!crew) {
    res.status(404).json({ error: "Team row not found" });
    return;
  }
  const members = await db
    .select()
    .from(crewRowMembersTable)
    .where(eq(crewRowMembersTable.crewRowId, id));
  // Authorize: must be organizer or one of the members
  const amMember = members.some(m => m.userId === userId);
  if (crew.createdBy !== userId && !amMember) {
    res.status(403).json({ error: "Not authorized to view this team row" });
    return;
  }
  // Resolve users
  const userIds = Array.from(new Set(members.map(m => m.userId).concat(crew.createdBy)));
  const users = userIds.length
    ? await db.select().from(usersTable).where(inArray(usersTable.clerkUserId, userIds))
    : [];
  // Resolve linked sessions (only those joined with sessionId set)
  const sessionIds = members.map(m => m.sessionId).filter((s): s is string => !!s);
  const sessions = sessionIds.length
    ? await db.select().from(sessionsTable).where(inArray(sessionsTable.id, sessionIds))
    : [];
  res.json({ crew, members, users, sessions });
});

/** POST /api/crew-rows — create a crew row. Body: { name, rowDate?, boatClass?, notes?, invites?: [{userId, seat, side}] } */
router.post("/", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const { name, rowDate, boatClass, notes, invites } = req.body as {
    name: string;
    rowDate?: string;
    boatClass?: string;
    notes?: string;
    invites?: { userId: string; seat: number; side: string }[];
  };
  if (!name?.trim()) {
    res.status(400).json({ error: "Name required" });
    return;
  }
  const [me] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  const id = crypto.randomUUID();
  const [crew] = await db
    .insert(crewRowsTable)
    .values({
      id,
      name: name.trim(),
      rowDate: rowDate ?? "",
      boatClass: boatClass ?? "",
      notes: notes ?? "",
      createdBy: userId,
      teamId: me?.teamId ?? null,
    })
    .returning();
  // Auto-add organizer as a joined member (seat/side defaults until they link a session)
  await db.insert(crewRowMembersTable).values({
    id: crypto.randomUUID(),
    crewRowId: id,
    userId,
    seat: 1,
    side: "sculling",
    status: "joined",
    joinedAt: new Date(),
  });
  // Add invites — only team-mates of the organizer on the crew row's team
  if (invites?.length && me?.teamId) {
    const teamMates = await db
      .select()
      .from(teamMembersTable)
      .where(and(
        eq(teamMembersTable.teamId, me.teamId),
        inArray(teamMembersTable.userId, invites.map(i => i.userId)),
      ));
    const validSet = new Set(teamMates.map(m => m.userId));
    const rows = invites
      .filter(i => validSet.has(i.userId) && i.userId !== userId)
      .map(i => ({
        id: crypto.randomUUID(),
        crewRowId: id,
        userId: i.userId,
        seat: Math.max(1, Math.min(8, Math.floor(i.seat ?? 1))),
        side: ["port", "starboard", "sculling"].includes(i.side) ? i.side : "sculling",
        status: "invited" as const,
      }));
    if (rows.length) await db.insert(crewRowMembersTable).values(rows);
  }
  res.json(crew);
});

/** POST /api/crew-rows/:id/invite — invite a team member by userId. Body: { userId, seat, side } */
router.post("/:id/invite", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  const { userId: inviteeId, seat, side } = req.body as {
    userId: string;
    seat?: number;
    side?: string;
  };
  const [crew] = await db.select().from(crewRowsTable).where(eq(crewRowsTable.id, id));
  if (!crew) {
    res.status(404).json({ error: "Team row not found" });
    return;
  }
  if (crew.createdBy !== userId) {
    res.status(403).json({ error: "Only the organizer can invite" });
    return;
  }
  if (!inviteeId) {
    res.status(400).json({ error: "userId required" });
    return;
  }
  const [target] = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, inviteeId));
  if (!target) {
    res.status(404).json({ error: "User not found" });
    return;
  }
  // Enforce: both organizer and invitee must be current members of the crew row's team.
  if (!crew.teamId) {
    res.status(400).json({ error: "Team row has no team" });
    return;
  }
  const sharedMembers = await db
    .select()
    .from(teamMembersTable)
    .where(and(
      eq(teamMembersTable.teamId, crew.teamId),
      inArray(teamMembersTable.userId, [userId, inviteeId]),
    ));
  const memberSet = new Set(sharedMembers.map(m => m.userId));
  if (!memberSet.has(userId) || !memberSet.has(inviteeId)) {
    res.status(403).json({ error: "Both you and the invitee must be on this team row's team" });
    return;
  }
  // Reject duplicates
  const existing = await db
    .select()
    .from(crewRowMembersTable)
    .where(and(eq(crewRowMembersTable.crewRowId, id), eq(crewRowMembersTable.userId, inviteeId)));
  if (existing.length > 0) {
    res.status(409).json({ error: "Already invited" });
    return;
  }
  const [row] = await db
    .insert(crewRowMembersTable)
    .values({
      id: crypto.randomUUID(),
      crewRowId: id,
      userId: inviteeId,
      seat: Math.max(1, Math.min(8, Math.floor(seat ?? 1))),
      side: side && ["port", "starboard", "sculling"].includes(side) ? side : "sculling",
      status: "invited",
    })
    .returning();
  res.json(row);
});

/** POST /api/crew-rows/:id/respond — accept or decline. Body: { accept: boolean, sessionId?, seat?, side? } */
router.post("/:id/respond", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  const { accept, sessionId, seat, side } = req.body as {
    accept: boolean;
    sessionId?: string;
    seat?: number;
    side?: string;
  };
  const [member] = await db
    .select()
    .from(crewRowMembersTable)
    .where(and(eq(crewRowMembersTable.crewRowId, id), eq(crewRowMembersTable.userId, userId)));
  if (!member) {
    res.status(404).json({ error: "Invitation not found" });
    return;
  }
  if (!accept) {
    const [updated] = await db
      .update(crewRowMembersTable)
      .set({ status: "declined", sessionId: null })
      .where(eq(crewRowMembersTable.id, member.id))
      .returning();
    res.json(updated);
    return;
  }
  // Accepting: validate sessionId belongs to me if provided
  if (sessionId) {
    const [s] = await db
      .select()
      .from(sessionsTable)
      .where(and(eq(sessionsTable.id, sessionId), eq(sessionsTable.userId, userId)));
    if (!s) {
      res.status(400).json({ error: "Session not found or not yours" });
      return;
    }
  }
  const [updated] = await db
    .update(crewRowMembersTable)
    .set({
      status: "joined",
      sessionId: sessionId ?? member.sessionId ?? null,
      seat: seat !== undefined ? Math.max(1, Math.min(8, Math.floor(seat))) : member.seat,
      side: side && ["port", "starboard", "sculling"].includes(side) ? side : member.side,
      joinedAt: new Date(),
    })
    .where(eq(crewRowMembersTable.id, member.id))
    .returning();
  res.json(updated);
});

/** POST /api/crew-rows/:id/link-session — change which of my sessions is linked. Body: { sessionId } */
router.post("/:id/link-session", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  const { sessionId } = req.body as { sessionId: string | null };
  const [member] = await db
    .select()
    .from(crewRowMembersTable)
    .where(and(eq(crewRowMembersTable.crewRowId, id), eq(crewRowMembersTable.userId, userId)));
  if (!member) {
    res.status(404).json({ error: "Not a member of this team row" });
    return;
  }
  if (sessionId) {
    const [s] = await db
      .select()
      .from(sessionsTable)
      .where(and(eq(sessionsTable.id, sessionId), eq(sessionsTable.userId, userId)));
    if (!s) {
      res.status(400).json({ error: "Session not found or not yours" });
      return;
    }
  }
  const [updated] = await db
    .update(crewRowMembersTable)
    .set({ sessionId, status: "joined", joinedAt: member.joinedAt ?? new Date() })
    .where(eq(crewRowMembersTable.id, member.id))
    .returning();
  res.json(updated);
});

/** DELETE /api/crew-rows/:id — organizer only */
router.delete("/:id", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  const [crew] = await db.select().from(crewRowsTable).where(eq(crewRowsTable.id, id));
  if (!crew) {
    res.status(404).json({ error: "Team row not found" });
    return;
  }
  if (crew.createdBy !== userId) {
    res.status(403).json({ error: "Only the organizer can delete" });
    return;
  }
  await db.delete(crewRowMembersTable).where(eq(crewRowMembersTable.crewRowId, id));
  await db.delete(crewRowsTable).where(eq(crewRowsTable.id, id));
  res.json({ ok: true });
});

/** DELETE /api/crew-rows/:id/members/:memberUserId — organizer removes a member, or member removes self */
router.delete("/:id/members/:memberUserId", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const id = req.params.id as string;
  const memberUserId = req.params.memberUserId as string;
  const [crew] = await db.select().from(crewRowsTable).where(eq(crewRowsTable.id, id));
  if (!crew) {
    res.status(404).json({ error: "Team row not found" });
    return;
  }
  if (crew.createdBy !== userId && memberUserId !== userId) {
    res.status(403).json({ error: "Not authorized" });
    return;
  }
  await db
    .delete(crewRowMembersTable)
    .where(and(eq(crewRowMembersTable.crewRowId, id), eq(crewRowMembersTable.userId, memberUserId)));
  res.json({ ok: true });
});

// silence unused import warning for `or`
void or;

export default router;
