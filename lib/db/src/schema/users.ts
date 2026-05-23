import { pgTable, text, timestamp, boolean } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export type UserRole = "rower" | "coach";

export const usersTable = pgTable("users", {
  clerkUserId: text("clerk_user_id").primaryKey(),
  displayName:  text("display_name").notNull().default(""),
  role:         text("role").notNull().default("rower"),   // "rower" | "coach"
  teamId:       text("team_id"),                           // FK to teams.id (nullable)
  isCreator:    boolean("is_creator").notNull().default(false),         // server-set: matches creator email
  creatorBadgeVisible: boolean("creator_badge_visible").notNull().default(false), // user opt-in to display "Creator of app" badge
  adminNotes:   text("admin_notes").notNull().default(""),                // creator-only freeform notes (gated by isCreator at API)
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt:    timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const insertUserSchema = createInsertSchema(usersTable).omit({ createdAt: true, updatedAt: true });
export type InsertUser = z.infer<typeof insertUserSchema>;
export type User = typeof usersTable.$inferSelect;
