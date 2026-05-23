import { pgTable, text, timestamp, primaryKey } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const teamsTable = pgTable("teams", {
  id:          text("id").primaryKey(),
  name:        text("name").notNull(),
  inviteCode:  text("invite_code").notNull().unique(),
  createdBy:   text("created_by").notNull(),   // clerkUserId of creator
  createdAt:   timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertTeamSchema = createInsertSchema(teamsTable).omit({ createdAt: true });
export type InsertTeam = z.infer<typeof insertTeamSchema>;
export type Team = typeof teamsTable.$inferSelect;

/**
 * Many-to-many: a user can belong to any number of teams.
 * `users.teamId` continues to point at the user's *active* team (used for
 * session sharing and the default crew-row team context).
 */
export const teamMembersTable = pgTable("team_members", {
  teamId:    text("team_id").notNull(),     // FK -> teams.id
  userId:    text("user_id").notNull(),     // FK -> users.clerk_user_id
  role:      text("role").notNull().default("athlete"),  // "athlete" | "coach" (legacy rows may say "rower" — treated as athlete)
  joinedAt:  timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
}, t => ({ pk: primaryKey({ columns: [t.teamId, t.userId] }) }));

export type TeamMember = typeof teamMembersTable.$inferSelect;

/**
 * Pending join requests. Created when a user finds a team via search but
 * doesn't have the invite code — the team's head coach must approve before
 * the user becomes a real member. A row's presence means "pending"; approval
 * deletes the row and inserts into team_members; denial just deletes the row.
 */
export const teamJoinRequestsTable = pgTable("team_join_requests", {
  teamId:    text("team_id").notNull(),    // FK -> teams.id
  userId:    text("user_id").notNull(),    // FK -> users.clerk_user_id
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => ({ pk: primaryKey({ columns: [t.teamId, t.userId] }) }));

export type TeamJoinRequest = typeof teamJoinRequestsTable.$inferSelect;
