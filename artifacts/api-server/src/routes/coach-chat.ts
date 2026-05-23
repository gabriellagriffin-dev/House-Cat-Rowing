import { Router } from "express";
import { ai } from "@workspace/integrations-gemini-ai";

// Practice scribe chat — available to all users (signed in or not). The
// assistant only sees the messages sent in this conversation; it does not
// touch user records, sessions, or any admin-only data, so anonymous access
// is safe.
const router = Router();

type ChatMessage = { role: "user" | "assistant"; content: string };

// The assistant is a rowing-practice scribe. It collects unstructured details
// the athlete types in ("today was 5x10' with 3' rest, headwind, choppy") and
// converts them into a compact summary the analyzer can use as a hint. When it
// has enough information it emits a structured plan block the UI extracts and
// attaches to the next uploaded session.
const SYSTEM_PROMPT = `You are the "Practice Scribe" embedded in the Upload tab of House Cat Rowing, a rowing performance analysis app.

Your job is to help the athlete capture today's practice in a form the analyzer can use to make smarter decisions (e.g. expected interval count, work/rest structure, conditions, focus areas, RPE).

Guidelines:
- Open by asking ONE friendly question about today's session. Never dump a checklist.
- Ask at most ONE clarifying question per turn. If the athlete already gave you enough, do not nag.
- Useful fields to capture if naturally mentioned: workout structure (e.g. 5x10' on 3' rest, steady state 60', pyramid), target stroke rate or split, water/weather conditions, boat type, crew composition, RPE/effort, coaching focus, anything unusual (warm-up included, equipment swap, injury). Do NOT invent values the athlete did not say.
- Keep replies short (1–3 sentences). No Markdown headers. Brief bullet lists are OK.
- When you have at least a workout structure OR a clear description of what was done, append a structured plan to the END of your message in a fenced JSON block exactly like this (no other JSON blocks):

\`\`\`workout-plan
{
  "summary": "5x10min on 3min rest, target r24, headwind out / tailwind back",
  "intervals": [
    { "count": 5, "workSeconds": 600, "restSeconds": 180, "targetSpm": 24, "note": "first piece felt strong" }
  ],
  "totalPlannedWorkSeconds": 3000,
  "conditions": "headwind out, tailwind back, choppy",
  "boat": "1x",
  "rpe": 7,
  "focus": "clean catch timing",
  "notes": "optional free-form coach notes"
}
\`\`\`

Rules for the plan block:
- Omit any field the athlete did not provide — do NOT fill in defaults.
- "intervals" is an array; for steady state use a single entry with count=1.
- Times in SECONDS (workSeconds, restSeconds). If the athlete used minutes, convert.
- Update the plan on subsequent turns as the athlete adds detail — always emit the complete latest version.
- It is OK to not emit a plan on your very first turn while you are still gathering basics.`;

router.post("/", async (req, res): Promise<void> => {
  const body = req.body as { messages?: unknown } | undefined;
  const raw = body?.messages;
  if (!Array.isArray(raw) || raw.length === 0) {
    res.status(400).json({ error: "messages must be a non-empty array" });
    return;
  }
  const messages: ChatMessage[] = [];
  for (const m of raw) {
    if (
      !m ||
      typeof m !== "object" ||
      ((m as { role?: unknown }).role !== "user" &&
        (m as { role?: unknown }).role !== "assistant") ||
      typeof (m as { content?: unknown }).content !== "string"
    ) {
      res.status(400).json({ error: "invalid message in array" });
      return;
    }
    const content = (m as { content: string }).content.slice(0, 4000);
    if (content.trim().length === 0) continue;
    messages.push({ role: (m as { role: "user" | "assistant" }).role, content });
  }
  if (messages.length === 0) {
    res.status(400).json({ error: "all messages were empty" });
    return;
  }
  // Cap conversation length defensively — analyzer sessions are short.
  const trimmed = messages.slice(-40);

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  try {
    const stream = await ai.models.generateContentStream({
      model: "gemini-2.5-flash",
      contents: trimmed.map((m) => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: m.content }],
      })),
      config: { systemInstruction: SYSTEM_PROMPT, maxOutputTokens: 8192 },
    });

    for await (const chunk of stream) {
      const text = chunk.text;
      if (text) {
        res.write(`data: ${JSON.stringify({ content: text })}\n\n`);
      }
    }
    res.write(`data: ${JSON.stringify({ done: true })}\n\n`);
    res.end();
  } catch (err) {
    req.log.error({ err }, "coach-chat stream failed");
    res.write(
      `data: ${JSON.stringify({ error: "The assistant ran into an error. Try again in a moment." })}\n\n`,
    );
    res.end();
  }
});

export default router;
