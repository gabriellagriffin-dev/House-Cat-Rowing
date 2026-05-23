import { Router } from "express";
import { eq } from "drizzle-orm";
import { db, usersTable } from "@workspace/db";
import { ai } from "@workspace/integrations-gemini-ai";
import { requireAuth, type AuthedRequest } from "../middlewares/requireAuth";

const router = Router();

router.use(requireAuth, async (req, res, next) => {
  const userId = (req as AuthedRequest).userId;
  const rows = await db
    .select({ isCreator: usersTable.isCreator })
    .from(usersTable)
    .where(eq(usersTable.clerkUserId, userId));
  if (!rows[0]?.isCreator) {
    res.status(403).json({ error: "Forbidden" });
    return;
  }
  next();
});

type ChatMessage = { role: "user" | "assistant"; content: string };

const SYSTEM_PROMPT = `You are an embedded developer-assistant chat widget inside "House Cat Rowing", \
a web + mobile app for rowing performance analysis (Excel accelerometer uploads, stroke detection, \
oar feather/pitch, team sharing, crew-row sync scoring). You are talking to Gabriella, the creator and \
sole admin. Stack: pnpm monorepo, React+Vite+Tailwind+shadcn for web, Expo for mobile, Express 5 + \
Drizzle + Postgres for the API, Clerk for auth. Help with general coding questions, debugging hints, \
small code snippets she can paste into Replit, rowing/biomechanics reasoning, and product brainstorms. \
You do NOT have access to her codebase, database, or environment — never claim you have read a file. \
Keep answers concise and practical. Use Markdown sparingly (code blocks for code, brief lists otherwise).`;

router.post("/", async (req, res) => {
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
    const content = (m as { content: string }).content.slice(0, 8000);
    if (content.trim().length === 0) continue;
    messages.push({ role: (m as { role: "user" | "assistant" }).role, content });
  }
  if (messages.length === 0) {
    res.status(400).json({ error: "all messages were empty" });
    return;
  }

  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();

  try {
    const stream = await ai.models.generateContentStream({
      model: "gemini-2.5-flash",
      contents: messages.map((m) => ({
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
    // Log full details server-side; send only a generic message to the client
    // so we don't leak provider URLs, model names, or internal diagnostics.
    req.log.error({ err }, "admin-chat stream failed");
    res.write(
      `data: ${JSON.stringify({ error: "The assistant ran into an error. Try again in a moment." })}\n\n`,
    );
    res.end();
  }
});

export default router;
