import { Router } from "express";
import { pool } from "../db/pool.js";
import { redis } from "../redis/client.js";
import { requireAuth, type AuthRequest } from "../middleware/auth.js";
import { publishMatchEvent } from "../services/ballEngine.js";
import { askMatchQuestion, moderateChatMessage } from "../services/ai.js";

export const chatAndAskRouter = Router();

const MATCH_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const RATE_LIMIT_MAX = 5;
const RATE_LIMIT_WINDOW_MS = 10_000;

// Atomic sliding-window check + add in Redis to avoid concurrent burst race conditions
const CHAT_RATE_LUA = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local windowStart = now - tonumber(ARGV[2])
local maxCount = tonumber(ARGV[3])
local member = ARGV[4]
local ttlSec = tonumber(ARGV[5])

redis.call('ZREMRANGEBYSCORE', key, 0, windowStart)
local count = redis.call('ZCARD', key)
if count >= maxCount then
  return 0
end
redis.call('ZADD', key, now, member)
redis.call('EXPIRE', key, ttlSec)
return 1
`;

const localChatBuckets = new Map<string, number[]>();

function pruneBucketMap(map: Map<string, number[]>, cutoff: number) {
  if (map.size <= 5000) return;
  for (const [k, v] of map) {
    if (v.length === 0 || v[v.length - 1]! <= cutoff) map.delete(k);
  }
}

function checkSlidingLimit(
  map: Map<string, number[]>,
  key: string,
  max: number,
  windowMs: number
): boolean {
  const now = Date.now();
  const cutoff = now - windowMs;
  const recent = (map.get(key) ?? []).filter((t) => t > cutoff);
  if (recent.length >= max) {
    map.set(key, recent);
    return false;
  }
  recent.push(now);
  map.set(key, recent);
  pruneBucketMap(map, cutoff);
  return true;
}

function checkLocalChatRateLimit(userId: string): boolean {
  return checkSlidingLimit(localChatBuckets, userId, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);
}

async function checkChatRateLimit(userId: string): Promise<boolean> {
  if (redis.status !== "ready") {
    return checkLocalChatRateLimit(userId);
  }
  try {
    const key = `ratelimit:chat:${userId}`;
    const now = Date.now();
    const member = `${now}-${Math.random().toString(36).slice(2, 10)}`;
    const allowed = await redis.eval(
      CHAT_RATE_LUA,
      1,
      key,
      now,
      RATE_LIMIT_WINDOW_MS,
      RATE_LIMIT_MAX,
      member,
      Math.ceil(RATE_LIMIT_WINDOW_MS / 1000) + 1
    );
    return Number(allowed) === 1;
  } catch {
    return checkLocalChatRateLimit(userId);
  }
}

chatAndAskRouter.get("/matches/:id/chat", async (req, res) => {
  try {
    const matchId = String(req.params.id);
    if (!MATCH_ID_RE.test(matchId)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
    const matchCheck = await pool.query(`SELECT id FROM matches WHERE id = $1`, [matchId]);
    if (matchCheck.rowCount === 0) {
      res.status(404).json({ error: "Match not found" });
      return;
    }
    const rowsRes = await pool.query(
      `SELECT c.id, c.match_id, c.user_id, u.name AS user_name, c.text, c.created_at
       FROM chat_messages c
       JOIN users u ON u.id = c.user_id
       WHERE c.match_id = $1
       ORDER BY c.created_at DESC, c.id DESC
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
    if (!MATCH_ID_RE.test(matchId)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
    const user = req.user!;
    const rawText = typeof req.body?.text === "string" ? req.body.text : "";
    const text = rawText.replace(/[\u0000-\u001f\u007f]/g, " ").trim();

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

const localAskBuckets = new Map<string, number[]>();

chatAndAskRouter.post("/matches/:id/ask", async (req, res) => {
  try {
    const matchId = String(req.params.id);
    if (!MATCH_ID_RE.test(matchId)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    if (!checkSlidingLimit(localAskBuckets, ip, 30, 60_000)) {
      res.status(429).json({ error: "Too many questions, please wait a moment" });
      return;
    }
    const rawQuestion = typeof req.body?.question === "string" ? req.body.question : "";
    const question = rawQuestion.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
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

const VALID_REACTIONS = new Set(["heart", "confetti", "fire", "clap"]);
const localReactionBuckets = new Map<string, number[]>();

chatAndAskRouter.post("/matches/:id/react", async (req, res) => {
  try {
    const matchId = String(req.params.id);
    if (!MATCH_ID_RE.test(matchId)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
    const kind = typeof req.body?.kind === "string" ? req.body.kind : "";
    if (!VALID_REACTIONS.has(kind)) {
      res.status(400).json({ error: "Invalid reaction kind" });
      return;
    }

    const ip = req.ip || req.socket.remoteAddress || "unknown";
    if (!checkSlidingLimit(localReactionBuckets, ip, 25, 10_000)) {
      res.status(429).json({ error: "Too many reactions, slow down slightly" });
      return;
    }
    const now = Date.now();

    const matchCheck = await pool.query(`SELECT id FROM matches WHERE id = $1`, [matchId]);
    if (matchCheck.rowCount === 0) {
      res.status(404).json({ error: "Match not found" });
      return;
    }

    const reaction = {
      id: `${now}-${Math.random().toString(36).slice(2, 8)}`,
      kind,
    };
    await publishMatchEvent(matchId, {
      type: "reaction",
      matchId,
      reaction,
    });

    res.status(201).json({ reaction });
  } catch (err) {
    console.error("[react] error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});
