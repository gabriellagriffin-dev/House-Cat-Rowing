import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Sparkles, Send, Loader2, Trash2, CheckCircle, AlertTriangle } from "lucide-react";

// Workout plan extracted from the assistant's structured output. Mirrors the
// JSON the server's system prompt instructs the model to emit. All fields are
// optional — the prompt explicitly forbids inventing values.
export type WorkoutInterval = {
  count?: number;
  workSeconds?: number;
  restSeconds?: number;
  targetSpm?: number;
  note?: string;
};
export type WorkoutPlan = {
  summary?: string;
  intervals?: WorkoutInterval[];
  totalPlannedWorkSeconds?: number;
  conditions?: string;
  boat?: string;
  rpe?: number;
  focus?: string;
  notes?: string;
};

type ChatMessage = { role: "user" | "assistant"; content: string };

// Parse the LAST ```workout-plan ...``` block from an assistant message.
// Tolerant of partial JSON during streaming (returns null until valid).
function extractPlanFromMessage(content: string): WorkoutPlan | null {
  const matches = [...content.matchAll(/```workout-plan\s*([\s\S]*?)```/g)];
  if (matches.length === 0) return null;
  const raw = matches[matches.length - 1][1].trim();
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed as WorkoutPlan;
  } catch {
    // Mid-stream JSON: ignore silently — we'll re-try on the next delta.
  }
  return null;
}

// Strip workout-plan fenced blocks for display — the structured block is shown
// as a separate styled card instead of inline JSON.
function stripPlanBlocks(content: string): string {
  return content.replace(/```workout-plan\s*[\s\S]*?```/g, "").trim();
}

function formatSecs(s: number): string {
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const r = s % 60;
  return r === 0 ? `${m} min` : `${m}:${String(r).padStart(2, "0")}`;
}

function planToText(plan: WorkoutPlan): string {
  const lines: string[] = [];
  if (plan.summary) lines.push(plan.summary);
  if (plan.intervals && plan.intervals.length > 0) {
    const parts = plan.intervals.map((iv) => {
      const seg: string[] = [];
      if (iv.count && iv.count > 1 && iv.workSeconds) seg.push(`${iv.count}× ${formatSecs(iv.workSeconds)}`);
      else if (iv.workSeconds) seg.push(formatSecs(iv.workSeconds));
      if (iv.restSeconds) seg.push(`on ${formatSecs(iv.restSeconds)} rest`);
      if (iv.targetSpm) seg.push(`@ r${iv.targetSpm}`);
      if (iv.note) seg.push(`(${iv.note})`);
      return seg.join(" ");
    }).filter(Boolean);
    if (parts.length > 0) lines.push(`Structure: ${parts.join("; ")}`);
  }
  if (plan.conditions) lines.push(`Conditions: ${plan.conditions}`);
  if (plan.boat) lines.push(`Boat: ${plan.boat}`);
  if (plan.rpe != null) lines.push(`RPE: ${plan.rpe}/10`);
  if (plan.focus) lines.push(`Focus: ${plan.focus}`);
  if (plan.notes) lines.push(plan.notes);
  return lines.join("\n");
}

interface Props {
  /** Called when the user accepts the structured plan into their upload. */
  onApplyPlan: (planText: string) => void;
  /** Current text in the workout-description field — shown so the user knows what they'll overwrite. */
  currentDescription?: string;
}

