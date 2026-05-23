import { Router } from "express";
import { eq, and, ne, ilike } from "drizzle-orm";
import { clerkClient } from "@clerk/express";
import { db, usersTable } from "@workspace/db";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

/** Email that is allowed to display the "Creator of app" badge. */
const CREATOR_EMAIL = "gabriella.griffin@gmail.com";

async function clerkEmailMatchesCreator(clerkUserId: string): Promise<boolean> {
  try {
    const u = await clerkClient.users.getUser(clerkUserId);
    const emails = (u.emailAddresses ?? []).map(e => e.emailAddress?.toLowerCase() ?? "");
    return emails.includes(CREATOR_EMAIL.toLowerCase());
  } catch {
    return false;
  }
}

/** GET /api/users/me — return current user (JIT create if first login) */
router.get("/me", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const existing = await db.select().from(usersTable).where(eq(usersTable.clerkUserId, userId));
  if (existing.length > 0) {
    const row = existing[0]!;
    // Reconcile isCreator with Clerk email (safe re-check every fetch; cheap).
    const shouldBeCreator = await clerkEmailMatchesCreator(userId);
    if (row.isCreator !== shouldBeCreator) {
      const [reconciled] = await db
        .update(usersTable)
        .set({ isCreator: shouldBeCreator, ...(shouldBeCreator ? {} : { creatorBadgeVisible: false }) })
        .where(eq(usersTable.clerkUserId, userId))
        .returning();
      res.json(reconciled);
      return;
    }
    res.json(row);
    return;
  }
  // First login — create record
  const isCreator = await clerkEmailMatchesCreator(userId);
  const [created] = await db.insert(usersTable).values({ clerkUserId: userId, isCreator }).returning();
  res.json(created);
});

/** PUT /api/users/me — update display name, role, or creator badge visibility */
router.put("/me", requireAuth, async (req, res) => {
  const userId = (req as AuthedRequest).userId;
  const { displayName, role, creatorBadgeVisible } = req.body as {
    displayName?: unknown; role?: string; creatorBadgeVisible?: boolean;
  };
  const updates: Partial<{ displayName: string; role: string; creatorBadgeVisible: boolean }> = {};
  if (displayName !== undefined) {
    if (typeof displayName !== "string") {
      res.status(400).json({ error: "displayName must be a string" });
      return;
    }
    const trimmed = displayName.trim().slice(0, 60);
    // Case-insensitive uniqueness check for display names. Only enforced for
    // non-empty names so the default "" assigned at signup doesn't collide
    // across users. Skip self so re-saving your own name (same casing) is a no-op.
    if (trimmed !== "") {
      const [clash] = await db
        .select({ id: usersTable.clerkUserId })
        .from(usersTable)
        .where(and(ilike(usersTable.displayName, trimmed), ne(usersTable.clerkUserId, userId)))
        .limit(1);
      if (clash) {
        res.status(409).json({ error: "That display name is already taken" });
        return;
      }
    }
    updates.displayName = trimmed;
  }
  if (role === "rower" || role === "coach") updates.role = role;
  if (typeof creatorBadgeVisible === "boolean") {
    // Only allow toggling if the signed-in user actually owns the creator email.
    const allowed = await clerkEmailMatchesCreator(userId);
    if (allowed) updates.creatorBadgeVisible = creatorBadgeVisible;
  }
  const [updated] = await db
    .update(usersTable)
    .set(updates)
    .where(eq(usersTable.clerkUserId, userId))
    .returning();
  res.json(updated);
});

export default router;
