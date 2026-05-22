import { pgTable, text, timestamp, integer, jsonb } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export type SessionVisibility = "private" | "team";

export const sessionsTable = pgTable("sessions", {
  id:           text("id").primaryKey(),
  userId:       text("user_id").notNull(),      // clerkUserId
  teamId:       text("team_id"),                // snapshot of user's team at save time
  fileName:     text("file_name").notNull(),
  description:  text("description").notNull().default(""),
  boatConfig:   jsonb("boat_config").notNull(),
  summary:      jsonb("summary").notNull(),     // { duration, strokeCount, avgRate }
  visibility:   text("visibility").notNull().default("private"),  // "private" | "team"
  dataPoints:   integer("data_points").notNull().default(0),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertSessionSchema = createInsertSchema(sessionsTable).omit({ createdAt: true });
export type InsertSession = z.infer<typeof insertSessionSchema>;
export type Session = typeof sessionsTable.$inferSelect;
