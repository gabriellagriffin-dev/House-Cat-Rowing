import { useEffect, useRef, useState } from "react";
import { Sparkles, Send, Loader2, Trash2, X, MessageSquare } from "lucide-react";
import { Button } from "@/components/ui/button";

const BASE = import.meta.env.BASE_URL.replace(/\/$/, "");
const STORAGE_KEY = "hcr-admin-ai-chat-v1";

type Msg = { role: "user" | "assistant"; content: string };

function loadHistory(): Msg[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is Msg =>
        m &&
        typeof m === "object" &&
        (m.role === "user" || m.role === "assistant") &&
        typeof m.content === "string",
    );
  } catch {
    return [];
  }
}

// Minimal markdown: ```fenced``` code blocks + `inline code`. No raw HTML allowed.
function renderContent(text: string) {
  const parts: React.ReactNode[] = [];
  const fenceRe = /```(?:[a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g;
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  while ((m = fenceRe.exec(text)) !== null) {
    if (m.index > lastIdx) {
      parts.push(renderInline(text.slice(lastIdx, m.index), `t${key++}`));
    }
    parts.push(
      <pre
        key={`c${key++}`}
        className="my-2 overflow-x-auto rounded-md border border-border bg-muted/50 p-2 text-[12px] font-mono leading-snug"
      >
        <code>{m[1]}</code>
      </pre>,
    );
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < text.length) {
    parts.push(renderInline(text.slice(lastIdx), `t${key++}`));
  }
  return parts;
}

function renderInline(text: string, key: string) {
  const segments = text.split(/(`[^`\n]+`)/g);
  return (
    <span key={key} className="whitespace-pre-wrap">
      {segments.map((s, i) =>
        s.startsWith("`") && s.endsWith("`") && s.length > 2 ? (
          <code
            key={i}
            className="rounded bg-muted px-1 py-0.5 text-[12px] font-mono"
          >
            {s.slice(1, -1)}
          </code>
        ) : (
          <span key={i}>{s}</span>
        ),
      )}
    </span>
  );
}

