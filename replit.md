# House Cat Rowing

A rowing performance analysis app (formerly "Rowing Analyzer") where users upload Excel accelerometer files from boat/oar sensors and get detailed insights — stroke rate, catch/finish angles, rest detection, fatigue trends, and team sharing. Internal workspace package names still use `rowing-analyzer` / `rowing-mobile` — only the user-visible product name changed.

## Run & Operate

- `pnpm --filter @workspace/api-server run dev` — run the API server (port 5000)
- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- Required env: `DATABASE_URL` — Postgres connection string

## Stack

- pnpm workspaces, Node.js 24, TypeScript 5.9
- API: Express 5
- DB: PostgreSQL + Drizzle ORM
- Auth: Clerk (cookie-based for web, proxy at `/api/__clerk`)
- Validation: Zod (`zod/v4`), `drizzle-zod`
- Frontend: React + Vite + Tailwind v4 + shadcn/ui + Recharts
- Build: esbuild (CJS bundle)

## Where things live

- `artifacts/rowing-analyzer/src/pages/Analyzer.tsx` — main analyzer component (all browser-side analysis); `synthesizeFullFromLegacy()` rebuilds a full-dashboard snapshot from the slim legacy `series+scalars` so pre-snapshot past workouts still render the SAME dashboard (raw-waveform-only cards show "—")
- `artifacts/rowing-analyzer/src/pages/Landing.tsx` — public landing page
- `artifacts/rowing-analyzer/src/pages/Methodology.tsx` — `/methodology` route: full glossary of every dashboard metric with the exact math (formulas kept in sync with Analyzer.tsx)
- `artifacts/rowing-analyzer/src/components/UserMenu.tsx` — user profile dropdown
- `artifacts/rowing-analyzer/src/components/TeamPanel.tsx` — team create/join/view UI
- `artifacts/rowing-analyzer/src/components/CoachPanel.tsx` — head-coach-only tab listing members of owned teams with their public profiles + shared-workout summary
- `artifacts/rowing-analyzer/src/lib/api.ts` — typed API client helpers
- `artifacts/rowing-analyzer/src/lib/boatConfigStorage.ts` — localStorage helpers for last-used boat config + named presets
- `artifacts/rowing-analyzer/src/components/CrewRowsPanel.tsx` — crew row create/invite + comparison view (KPIs, overlay charts, sync score)
- `artifacts/rowing-analyzer/src/components/RowerProfileDialog.tsx` — rower profile modal (experience, side pref, team history)
- `artifacts/rowing-analyzer/src/components/LiveRowPanel.tsx` — Live Row tab: pairs Bluetooth sensors per boat-config slot, records raw packets, downloads capture as JSON
- `artifacts/rowing-analyzer/src/lib/liveBluetooth.ts` — Web Bluetooth helpers (feature detect, picker, auto-subscribe to notify/indicate chars, byte/numeric parsing)
- `artifacts/api-server/src/routes/` — Express routes (users, rower-profile, teams, sessions, crew-rows, health)
- `artifacts/api-server/src/middlewares/` — Clerk auth middleware + requireAuth
- `lib/db/src/schema/` — Drizzle tables: users, teams, sessions, crewRows + crewRowMembers, rowerProfiles + rowerTeamHistory

## Architecture decisions

- Raw accelerometer waveform stays in the browser only; the **persisted summary** now also carries a `full` dashboard snapshot — the computed `stats` object plus the same downsampled `chartData` (~3000 pts) and `scatterData` (~1000 pts) the live dashboard already renders against, plus `deviceLabels` + FIT/NK metas when attached. Re-opening a past workout uses that snapshot to render the IDENTICAL full dashboard (KPIs, Workout Breakdown, Consistency, Catch/Finish, Oar Pitch & Feather, Boat Run/Sync, Session Insights, Pieces, Popup Log, raw axes, sensor correlation, Detected Strokes table) without storing the multi-MB raw waveform. Legacy saves without `full` still fall back to the slim read-only viewer.
- Rest detection uses ONLY the boat sensor (device 1 / stroke coach) as the activity signal; a 70th-percentile reference avoids sessions with long rest dragging the threshold down
- Device time-sync: in interleaved files, device 2 rows are matched to device 1 by timestamp (binary search, 0.5 s window) instead of by index — handles different sampling rates and dropped samples
- Oar handle pitch / feather detection is accelerometer-only (no gyro on oar): per stroke we measure handle pitch at catch + finish from the gravity component on the oar's vertical axis, tap-down as max additional pitch in 0.35 s after finish, and feather angle from cos⁻¹(|v|_recovery / |v|_drive). The vertical-axis signal uses its own **short ~0.12 s low-pass (`lpFast`)** — NOT the 1.5 s `lp` used for the swing-angle horizontals — because a stroke cycle is only 2–3 s and the 1.5 s window smears squared-drive and feathered-recovery samples together, collapsing the real ~90° rotation to ~15–20°. Whole pass is gated by `s2magStd > 0.5` — if the oar sensor wasn't live the cards render `—` instead of fabricated 90° values. Feather uses a `-1` sentinel so skipped strokes don't pollute the session average
- Clerk auth is cookie-based for the web; no Bearer tokens needed on browser API calls
- Sessions are upserted by id (check-then-insert/update) because Drizzle's `.onConflictDoUpdate` has a type-inference issue with text primary keys

