import { Router } from "express";
import { pool } from "../db/pool.js";
import { requireAuth, type AuthRequest } from "../middleware/auth.js";
import type { PredictionBucket } from "../services/scorecard.js";

export const predictionsRouter = Router();

const VALID_BUCKETS = new Set<PredictionBucket>(["0-5", "6-10", "11+"]);
const MATCH_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

predictionsRouter.post("/matches/:id/predictions", requireAuth, async (req: AuthRequest, res) => {
  const matchId = String(req.params.id);
  const userId = req.user!.id;
  const innings = Number(req.body?.innings);
  const over = Number(req.body?.over);
  const bucket = req.body?.bucket as PredictionBucket;

  if (!MATCH_ID_RE.test(matchId)) {
    res.status(400).json({ error: "Invalid match ID" });
    return;
  }
  if (!Number.isInteger(innings) || innings < 1 || innings > 2) {
    res.status(400).json({ error: "innings must be 1 or 2" });
    return;
  }
  if (!Number.isInteger(over) || over < 1) {
    res.status(400).json({ error: "over must be a positive integer" });
    return;
  }
  if (!VALID_BUCKETS.has(bucket)) {
    res.status(400).json({ error: "bucket must be '0-5', '6-10', or '11+'" });
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const matchRes = await client.query<{
      id: string;
      cycle: number;
      total_overs: number;
      current_innings: number;
      status: string;
    }>(
      `SELECT id, cycle, total_overs, current_innings, status
       FROM matches WHERE id = $1 FOR SHARE`,
      [matchId]
    );
    const match = matchRes.rows[0];
    if (!match) {
      await client.query("ROLLBACK");
      res.status(404).json({ error: "Match not found" });
      return;
    }
    if (over > match.total_overs) {
      await client.query("ROLLBACK");
      res.status(400).json({ error: `over cannot exceed ${match.total_overs}` });
      return;
    }
    if (match.status === "completed") {
      await client.query("ROLLBACK");
      res.status(409).json({ error: "Predictions locked: match has already completed" });
      return;
    }
    if (innings < match.current_innings) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: `Predictions locked: innings ${innings} has ended` });
      return;
    }

    // Lock prediction once any ball in that (innings, over) has been bowled
    const startedRes = await client.query(
      `SELECT 1 FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4 LIMIT 1`,
      [matchId, match.cycle, innings, over]
    );
    if ((startedRes.rowCount ?? 0) > 0) {
      await client.query("ROLLBACK");
      res.status(409).json({ error: `Predictions locked: over ${over} of innings ${innings} has already started` });
      return;
    }

    const insertRes = await client.query(
      `INSERT INTO predictions (match_id, cycle, user_id, innings, over_num, bucket)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, match_id, cycle, user_id, innings, over_num AS over, bucket, points_awarded, created_at`,
      [matchId, match.cycle, userId, innings, over, bucket]
    );

    await client.query("COMMIT");
    res.status(201).json({ prediction: insertRes.rows[0] });
  } catch (err: unknown) {
    await client.query("ROLLBACK").catch(() => {});
    const pgErr = err as { code?: string };
    if (pgErr.code === "23505") {
      res.status(409).json({ error: "You have already predicted this over" });
      return;
    }
    console.error("[predictions] create error:", err);
    res.status(500).json({ error: "Internal server error" });
  } finally {
    client.release();
  }
});

predictionsRouter.get("/matches/:id/predictions/me", requireAuth, async (req: AuthRequest, res) => {
  try {
    const matchId = String(req.params.id);
    if (!MATCH_ID_RE.test(matchId)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
    const matchRes = await pool.query<{ cycle: number }>(`SELECT cycle FROM matches WHERE id = $1`, [matchId]);
    const match = matchRes.rows[0];
    if (!match) {
      res.status(404).json({ error: "Match not found" });
      return;
    }

    const rowsRes = await pool.query(
      `SELECT id, innings, over_num AS over, bucket, points_awarded, created_at
       FROM predictions
       WHERE match_id = $1 AND cycle = $2 AND user_id = $3
       ORDER BY innings DESC, over_num DESC`,
      [matchId, match.cycle, req.user!.id]
    );
    res.json({ predictions: rowsRes.rows });
  } catch (err) {
    console.error("[predictions] me error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

predictionsRouter.get("/matches/:id/leaderboard", async (req, res) => {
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

    const lbRes = await pool.query(
      `SELECT u.id AS user_id, u.name,
              COALESCE(SUM(p.points_awarded), 0)::int AS points,
              COUNT(p.id)::int AS predictions_count
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY u.id, u.name
       ORDER BY points DESC, predictions_count ASC, u.name ASC
       LIMIT 25`,
      [matchId]
    );

    res.json({ leaderboard: lbRes.rows });
  } catch (err) {
    console.error("[leaderboard] error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});
