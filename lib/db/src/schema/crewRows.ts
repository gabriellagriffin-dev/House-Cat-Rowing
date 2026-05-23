import { pgTable, text, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export type CrewMemberStatus = "invited" | "joined" | "declined";

/** A crew row = one shared on-water session linking multiple rowers' uploads. */
export const crewRowsTable = pgTable("crew_rows", {
  id:        text("id").primaryKey(),
  name:      text("name").notNull(),               // e.g. "Tuesday AM 4x"
  rowDate:   text("row_date").notNull().default(""), // ISO date string (yyyy-mm-dd)
  boatClass: text("boat_class").notNull().default(""), // e.g. "4x"
  notes:     text("notes").notNull().default(""),
  createdBy: text("created_by").notNull(),         // clerkUserId of organizer
  teamId:    text("team_id"),                      // optional team context
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One row per invited member. sessionId is set once they link an upload. */
export const crewRowMembersTable = pgTable("crew_row_members", {
  id:         text("id").primaryKey(),
  crewRowId:  text("crew_row_id").notNull(),
  userId:     text("user_id").notNull(),           // clerkUserId
  seat:       integer("seat").notNull().default(1),
  side:       text("side").notNull().default("sculling"), // "port" | "starboard" | "sculling"
  sessionId:  text("session_id"),                  // nullable until they link a session
  status:     text("status").notNull().default("invited"), // invited | joined | declined
  invitedAt:  timestamp("invited_at",  { withTimezone: true }).notNull().defaultNow(),
  joinedAt:   timestamp("joined_at",   { withTimezone: true }),
});

export const insertCrewRowSchema        = createInsertSchema(crewRowsTable).omit({ createdAt: true });
export const insertCrewRowMemberSchema  = createInsertSchema(crewRowMembersTable).omit({ invitedAt: true, joinedAt: true });
export type InsertCrewRow       = z.infer<typeof insertCrewRowSchema>;
export type InsertCrewRowMember = z.infer<typeof insertCrewRowMemberSchema>;
export type CrewRow       = typeof crewRowsTable.$inferSelect;
export type CrewRowMember = typeof crewRowMembersTable.$inferSelect;
