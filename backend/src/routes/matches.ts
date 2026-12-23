import { Router } from "express";
import { pool } from "../db/pool.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { recordBall, type DeliveryInput } from "../services/ballEngine.js";
import { computeMatchScorecard, type BallRecord } from "../services/scorecard.js";
import { simulateNextBall } from "../services/simulator.js";

export const matchesRouter = Router();

interface MatchRow {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: string;
  current_innings: number;
  total_overs: number;
  next_seq: number;
  cycle: number;
  created_at: string;
}

matchesRouter.get("/matches", async (_req, res) => {
  try {
    const matchRes = await pool.query<MatchRow>(
      `SELECT * FROM matches ORDER BY CASE WHEN id = 'demo' THEN 0 ELSE 1 END, created_at DESC`
    );

    const matches = await Promise.all(
      matchRes.rows.map(async (m) => {
        const ballsRes = await pool.query<BallRecord>(
          `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
          [m.id, m.cycle]
        );
        const scorecard = computeMatchScorecard(ballsRes.rows, m.current_innings);
        return { ...m, scorecard };
      })
    );

    res.json({ matches });
  } catch (err) {
    console.error("[matches] list error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

matchesRouter.get("/matches/:id", async (req, res) => {
  try {
    const { id } = req.params;
    const matchRes = await pool.query<MatchRow>(`SELECT * FROM matches WHERE id = $1`, [id]);
    const match = matchRes.rows[0];
    if (!match) {
      res.status(404).json({ error: "Match not found" });
      return;
    }

    const ballsRes = await pool.query<BallRecord>(
      `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
      [match.id, match.cycle]
    );
    const scorecard = computeMatchScorecard(ballsRes.rows, match.current_innings);
    const summariesRes = await pool.query(
      `SELECT innings, highlights FROM innings_summaries WHERE match_id = $1 AND cycle = $2 ORDER BY innings ASC`,
      [match.id, match.cycle]
    );

    res.json({ match: { ...match, scorecard, summaries: summariesRes.rows } });
  } catch (err) {
    console.error("[matches] get error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

matchesRouter.get("/matches/:id/balls", async (req, res) => {
  try {
    const id = req.params.id;
    const sinceRaw = typeof req.query.since === "string" ? Number(req.query.since) : 0;
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? Math.floor(sinceRaw) : 0;

    const matchCheck = await pool.query(`SELECT id FROM matches WHERE id = $1`, [id]);
    if (matchCheck.rowCount === 0) {
      res.status(404).json({ error: "Match not found" });
      return;
    }

    const ballsRes = await pool.query<BallRecord>(
      `SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq ASC`,
      [id, since]
    );

    res.json({ balls: ballsRes.rows });
  } catch (err) {
    console.error("[matches] balls error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

matchesRouter.post(
  "/matches/:id/simulate",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    try {
      const id = String(req.params.id);
      const matchCheck = await pool.query(`SELECT id FROM matches WHERE id = $1`, [id]);
      if (matchCheck.rowCount === 0) {
        res.status(404).json({ error: "Match not found" });
        return;
      }

      if (req.body && typeof req.body.runs_batter === "number") {
        const input: DeliveryInput = {
          innings: Number(req.body.innings ?? 1),
          over_num: Number(req.body.over_num ?? 1),
          ball_in_over: Number(req.body.ball_in_over ?? 1),
          is_legal: req.body.is_legal !== false,
          batsman: String(req.body.batsman ?? "Virat Kohli"),
          non_striker: String(req.body.non_striker ?? "Rohit Sharma"),
          bowler: String(req.body.bowler ?? "Mitchell Starc"),
          runs_batter: Number(req.body.runs_batter),
          runs_extras: Number(req.body.runs_extras ?? 0),
          extra_type: req.body.extra_type ?? "none",
          is_wicket: Boolean(req.body.is_wicket),
          wicket_type: req.body.wicket_type ? String(req.body.wicket_type) : null,
        };
        const result = await recordBall(id, input);
        res.status(201).json(result);
        return;
      }

      const result = await simulateNextBall(id);
      res.status(201).json(result);
    } catch (err) {
      console.error("[matches] simulate error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);