## Product

- Public landing page → Clerk sign-in/sign-up → /app (analyzer)
- **Upload tab**: boat config + description + Excel drag-drop; auto-saves summary on upload when signed in. After upload the full analyzer dashboard opens directly (the old in-session "Workouts" list tab was removed — Past Workouts covers persisted sessions and avoids the duplicate UI)
- **Trends & Diagnostics tab**: comparison table + trend charts across all sessions
- **Coach tab** (visible to any user with `team_members.role = "coach"` on at least one team — i.e., the head coach of a team they created, OR a regular member promoted to coach by a head coach): expandable list of every member of each coachable team, showing the **public** rower profile (`getPublicRowerProfile` strips height/weight/sex) plus per-member shared-workout count and total duration. Private fields are intentionally redacted by the server, not just hidden in the UI.
- **Team tab**: single tab with a Members / Team Rows sub-toggle.
  - *Members* (TeamPanel): users can belong to multiple teams (`team_members` table; `users.teamId` is the **active team** used for session sharing and crew-row scoping). Panel lists every team you're on with its invite code + members, "Set active" toggle, and "Leave" button; Create + Join cards always available; a **Search** card lets users find any team by name and send a **join request** to its head coach (no invite code needed). Pending requests appear on the requester's Team tab (with Cancel) and on each owned team's panel for the head coach (with Approve/Deny). Approval inserts the user into `team_members` as athlete and clears the request; denial just clears it. Backed by the `team_join_requests` table (composite PK `team_id`+`user_id`). The team creator is the **head coach** (one per team) and gets `team_members.role = "coach"` automatically. New joiners default to `role = "athlete"`. The head coach is the only person who can: promote/demote members between **athlete** and **coach**, remove members, regenerate the invite code, or transfer the head-coach seat to another member. Transferring ownership demotes the previous head coach to a regular coach. A team can have many coaches and many athletes but only one head coach. Per-team role display in ProfilePanel is read-only — head-coach controls it. Promoting a member to "coach" grants them access to the **Coach tab** (shared workout / sync data of every team member). Legacy rows with `role = "rower"` are treated as athletes everywhere (server accepts "rower" as an alias on PATCH for safety; existing rows were migrated to "athlete").
  - *Team Rows* (CrewRowsPanel, API still `/api/crew-rows`): organizer invites team-mates → each member links their saved session → comparison view shows per-rower KPIs, overlayed stroke-rate / catch / finish charts, and a 0–100 sync score (catch + finish + stroke-rate + symmetry alignment) with improvement suggestions targeting the weakest two components. Team-mates must be on the same team.
- **Live Row tab**: pairs Bluetooth boat/oar/stroke-coach sensors via Web Bluetooth (Chrome/Edge/Opera only; Safari/iOS fallback message), shows live packet count + hex/numeric preview per device slot derived from the active boat config; Start/Stop recording downloads a JSON capture (`live-row-<iso>.json`) and emits a toast — protocol decoding to a full session is a follow-up
- User menu: display name + role (Rower / Coach) editable inline; rowers also get a **Rower profile** dialog (sweep + sculling experience levels, side preference, years rowing, height/weight, bio, and a list of teams/clubs they've rowed for with start/end years)
- Profile: avatar photo (uploaded image is client-side cropped to a square and resized to ~256px JPEG, stored as a data URL in `rower_profiles.avatar_url`, capped at ~200KB) plus a short `tagline` (≤80 chars, e.g. "CEO of House Cat Rowing") shown under the photo. Both fields are public and shown on the teammate profile dialog and in the Coach tab member rows.

## User preferences

- Rest detection should use boat sensor (stroke coach) as PRIMARY signal — never an average across boat+oar. Oar sensor may AUGMENT (union additional rest segments) when its feather/tap-down cycle is missing on consecutive strokes, but it never replaces or dilutes the boat-sensor decision.
- Device sync must be timestamp-based, not index-based

## Gotchas

- `tailwindcss({ optimize: false })` in vite.config.ts is required — prevents Clerk theme CSS from being reordered in prod builds
- `@layer theme, base, clerk, components, utilities` must precede `@import "tailwindcss"` in index.css
- DB push: `pnpm --filter @workspace/db run push` — use `push-force` if column conflicts arise
- The API server builds with esbuild, so typecheck errors don't block the runtime — always run `pnpm run typecheck` to verify

## Pointers

- See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details
- See the `clerk-auth` skill for Clerk setup and customization details