export default function AdminAIChat() {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Msg[]>(() => loadHistory());
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(messages.slice(-40)));
    } catch {
      /* quota — ignore */
    }
  }, [messages]);

  useEffect(() => {
    if (open && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [open, messages, streaming]);

  // Stop any in-flight stream when unmounting.
  useEffect(() => () => abortRef.current?.abort(), []);

  // Also abort when the user closes the panel — otherwise tokens keep
  // streaming into hidden state and we waste model calls.
  useEffect(() => {
    if (!open && abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, [open]);

  async function send() {
    const text = input.trim();
    if (!text || streaming) return;
    setError(null);
    const next: Msg[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setInput("");
    setStreaming(true);

    const ac = new AbortController();
    abortRef.current = ac;

    // Optimistic assistant slot that we append tokens into.
    setMessages((prev) => [...prev, { role: "assistant", content: "" }]);

    try {
      const res = await fetch(`${BASE}/api/admin/chat`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: next }),
        signal: ac.signal,
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        throw new Error(
          body?.error ?? `Request failed (${res.status} ${res.statusText})`,
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      // Process one SSE event chunk (split on blank line). Tolerates CRLF.
      const processEvent = (event: string) => {
        for (const rawLine of event.split(/\r?\n/)) {
          // Accept "data:foo" or "data: foo" (spec allows optional space).
          if (!rawLine.startsWith("data:")) continue;
          const payload = rawLine.slice(5).replace(/^ /, "");
          if (!payload) continue;
          let parsed: { content?: string; done?: boolean; error?: string };
          try {
            parsed = JSON.parse(payload);
          } catch {
            throw new Error("Bad stream payload");
          }
          if (parsed.error) throw new Error(parsed.error);
          if (parsed.done) return;
          if (parsed.content) {
            setMessages((prev) => {
              const copy = prev.slice();
              const last = copy[copy.length - 1];
              if (last && last.role === "assistant") {
                copy[copy.length - 1] = {
                  role: "assistant",
                  content: last.content + parsed.content,
                };
              }
              return copy;
            });
          }
        }
      };
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        // Split on blank line (LF\LF or CRLF\CRLF).
        let m: RegExpExecArray | null;
        const sep = /\r?\n\r?\n/g;
        let lastIdx = 0;
        while ((m = sep.exec(buf)) !== null) {
          processEvent(buf.slice(lastIdx, m.index));
          lastIdx = m.index + m[0].length;
        }
        if (lastIdx > 0) buf = buf.slice(lastIdx);
      }
      // Flush any trailing buffered event without a terminator.
      if (buf.trim().length > 0) processEvent(buf);
    } catch (e: unknown) {
      const isAbort = (e as { name?: string })?.name === "AbortError";
      // Always clean up the empty optimistic assistant slot — otherwise
      // aborting (or any pre-token failure) leaves a permanent spinner.
      setMessages((prev) => {
        const copy = prev.slice();
        const last = copy[copy.length - 1];
        if (last && last.role === "assistant" && last.content === "") {
          copy.pop();
        }
        return copy;
      });
      if (isAbort) return;
      setError(e instanceof Error ? e.message : "Chat failed");
    } finally {
      setStreaming(false);
      abortRef.current = null;
    }
  }

  function stop() {
    abortRef.current?.abort();
    setStreaming(false);
  }

  function clearAll() {
    if (streaming) return;
    setMessages([]);
    setError(null);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      /* noop */
    }
  }

  return (
    <>
      {/* Floating launcher (only rendered because <AdminPanel/> only renders for creators). */}
      <Button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="fixed bottom-5 right-5 z-50 h-12 w-12 rounded-full p-0 shadow-lg"
        aria-label={open ? "Close AI assistant" : "Open AI assistant"}
      >
        {open ? <X className="h-5 w-5" /> : <Sparkles className="h-5 w-5" />}
      </Button>

      {open && (
        <div className="fixed bottom-20 right-5 z-50 flex h-[min(640px,80vh)] w-[min(420px,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border border-border bg-card shadow-2xl">
          {/* Header */}
          <div className="flex items-center justify-between border-b border-border bg-muted/30 px-3 py-2">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-primary" />
              <span className="text-sm font-semibold">Admin AI assistant</span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                Gemini
              </span>
            </div>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={clearAll}
                disabled={streaming || messages.length === 0}
                className="h-7 px-2"
                aria-label="Clear chat"
                title="Clear chat"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setOpen(false)}
                className="h-7 px-2"
                aria-label="Close"
              >
                <X className="h-3.5 w-3.5" />
              </Button>
            </div>
          </div>

          {/* Messages */}
          <div
            ref={scrollRef}
            className="flex-1 space-y-3 overflow-y-auto px-3 py-3 text-sm"
          >
            {messages.length === 0 && !streaming && (
              <div className="flex h-full flex-col items-center justify-center text-center text-muted-foreground">
                <MessageSquare className="mb-2 h-6 w-6 opacity-50" />
                <p className="text-sm font-medium">Ask me anything</p>
                <p className="mt-1 px-4 text-xs">
                  General coding help, debugging hints, code snippets, rowing
                  reasoning. I don't have access to your codebase or data.
                </p>
              </div>
            )}
            {messages.map((m, i) => (
              <div
                key={i}
                className={
                  m.role === "user"
                    ? "ml-auto max-w-[85%] rounded-lg bg-primary px-3 py-2 text-primary-foreground"
                    : "mr-auto max-w-[95%] rounded-lg bg-muted px-3 py-2"
                }
              >
                {m.content ? (
                  renderContent(m.content)
                ) : (
                  <Loader2 className="h-4 w-4 animate-spin opacity-60" />
                )}
              </div>
            ))}
            {error && (
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                {error}
              </div>
            )}
          </div>

          {/* Composer */}
          <form
            className="border-t border-border bg-background p-2"
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
          >
            <div className="flex items-end gap-2">
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    send();
                  }
                }}
                placeholder="Type a message… (Shift+Enter = newline)"
                rows={2}
                className="min-h-[44px] flex-1 resize-none rounded-md border border-border bg-background px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-ring"
                disabled={streaming}
              />
              {streaming ? (
                <Button type="button" variant="secondary" onClick={stop} className="h-9">
                  Stop
                </Button>
              ) : (
                <Button type="submit" disabled={!input.trim()} className="h-9 px-3">
                  <Send className="h-4 w-4" />
                </Button>
              )}
            </div>
          </form>
        </div>
      )}
    </>
  );
}
