import { useLocation } from "wouter";
import {
  Activity, UploadCloud, FileSpreadsheet, Settings2, BarChart3,
  Users, Bluetooth, Watch, Clock, Share2, ShieldCheck, HelpCircle, ArrowRight,
  Anchor, Wrench,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { METHODOLOGY_SECTIONS } from "@/pages/Methodology";
import { Sigma } from "lucide-react";

export default function About() {
  const [, setLocation] = useLocation();

  const sections = [
    {
      icon: UploadCloud,
      title: "1. Upload a session",
      body: (
        <>
          Open the <b>Upload</b> tab, drag-and-drop your Excel file (<code>.xlsx</code> or <code>.xls</code>) exported from your boat / oar sensors, and the analyzer dashboard opens right away.
          Optionally attach a Garmin <code>.fit</code> file from the session header to layer in heart-rate, GPS pace and watch stroke-rate.
          When you're signed in the session summary (duration, stroke count, average rate, boat config) auto-saves — the raw waveform stays in your browser only.
        </>
      ),
    },
    {
      icon: Settings2,
      title: "2. Configure your boat",
      body: (
        <>
          Before (or after) upload, set your <b>boat class</b> (1x, 2-, 4+, 8+, etc.), <b>rigging side</b> per seat, and which sensor maps to which oar / boat slot.
          Save common setups as named <b>presets</b> so a quick click re-applies them next time. The boat config is stored with each saved session and used by the team-row comparison view.
        </>
      ),
    },
    {
      icon: BarChart3,
      title: "3. Read your dashboard",
      body: (
        <>
          The dashboard shows total / active / rest time, stroke count, average rate, catch & finish angles, drive-recovery ratio and consistency scores up top, then deep-dive charts below:
          stroke-rate over time, per-stroke scatter, symmetry between port/starboard, force curves, and rest-segment detection (using only the boat / stroke-coach sensor so long rest doesn't drag the threshold down).
        </>
      ),
    },
    {
      icon: Clock,
      title: "4. Zoom into any time window",
      body: (
        <>
          Use the <b>Analysis window</b> card at the top of the dashboard to slice the session — type <code>M:SS</code> times into <i>From</i> and <i>To</i>, or pick a preset
          (First 5 min, Last 5 min, Middle half). Every KPI, chart and CSV export below it recomputes against just that slice. Click <i>Show full session</i> to clear.
        </>
      ),
    },
    {
      icon: BarChart3,
      title: "5. Compare across sessions",
      body: (
        <>
          The <b>Trends & Diagnostics</b> tab pulls every saved session into a single table and a set of trend charts so you can spot fatigue patterns, rate drift, or improvement across weeks of training.
        </>
      ),
    },
    {
      icon: Users,
      title: "6. Join a team & share",
      body: (
        <>
          The <b>Teams</b> tab has two parts. <i>Members</i> lets you create a team or join one with an invite code, switch between multiple teams, and choose which is the <b>active team</b> for sharing.
          When a session is shared, every coach on your active team can see it. <i>Team Rows</i> lets an organiser invite team-mates into one boat — each member links their saved session and you get a per-rower comparison: overlay charts, sync score (0–100) and suggestions for the two weakest components.
        </>
      ),
    },
    {
      icon: Bluetooth,
      title: "7. Live Row (Bluetooth)",
      body: (
        <>
          On supported browsers (Chrome / Edge / Opera on desktop or Android) the <b>Live Row</b> tab pairs Bluetooth boat / oar / stroke-coach sensors directly, shows live packet counts and a hex/numeric preview, and lets you record a capture as a JSON file.
          Safari / iOS doesn't expose Web Bluetooth so this tab shows a fallback message there.
        </>
      ),
    },
    {
      icon: Watch,
      title: "Sensor & file formats supported",
      body: (
        <>
          <b>Excel exports</b> from common boat / oar accelerometer kits with timestamps and either combined or interleaved device rows. The analyzer auto-detects which column is which and time-syncs interleaved files
          by timestamp (not by row index), so different sampling rates and dropped samples handle correctly.
          <br /><br />
          <b>Garmin FIT</b> files can be attached to any session for heart-rate, GPS pace, and watch stroke-rate.
        </>
      ),
    },
    {
      icon: ShieldCheck,
      title: "Privacy & what gets saved",
      body: (
        <>
          Only the summary of each session is stored on our server (duration, stroke count, average rate, your boat config and description).
          The raw accelerometer waveform never leaves your browser. Sharing with a team is opt-in per session and only sends the summary, not the raw data.
        </>
      ),
    },
    {
      icon: Share2,
      title: "Your profile",
      body: (
        <>
          The user menu (top-right) lets you set your <b>display name</b> and <b>role</b> (Rower or Coach). Rowers also get a <b>Rower profile</b> dialog for sweep / sculling experience, side preference, height, weight, bio and a list of clubs you've rowed for.
          Coaches automatically see all sessions shared with their active team.
        </>
      ),
    },
  ];

  const tips = [
    "If a session's rest detection looks off, double-check that sensor 1 (the boat / stroke-coach sensor) is mapped correctly in your boat config — rest detection uses only that signal.",
    "Big files (>10 MB) can take a few seconds to parse — the browser does all the heavy lifting.",
    "Save your common rigging as a preset so race-day setup is one click.",
    "The Analysis window also affects CSV export — slice first, then export to share just that piece with a coach.",
  ];

  return (
    <div className="min-h-screen flex flex-col" style={{ background: "linear-gradient(135deg, #f0fafa 0%, #e6f7f5 40%, #eaf5f0 100%)" }}>
      <header className="border-b backdrop-blur-sm sticky top-0 z-10" style={{ background: "rgba(255,255,255,0.85)" }}>
        <div className="container mx-auto px-4 h-14 flex items-center justify-between">
          <button onClick={() => setLocation("/")} className="flex items-center gap-2">
            <Activity className="text-primary h-5 w-5" />
            <span className="font-bold text-foreground">House Cat Rowing</span>
          </button>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setLocation("/")}>Home</Button>
            <Button size="sm" onClick={() => setLocation("/app")}>Open app <ArrowRight className="h-4 w-4 ml-1" /></Button>
          </div>
        </div>
      </header>

      <main className="flex-1 container mx-auto px-4 py-12 max-w-4xl">
        <div className="text-center space-y-3 mb-10">
          <div className="inline-flex items-center gap-2 text-sm font-medium px-3 py-1.5 rounded-full border"
            style={{ background: "hsl(186 82% 32% / 0.08)", color: "hsl(186 82% 28%)", borderColor: "hsl(186 82% 32% / 0.2)" }}>
            <HelpCircle className="h-3.5 w-3.5" /> How to use House Cat Rowing
          </div>
          <h1 className="text-4xl font-bold text-foreground tracking-tight">Everything you need to know</h1>
          <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
            A quick guided tour: upload a session file, configure your boat, read the dashboard, share with your team, and live-record from Bluetooth sensors.
          </p>
        </div>

        {/* Quick start strip */}
        <Card className="mb-8 border-primary/30">
          <CardContent className="p-5">
            <div className="flex items-center gap-2 mb-3">
              <FileSpreadsheet className="h-4 w-4 text-primary" />
              <span className="font-semibold text-sm uppercase tracking-wide text-primary">Quick start</span>
            </div>
            <ol className="text-sm text-foreground space-y-1.5 list-decimal pl-5">
              <li>Sign in or create a free account.</li>
              <li>Go to the <b>Upload</b> tab and drop your sensor's Excel file.</li>
              <li>Pick your boat class and confirm which sensor is which.</li>
              <li>The dashboard opens automatically with every metric, chart and segment view.</li>
              <li>Optional: create or join a team, then share the session with your coach.</li>
            </ol>
          </CardContent>
        </Card>

        {/* Sensor placement */}
        <div className="mb-8">
          <div className="flex items-center gap-2 mb-3">
            <Wrench className="h-5 w-5 text-primary" />
            <h2 className="text-xl font-bold text-foreground">Where to put the sensors</h2>
          </div>
          <p className="text-sm text-muted-foreground mb-4">
            Sensor placement matters — both for clean data and to avoid the sensor getting bumped mid-stroke. Follow these rules and the analyzer's catch / finish / symmetry math will line up correctly.
          </p>

          <div className="grid md:grid-cols-2 gap-4">
            {/* Boat sensor */}
            <Card>
              <CardContent className="p-5">
                <div className="flex items-center gap-2 mb-2">
                  <Anchor className="h-4 w-4 text-primary" />
                  <h3 className="font-semibold text-foreground">Boat sensor</h3>
                </div>
                <p className="text-sm text-muted-foreground leading-relaxed mb-3">
                  Mount it in the <b>centre of your rigger</b> — the middle bar that runs across the boat, not on a pin or sax board. Centring it on the rigger keeps the boat / stroke-coach axis aligned with the boat's true fore-aft direction, which is what the rest-detection and stroke-rate code expects.
                </p>
                <ul className="text-xs text-muted-foreground space-y-1 list-disc pl-5">
                  <li>Flat, level surface — not tilted to one side.</li>
                  <li>Confirm in the boat config that the seat number matches the rigger you mounted it on.</li>
                  <li>One boat sensor per boat is enough.</li>
                </ul>
              </CardContent>
            </Card>

            {/* Sweep oar sensor */}
            <Card>
              <CardContent className="p-5">
                <div className="flex items-center gap-2 mb-2">
                  <Activity className="h-4 w-4 text-primary" />
                  <h3 className="font-semibold text-foreground">Oar sensor — sweep</h3>
                </div>
                <p className="text-sm text-muted-foreground leading-relaxed mb-3">
                  Place the sensor on the loom (shaft) <b>between your two hands, as close to the outside hand as you can</b> without it interfering with your grip. The outside hand stays still relative to the loom, so the sensor moves with the oar instead of with your inside hand's roll.
                </p>
                <ul className="text-xs text-muted-foreground space-y-1 list-disc pl-5">
                  <li>Sensor's long axis aligned with the oar shaft.</li>
                  <li>Far enough inboard that the outside hand doesn't slap it on the recovery.</li>
                  <li>Same side each session so the catch/finish angles stay comparable.</li>
                </ul>
              </CardContent>
            </Card>

            {/* Sculling oar sensors */}
            <Card className="md:col-span-2">
              <CardContent className="p-5">
                <div className="flex items-center gap-2 mb-2">
                  <Activity className="h-4 w-4 text-primary" />
                  <h3 className="font-semibold text-foreground">Oar sensors — sculling</h3>
                </div>
                <p className="text-sm text-muted-foreground leading-relaxed mb-3">
                  Attach the sensor directly to the <b>grip</b>, but place it <b>far enough away from your pinky that you won't bump it</b> mid-stroke. Mounting it on the grip (not the loom) gives the cleanest reading of what your hand is actually doing through the drive.
                </p>
                <ul className="text-xs text-muted-foreground space-y-1 list-disc pl-5">
                  <li>One sensor per oar — port and starboard. Make sure each is mapped to the correct side in your boat config so symmetry charts line up.</li>
                  <li>Slide it inboard from the pinky end until your hand sits comfortably without contact.</li>
                  <li>Both sensors should sit in roughly the same spot on each grip so port/starboard comparisons stay apples-to-apples.</li>
                </ul>
              </CardContent>
            </Card>
          </div>
        </div>

        {/* Sections */}
        <div className="space-y-4">
          {sections.map(s => {
            const Icon = s.icon;
            return (
              <Card key={s.title}>
                <CardContent className="p-5 flex gap-4 items-start">
                  <div className="shrink-0 h-10 w-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center">
                    <Icon className="h-5 w-5" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <h2 className="font-semibold text-foreground mb-1.5">{s.title}</h2>
                    <p className="text-sm text-muted-foreground leading-relaxed">{s.body}</p>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>

        {/* Tips */}
        <div className="mt-10">
          <h2 className="text-xl font-bold text-foreground mb-3">Tips</h2>
          <Card>
            <CardContent className="p-5">
              <ul className="text-sm text-muted-foreground space-y-2 list-disc pl-5">
                {tips.map(t => <li key={t}>{t}</li>)}
              </ul>
            </CardContent>
          </Card>
        </div>

        {/* FAQ */}
        <div className="mt-10">
          <h2 className="text-xl font-bold text-foreground mb-3">FAQ</h2>
          <div className="space-y-3">
            {[
              { q: "Which file types can I upload?", a: "Excel exports (.xlsx, .xls) from boat / oar accelerometer sensors. Garmin .fit files can be attached to a session for heart-rate, GPS and watch stroke-rate." },
              { q: "Does my raw data leave my computer?", a: "No. The raw waveform stays in your browser. Only the summary (duration, stroke count, average rate, boat config, description) is saved to the server." },
              { q: "Can I be on more than one team?", a: "Yes — you can be a member of any number of teams. The one you mark as Active is what coaches use to receive your shared sessions." },
              { q: "Why doesn't Live Row work on my iPhone?", a: "Web Bluetooth isn't available in Safari / iOS. Use Chrome, Edge or Opera on desktop or Android instead." },
              { q: "How is rest detection calculated?", a: "Activity is taken from the boat / stroke-coach sensor only (so a long rest doesn't pull the threshold down) using a 70th-percentile reference." },
            ].map(({ q, a }) => (
              <Card key={q}>
                <CardContent className="p-4">
                  <p className="font-medium text-sm text-foreground mb-1">{q}</p>
                  <p className="text-sm text-muted-foreground">{a}</p>
                </CardContent>
              </Card>
            ))}
          </div>
        </div>

        {/* Methodology — every metric & its math, embedded in-page */}
        <div id="methodology" className="mt-12 scroll-mt-20">
          <div className="flex items-start gap-3 mb-4">
            <div className="w-10 h-10 rounded-lg bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Sigma className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-2xl font-bold text-foreground">Metrics &amp; methodology</h2>
              <p className="text-sm text-muted-foreground mt-1 max-w-3xl">
                Every number on the dashboard is computed in your browser from the raw accelerometer file — no server-side analysis. Below is every metric, what it means, what data it needs, and the exact math used to compute it. <Button variant="link" className="px-1 h-auto py-0 text-sm" onClick={() => setLocation("/methodology")}>Open in full page →</Button>
              </p>
              <div className="mt-3 flex flex-wrap gap-2 text-xs text-muted-foreground">
                <span className="px-2 py-1 rounded-md bg-muted">s1 = boat / stroke-coach sensor</span>
                <span className="px-2 py-1 rounded-md bg-muted">s2 = oar sensor</span>
                <span className="px-2 py-1 rounded-md bg-muted">mag = √(x² + y² + z²)</span>
                <span className="px-2 py-1 rounded-md bg-muted">CV = std deviation / mean × 100</span>
              </div>
            </div>
          </div>

          <div className="space-y-8">
            {METHODOLOGY_SECTIONS.map(({ icon: Icon, title, blurb, metrics }) => (
              <div key={title} className="space-y-3">
                <div className="flex items-start gap-3">
                  <div className="w-8 h-8 rounded-md bg-primary/10 text-primary flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-lg font-semibold text-foreground">{title}</h3>
                    <p className="text-sm text-muted-foreground mt-0.5">{blurb}</p>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3">
                  {metrics.map(m => (
                    <Card key={m.name}>
                      <CardHeader className="pb-3">
                        <div className="flex items-baseline justify-between gap-3 flex-wrap">
                          <CardTitle className="text-base">{m.name}</CardTitle>
                          {m.units && <span className="text-xs text-muted-foreground font-mono">{m.units}</span>}
                        </div>
                        <CardDescription>{m.what}</CardDescription>
                      </CardHeader>
                      <CardContent className="pt-0 space-y-2 text-sm">
                        <p className="text-muted-foreground">
                          <span className="text-foreground font-medium">Inputs: </span>{m.inputs}
                        </p>
                        <div>
                          <p className="text-foreground font-medium text-sm">Formula</p>
                          {m.formula}
                        </div>
                        {m.notes && <p className="text-xs text-muted-foreground">{m.notes}</p>}
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-12 text-center flex flex-wrap gap-3 justify-center">
          <Button size="lg" onClick={() => setLocation("/app")}>
            Open the app <ArrowRight className="h-4 w-4 ml-1" />
          </Button>
        </div>
      </main>

      <footer className="border-t bg-card/50 py-6 text-center text-xs text-muted-foreground">
        House Cat Rowing — built for crews who like to know exactly what happened on the water.
      </footer>
    </div>
  );
}