export function WorkoutCoachChat({ onApplyPlan, currentDescription }: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [appliedAt, setAppliedAt] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Derive the freshest plan from the most recent assistant message that has one.
  const plan = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role !== "assistant") continue;
      const p = extractPlanFromMessage(messages[i].content);
      if (p) return p;
    }
    return null;
  }, [messages]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, streaming]);

  // Cancel any in-flight stream on unmount so a navigation doesn't leak it.
  useEffect(() => () => abortRef.current?.abort(), []);

  const sendMessage = useCallback(async (firstUserMessage?: string) => {
    const userText = (firstUserMessage ?? draft).trim();
    if (!userText || streaming) return;
    setError(null);
    setDraft("");
    const next: ChatMessage[] = [...messages, { role: "user", content: userText }];
    // Add an empty assistant slot we'll fill as deltas arrive.
    setMessages([...next, { role: "assistant", content: "" }]);
    setStreaming(true);

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const res = await fetch("/api/coach-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ messages: next }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        let msg = "Chat unavailable. Please try again.";
        if (res.status === 401) msg = "Please sign in to use the practice scribe.";
        else if (res.status === 403) msg = "You don't have access to this feature yet.";
        throw new Error(msg);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      // SSE parse loop — split on blank lines, take the JSON in each `data:` line.
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const events = buffer.split("\n\n");
        buffer = events.pop() ?? "";
        for (const ev of events) {
          const line = ev.split("\n").find((l) => l.startsWith("data:"));
          if (!line) continue;
          const payload = line.slice(5).trim();
          if (!payload) continue;
          try {
            const obj = JSON.parse(payload) as { content?: string; done?: boolean; error?: string };
            if (obj.error) {
              setError(obj.error);
              continue;
            }
            if (obj.content) {
              setMessages((prev) => {
                const updated = [...prev];
                const last = updated[updated.length - 1];
                if (last && last.role === "assistant") {
                  updated[updated.length - 1] = { ...last, content: last.content + obj.content };
                }
                return updated;
              });
            }
          } catch {
            // Ignore malformed events — the stream may still recover.
          }
        }
      }
    } catch (err) {
      if ((err as { name?: string }).name !== "AbortError") {
        setError(err instanceof Error ? err.message : "Something went wrong.");
        // Roll back the empty assistant slot so the user can retry cleanly.
        setMessages((prev) => {
          if (prev.length > 0 && prev[prev.length - 1].role === "assistant" && !prev[prev.length - 1].content) {
            return prev.slice(0, -1);
          }
          return prev;
        });
      }
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }, [draft, messages, streaming]);

  const handleApply = useCallback(() => {
    if (!plan) return;
    onApplyPlan(planToText(plan));
    setAppliedAt(Date.now());
    // Auto-dismiss the "applied" confirmation after a few seconds.
    window.setTimeout(() => setAppliedAt((t) => (t && Date.now() - t > 2500 ? null : t)), 3000);
  }, [plan, onApplyPlan]);

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setMessages([]);
    setDraft("");
    setError(null);
    setAppliedAt(null);
  }, []);

  return (
    <Card data-testid="coach-chat" className="border-primary/20 bg-gradient-to-br from-primary/5 to-transparent">
      <CardContent className="p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="h-8 w-8 rounded-full bg-primary/15 text-primary flex items-center justify-center shrink-0">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-semibold leading-tight">Practice scribe</p>
              <p className="text-xs text-muted-foreground leading-tight">
                Tell the assistant about today's row — it asks short questions, then turns it into context the analyzer can use.
              </p>
            </div>
          </div>
          {messages.length > 0 && (
            <Button variant="ghost" size="sm" onClick={reset} disabled={streaming} data-testid="coach-chat-reset">
              <Trash2 className="h-3.5 w-3.5 mr-1" /> Reset
            </Button>
          )}
        </div>

        {messages.length === 0 && (
          <div className="flex flex-wrap gap-2">
            {[
              "5×10 min on 3 min rest, target r24",
              "Steady state 60 min, choppy headwind",
              "8×500 m race pieces in the 1x",
            ].map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => sendMessage(s)}
                disabled={streaming}
                className="text-xs px-3 py-1.5 rounded-full border border-border bg-background hover:bg-primary/5 hover:border-primary/40 transition-colors disabled:opacity-50"
              >
                {s}
              </button>
            ))}
          </div>
        )}

        {messages.length > 0 && (
          <div
            ref={scrollRef}
            className="max-h-64 overflow-y-auto rounded-md border border-border bg-background/60 p-3 space-y-3 text-sm"
          >
            {messages.map((m, i) => {
              const display = m.role === "assistant" ? stripPlanBlocks(m.content) : m.content;
              const isLastAssistantStreaming = streaming && i === messages.length - 1 && m.role === "assistant";
              return (
                <div key={i} className={m.role === "user" ? "flex justify-end" : "flex justify-start"}>
                  <div
                    className={`rounded-lg px-3 py-2 max-w-[88%] whitespace-pre-wrap leading-relaxed ${
                      m.role === "user"
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted text-foreground"
                    }`}
                  >
                    {display || (isLastAssistantStreaming ? <span className="inline-flex items-center gap-1 text-muted-foreground"><Loader2 className="h-3 w-3 animate-spin" /> thinking…</span> : "")}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {plan && (
          <div data-testid="coach-chat-plan" className="rounded-md border border-primary/30 bg-primary/5 p-3 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wide text-primary flex items-center gap-1">
              <Sparkles className="h-3.5 w-3.5" /> Captured plan
            </p>
            <pre className="text-xs text-foreground whitespace-pre-wrap font-sans leading-relaxed">{planToText(plan)}</pre>
            <div className="flex flex-wrap items-center gap-2 justify-end">
              {appliedAt && (
                <span className="text-xs text-green-600 dark:text-green-400 inline-flex items-center gap-1">
                  <CheckCircle className="h-3.5 w-3.5" /> Added to workout description
                </span>
              )}
              <Button size="sm" onClick={handleApply} data-testid="coach-chat-apply">
                {currentDescription && currentDescription.trim().length > 0 ? "Replace description with plan" : "Use this in analysis"}
              </Button>
            </div>
          </div>
        )}

        {error && (
          <div className="text-xs text-destructive flex items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5" /> {error}
          </div>
        )}

        <form
          onSubmit={(e) => { e.preventDefault(); void sendMessage(); }}
          className="flex gap-2 items-end"
        >
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            placeholder={messages.length === 0 ? "Describe today's practice…" : "Add more detail or answer the question…"}
            rows={2}
            disabled={streaming}
            data-testid="coach-chat-input"
            className="flex-1 text-sm border border-border rounded-lg px-3 py-2 bg-background text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-primary/40 resize-none disabled:opacity-60"
          />
          <Button
            type="submit"
            size="sm"
            disabled={streaming || draft.trim().length === 0}
            data-testid="coach-chat-send"
          >
            {streaming ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
