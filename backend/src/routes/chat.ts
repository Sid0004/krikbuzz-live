import { Router } from "express";
import { pool } from "../db/pool.js";
import { redis } from "../redis/client.js";
import { requireAuth, type AuthRequest } from "../middleware/auth.js";
import { publishMatchEvent } from "../services/ballEngine.js";
import { askMatchQuestion, moderateChatMessage } from "../services/ai.js";

export const chatAndAskRouter = Router();

const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_SEC = 10;

async function checkChatRateLimit(userId: string): Promise<boolean> {
  if (redis.status !== "ready") return true;
  const key = `ratelimit:chat:${userId}`;
  const now = Date.now();
  const windowStart = now - RATE_LIMIT_WINDOW_SEC * 1000;

  const pipeline = redis.multi();
  pipeline.zremrangebyscore(key, 0, windowStart);
  pipeline.zcard(key);
  const results = await pipeline.exec();
  const count = Number(results?.[1]?.[1] ?? 0);

  if (count >= RATE_LIMIT_MAX) {
    return false;
  }

  await redis
    .multi()
    .zadd(key, now, `${now}-${Math.random()}`)
    .expire(key, RATE_LIMIT_WINDOW_SEC + 1)
    .exec();

  return true;
}

chatAndAskRouter.get("/matches/:id/chat", async (req, res) => {
  try {
    const matchId = String(req.params.id);
    const rowsRes = await pool.query(
      `SELECT c.id, c.match_id, c.user_id, u.name AS user_name, c.text, c.created_at
       FROM chat_messages c
       JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1
       ORDER BY c.created_at DESC
       LIMIT 50`,
      [matchId]
    );
    res.json({ messages: rowsRes.rows.reverse() });
  } catch (err) {
    console.error("[chat] list error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

chatAndAskRouter.post("/matches/:id/chat", requireAuth, async (req: AuthRequest, res) => {
  try {
    const matchId = String(req.params.id);
    const user = req.user!;
    const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";

    if (!text || text.length > 300) {
      res.status(400).json({ error: "Chat message must be 1–300 characters" });
      return;
    }

    const matchCheck = await pool.query(`SELECT id FROM matches WHERE id = $1`, [matchId]);
    if (matchCheck.rowCount === 0) {
      res.status(404).json({ error: "Match not found" });
      return;
    }

    const allowedByRate = await checkChatRateLimit(user.id);
    if (!allowedByRate) {
      res.status(429).json({ error: "Rate limit exceeded: max 5 messages per 10 seconds" });
      return;
    }

    const mod = await moderateChatMessage(text);
    if (!mod.allowed) {
      res.status(422).json({ error: mod.reason ?? "Message blocked by moderation" });
      return;
    }

    const insertRes = await pool.query(
      `INSERT INTO chat_messages (match_id, user_id, text)
       VALUES ($1, $2, $3)
       RETURNING id, match_id, user_id, text, created_at`,
      [matchId, user.id, text]
    );

    const message = {
      ...insertRes.rows[0],
      user_name: user.name,
    };

    await publishMatchEvent(matchId, {
      type: "chat",
      matchId,
      message,
    });

    res.status(201).json({ message });
  } catch (err) {
    console.error("[chat] post error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

chatAndAskRouter.post("/matches/:id/ask", async (req, res) => {
  try {
    const matchId = String(req.params.id);
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (!question || question.length > 300) {
      res.status(400).json({ error: "Question must be 1–300 characters" });
      return;
    }

    const answer = await askMatchQuestion(matchId, question);
    res.json({ answer });
  } catch (err) {
    if (err instanceof Error && err.message === "Match not found") {
      res.status(404).json({ error: "Match not found" });
      return;
    }
    console.error("[ask] error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});
