import { Activity } from "lucide-react";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";

export default function Landing() {
  const [, setLocation] = useLocation();

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 to-sky-50 flex flex-col">
      <header className="border-b bg-white/80 backdrop-blur-sm">
        <div className="container mx-auto px-4 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="text-sky-500 h-5 w-5" />
            <span className="font-bold text-slate-900">Rowing Analyzer</span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => setLocation("/sign-in")}>Sign in</Button>
            <Button size="sm" className="bg-sky-500 hover:bg-sky-600 text-white" onClick={() => setLocation("/sign-up")}>Get started</Button>
          </div>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center text-center px-4 py-20 gap-8">
        <div className="space-y-4 max-w-2xl">
          <div className="inline-flex items-center gap-2 bg-sky-50 text-sky-600 text-sm font-medium px-3 py-1.5 rounded-full border border-sky-100">
            <Activity className="h-3.5 w-3.5" />
            Accelerometer data analysis for rowers
          </div>
          <h1 className="text-5xl font-bold text-slate-900 tracking-tight">
            Understand every<br />
            <span className="text-sky-500">stroke</span>
          </h1>
          <p className="text-lg text-slate-500 leading-relaxed">
            Upload your accelerometer session files and get detailed performance insights — stroke rate, catch/finish angles, rest detection, and trends across sessions. Share with your coach.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row gap-3">
          <Button size="lg" className="bg-sky-500 hover:bg-sky-600 text-white px-8" onClick={() => setLocation("/sign-up")}>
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
            <div key={f.title} className="bg-white rounded-xl border p-5 text-left shadow-sm">
              <p className="font-semibold text-slate-900 mb-1">{f.title}</p>
              <p className="text-sm text-slate-500">{f.desc}</p>
            </div>
          ))}
        </div>

        <p className="text-xs text-slate-400 mt-4">All raw data processed in your browser. Only summaries are stored.</p>
      </main>
    </div>
  );
}
