import { Activity } from "lucide-react";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";

export default function Landing() {
  const [, setLocation] = useLocation();

  return (
    <div className="min-h-screen flex flex-col" style={{ background: "linear-gradient(135deg, #f0fafa 0%, #e6f7f5 40%, #eaf5f0 100%)" }}>
      <header className="border-b backdrop-blur-sm" style={{ background: "rgba(255,255,255,0.85)" }}>
        <div className="container mx-auto px-4 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="text-primary h-5 w-5" />
            <span className="font-bold text-foreground">House Cat Rowing</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setLocation("/about")}>How it works</Button>
            <Button variant="ghost" size="sm" onClick={() => setLocation("/methodology")}>Methodology</Button>
            <Button variant="ghost" size="sm" onClick={() => setLocation("/sign-in")}>Sign in</Button>
            <Button size="sm" onClick={() => setLocation("/sign-up")}>Get started</Button>
          </div>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center text-center px-4 py-20 gap-8">
        <div className="space-y-4 max-w-2xl">
          <div className="inline-flex items-center gap-2 text-sm font-medium px-3 py-1.5 rounded-full border"
            style={{ background: "hsl(186 82% 32% / 0.08)", color: "hsl(186 82% 28%)", borderColor: "hsl(186 82% 32% / 0.2)" }}>
            <Activity className="h-3.5 w-3.5" />
            Accelerometer data analysis for rowers
          </div>
          <h1 className="text-5xl font-bold text-foreground tracking-tight">
            Understand every<br />
            <span className="text-primary">stroke</span>
          </h1>
          <p className="text-lg text-muted-foreground leading-relaxed">
            Upload your accelerometer session files and get detailed performance insights — stroke rate, catch/finish angles, rest detection, and trends across sessions. Share with your coach.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <Button size="lg" className="px-8" onClick={() => setLocation("/sign-up")}>
            Create free account
          </Button>
          <Button size="lg" variant="outline" onClick={() => setLocation("/sign-in")}>
            Sign in
          </Button>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-6 mt-8 max-w-2xl w-full">
          {[
            { title: "Stroke analysis",   desc: "Rate, catch/finish angles, consistency metrics and per-stroke scatter charts." },
            { title: "Team sharing",      desc: "Join your club team. Coaches see the sessions you choose to share." },
            { title: "Trend tracking",    desc: "Compare sessions over time — rate, volume, and diagnostic patterns." },
          ].map(f => (
            <div key={f.title} className="bg-card rounded-xl border border-card-border p-5 text-left shadow-sm">
              <p className="font-semibold text-foreground mb-1">{f.title}</p>
              <p className="text-sm text-muted-foreground">{f.desc}</p>
            </div>
          ))}
        </div>

        <p className="text-xs text-muted-foreground/60 mt-4">All raw data processed in your browser. Only summaries are stored.</p>
      </main>
    </div>
  );
}
