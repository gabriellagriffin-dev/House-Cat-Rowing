import { pgTable, text, timestamp, integer } from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export type SidePreference = "port" | "starboard" | "either" | "n/a";
export type ExperienceLevel = "none" | "beginner" | "intermediate" | "advanced" | "elite";

export const rowerProfilesTable = pgTable("rower_profiles", {
  userId:           text("user_id").primaryKey(),        // FK -> users.clerk_user_id
  sweepExperience:  text("sweep_experience").notNull().default("none"),
  scullExperience:  text("scull_experience").notNull().default("none"),
  sidePreference:   text("side_preference").notNull().default("either"),  // sweep side pref
  yearsRowing:      integer("years_rowing"),
  height:           integer("height_cm"),
  weight:           integer("weight_kg"),
  bio:              text("bio").notNull().default(""),
  age:              integer("age"),
  pronouns:         text("pronouns").notNull().default(""),
  discipline:       text("discipline").notNull().default("both"),         // "sweep" | "scull" | "both" | "coxswain" | "coach"
  sex:              text("sex").notNull().default(""),                    // PRIVATE — never returned via /by-user
  avatarUrl:        text("avatar_url").notNull().default(""),             // data: URL (resized JPEG, ~256x256) — public
  tagline:          text("tagline").notNull().default(""),                // short line shown under the avatar — public
  // NOTE: height and weight are now treated as PRIVATE; the /by-user endpoint strips them.
  updatedAt:        timestamp("updated_at", { withTimezone: true }).notNull().defaultNow().$onUpdate(() => new Date()),
});

export const rowerTeamHistoryTable = pgTable("rower_team_history", {
  id:           text("id").primaryKey(),
  userId:       text("user_id").notNull(),                // FK -> users.clerk_user_id
  teamName:     text("team_name").notNull(),
  startYear:    integer("start_year"),
  endYear:      integer("end_year"),                       // null = current
  role:         text("role").notNull().default("rower"),  // "rower" | "coach" | "coxswain"
  notes:        text("notes").notNull().default(""),
  createdAt:    timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const insertRowerProfileSchema = createInsertSchema(rowerProfilesTable).omit({ updatedAt: true });
export type InsertRowerProfile = z.infer<typeof insertRowerProfileSchema>;
export type RowerProfile = typeof rowerProfilesTable.$inferSelect;

export const insertRowerTeamHistorySchema = createInsertSchema(rowerTeamHistoryTable).omit({ createdAt: true });
export type InsertRowerTeamHistory = z.infer<typeof insertRowerTeamHistorySchema>;
export type RowerTeamHistory = typeof rowerTeamHistoryTable.$inferSelect;
