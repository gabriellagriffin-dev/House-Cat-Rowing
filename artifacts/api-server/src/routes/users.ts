import { Router } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

/** GET /api/users/me — return current user (JIT create if first login) */
router.get("/me", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const existing = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (existing.length > 0) {
    res.json(existing[0]);
    return;
  }
  // First login — create record
  const [created] = await db.insert(usersTable).values({ clerkUserId: userId }).returning();
  res.json(created);
});

/** PUT /api/users/me — update display name or role */
router.put("/me", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const { displayName, role } = req.body as { displayName?: string; role?: string };
  const updates: Partial<{ displayName: string; role: string }> = {};
  if (displayName !== undefined) updates.displayName = displayName;
  if (role === "rower" || role === "coach") updates.role = role;
  const [updated] = await db
    .update(usersTable)
    .set(updates)
    .where(eq(usersTable.clerkUserId, userId))
    .returning();
  res.json(updated);
});

export default router;
