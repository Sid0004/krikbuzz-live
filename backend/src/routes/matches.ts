import { Router } from "express";
import { pool } from "../db/pool.js";
import { requireAuth, requireRole } from "../middleware/auth.js";
import { recordBall, publishMatchEvent, type DeliveryInput } from "../services/ballEngine.js";
import { computeMatchScorecard, type BallRecord } from "../services/scorecard.js";
import {
  getSimulatorStatus,
  resetDemoMatch,
  setSimulatorInterval,
  setSimulatorPaused,
  simulateNextBall,
  type OutcomeOverride,
} from "../services/simulator.js";

export const matchesRouter = Router();

const MATCH_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_EXTRA_TYPES = new Set<DeliveryInput["extra_type"]>([
  "none",
  "wide",
  "no_ball",
  "bye",
  "leg_bye",
]);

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
        const summariesRes = await pool.query(
          `SELECT innings, highlights FROM innings_summaries WHERE match_id = $1 AND cycle = $2 ORDER BY innings ASC`,
          [m.id, m.cycle]
        );
        const historyRes = await pool.query(
          `SELECT id, match_id, cycle, title, team_a, team_b,
                  inn1_runs, inn1_wickets, inn1_overs,
                  inn2_runs, inn2_wickets, inn2_overs,
                  result_text, top_batter, top_bowler, completed_at
           FROM match_history WHERE match_id = $1 ORDER BY cycle DESC LIMIT 10`,
          [m.id]
        );
        const scorecard = computeMatchScorecard(ballsRes.rows, m.current_innings);
        return {
          ...m,
          scorecard,
          summaries: summariesRes.rows,
          recentMatches: historyRes.rows,
        };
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
    const id = String(req.params.id);
    if (!MATCH_ID_RE.test(id)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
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
    const id = String(req.params.id);
    if (!MATCH_ID_RE.test(id)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
    const sinceRaw = typeof req.query.since === "string" ? Number(req.query.since) : 0;
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? Math.floor(sinceRaw) : 0;

    const matchCheck = await pool.query<{ id: string; cycle: number }>(
      `SELECT id, cycle FROM matches WHERE id = $1`,
      [id]
    );
    const match = matchCheck.rows[0];
    if (!match) {
      res.status(404).json({ error: "Match not found" });
      return;
    }

    const ballsRes = await pool.query<BallRecord>(
      `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND seq > $3 ORDER BY seq ASC`,
      [id, match.cycle, since]
    );

    res.json({ balls: ballsRes.rows });
  } catch (err) {
    console.error("[matches] balls error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

matchesRouter.get("/matches/:id/history", async (req, res) => {
  try {
    const id = String(req.params.id);
    if (!MATCH_ID_RE.test(id)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
    const histRes = await pool.query(
      `SELECT id, match_id, cycle, title, team_a, team_b,
              inn1_runs, inn1_wickets, inn1_overs,
              inn2_runs, inn2_wickets, inn2_overs,
              result_text, top_batter, top_bowler, completed_at
       FROM match_history WHERE match_id = $1 ORDER BY cycle DESC LIMIT 10`,
      [id]
    );
    res.json({ recentMatches: histRes.rows });
  } catch (err) {
    console.error("[matches] history error:", err);
    res.status(500).json({ error: "Internal server error" });
  }
});

matchesRouter.get("/matches/:id/history/:cycle", async (req, res) => {
  try {
    const id = String(req.params.id);
    const cycle = Number(req.params.cycle);
    if (!MATCH_ID_RE.test(id)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
    if (!Number.isInteger(cycle) || cycle < 1) {
      res.status(400).json({ error: "Invalid cycle number" });
      return;
    }

    const histRes = await pool.query<{
      id: string;
      match_id: string;
      cycle: number;
      title: string;
      team_a: string;
      team_b: string;
      inn1_runs: number;
      inn1_wickets: number;
      inn1_overs: string;
      inn2_runs: number;
      inn2_wickets: number;
      inn2_overs: string;
      result_text: string;
      top_batter: string | null;
      top_bowler: string | null;
      scorecard_json: unknown;
      completed_at: string;
    }>(
      `SELECT id, match_id, cycle, title, team_a, team_b,
              inn1_runs, inn1_wickets, inn1_overs,
              inn2_runs, inn2_wickets, inn2_overs,
              result_text, top_batter, top_bowler, scorecard_json, completed_at
       FROM match_history WHERE match_id = $1 AND cycle = $2`,
      [id, cycle]
    );
    const row = histRes.rows[0];
    if (!row) {
      res.status(404).json({ error: "Archived match not found" });
      return;
    }

    const [ballsRes, summariesRes] = await Promise.all([
      pool.query<BallRecord>(
        `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
        [id, cycle]
      ),
      pool.query(
        `SELECT innings, highlights FROM innings_summaries WHERE match_id = $1 AND cycle = $2 ORDER BY innings ASC`,
        [id, cycle]
      ),
    ]);

    const scorecard =
      row.scorecard_json ?? computeMatchScorecard(ballsRes.rows, 2);

    const { scorecard_json: _ignored, ...matchMeta } = row;
    void _ignored;

    res.json({
      match: matchMeta,
      scorecard,
      summaries: summariesRes.rows,
      balls: ballsRes.rows,
    });
  } catch (err) {
    console.error("[matches] history detail error:", err);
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
      if (!MATCH_ID_RE.test(id)) {
        res.status(400).json({ error: "Invalid match ID" });
        return;
      }
      const matchCheck = await pool.query<{ id: string; total_overs: number }>(
        `SELECT id, total_overs FROM matches WHERE id = $1`,
        [id]
      );
      const match = matchCheck.rows[0];
      if (!match) {
        res.status(404).json({ error: "Match not found" });
        return;
      }

      const hasExplicitCoords =
        req.body && (req.body.over_num !== undefined || req.body.ball_in_over !== undefined);

      if (hasExplicitCoords) {
        const innings = Number(req.body.innings ?? 1);
        const overNum = Number(req.body.over_num ?? 1);
        const ballInOver = Number(req.body.ball_in_over ?? 1);
        const runsBatter = Number(req.body.runs_batter ?? 0);
        const runsExtras = Number(req.body.runs_extras ?? 0);
        const extraType = (req.body.extra_type ?? "none") as DeliveryInput["extra_type"];
        const batsman = typeof req.body.batsman === "string" ? req.body.batsman.trim() : "Virat Kohli";
        const nonStriker =
          typeof req.body.non_striker === "string" ? req.body.non_striker.trim() : "Rohit Sharma";
        const bowler = typeof req.body.bowler === "string" ? req.body.bowler.trim() : "Mitchell Starc";

        if (!Number.isInteger(innings) || innings < 1 || innings > 2) {
          res.status(400).json({ error: "innings must be 1 or 2" });
          return;
        }
        if (!Number.isInteger(overNum) || overNum < 1 || overNum > match.total_overs) {
          res.status(400).json({ error: `over_num must be between 1 and ${match.total_overs}` });
          return;
        }
        if (!Number.isInteger(ballInOver) || ballInOver < 1 || ballInOver > 6) {
          res.status(400).json({ error: "ball_in_over must be between 1 and 6" });
          return;
        }
        if (!Number.isInteger(runsBatter) || runsBatter < 0 || runsBatter > 6) {
          res.status(400).json({ error: "runs_batter must be an integer between 0 and 6" });
          return;
        }
        if (!Number.isInteger(runsExtras) || runsExtras < 0 || runsExtras > 6) {
          res.status(400).json({ error: "runs_extras must be an integer between 0 and 6" });
          return;
        }
        if (!VALID_EXTRA_TYPES.has(extraType)) {
          res.status(400).json({ error: "Invalid extra_type" });
          return;
        }
        if (!batsman || batsman.length > 80 || !nonStriker || nonStriker.length > 80 || !bowler || bowler.length > 80) {
          res.status(400).json({ error: "Player names must be 1–80 characters" });
          return;
        }

        const input: DeliveryInput = {
          innings,
          over_num: overNum,
          ball_in_over: ballInOver,
          is_legal: req.body.is_legal !== false && extraType !== "wide" && extraType !== "no_ball",
          batsman,
          non_striker: nonStriker,
          bowler,
          runs_batter: runsBatter,
          runs_extras: runsExtras,
          extra_type: extraType,
          is_wicket: Boolean(req.body.is_wicket),
          wicket_type: req.body.wicket_type ? String(req.body.wicket_type).slice(0, 40) : null,
        };
        const result = await recordBall(id, input);
        res.status(201).json(result);
        return;
      }

      const hasOutcomeOptions =
        req.body &&
        (req.body.runs_batter !== undefined ||
          req.body.runs_extras !== undefined ||
          req.body.extra_type !== undefined ||
          req.body.is_wicket !== undefined);

      if (hasOutcomeOptions) {
        const runsBatter = req.body.runs_batter !== undefined ? Number(req.body.runs_batter) : 0;
        const runsExtras = req.body.runs_extras !== undefined ? Number(req.body.runs_extras) : undefined;
        const extraType = (req.body.extra_type ?? "none") as DeliveryInput["extra_type"];

        if (!Number.isInteger(runsBatter) || runsBatter < 0 || runsBatter > 6) {
          res.status(400).json({ error: "runs_batter must be an integer between 0 and 6" });
          return;
        }
        if (runsExtras !== undefined && (!Number.isInteger(runsExtras) || runsExtras < 0 || runsExtras > 6)) {
          res.status(400).json({ error: "runs_extras must be an integer between 0 and 6" });
          return;
        }
        if (!VALID_EXTRA_TYPES.has(extraType)) {
          res.status(400).json({ error: "Invalid extra_type" });
          return;
        }

        const override: OutcomeOverride = {
          runs_batter: runsBatter,
          extra_type: extraType,
          is_wicket: Boolean(req.body.is_wicket),
          wicket_type: req.body.wicket_type ? String(req.body.wicket_type).slice(0, 40) : null,
          ...(runsExtras !== undefined ? { runs_extras: runsExtras } : {}),
        };
        const result = await simulateNextBall(id, override);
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

matchesRouter.get(
  "/matches/:id/simulator",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    const id = String(req.params.id);
    if (!MATCH_ID_RE.test(id)) {
      res.status(400).json({ error: "Invalid match ID" });
      return;
    }
    res.json({ simulator: getSimulatorStatus() });
  }
);

matchesRouter.post(
  "/matches/:id/simulator",
  requireAuth,
  requireRole("admin"),
  async (req, res) => {
    try {
      const id = String(req.params.id);
      if (!MATCH_ID_RE.test(id)) {
        res.status(400).json({ error: "Invalid match ID" });
        return;
      }
      const matchCheck = await pool.query(`SELECT id FROM matches WHERE id = $1`, [id]);
      if (matchCheck.rowCount === 0) {
        res.status(404).json({ error: "Match not found" });
        return;
      }

      if (typeof req.body?.paused === "boolean") {
        setSimulatorPaused(req.body.paused);
      }
      if (req.body?.intervalMs !== undefined) {
        const ms = Number(req.body.intervalMs);
        if (!Number.isFinite(ms) || ms < 1000 || ms > 30000) {
          res.status(400).json({ error: "intervalMs must be between 1000 and 30000" });
          return;
        }
        setSimulatorInterval(ms);
      }

      if (req.body?.action === "complete_over") {
        const balls = [];
        for (let i = 0; i < 12; i++) {
          const r = await simulateNextBall(id);
          balls.push(r.ball);
          if (r.overCompleted || r.inningsCompleted) break;
        }
        res.json({ simulator: getSimulatorStatus(), balls });
        return;
      }

      if (req.body?.action === "reset") {
        if (id !== "demo") {
          res.status(400).json({ error: "Only demo match can be reset" });
          return;
        }
        const resetRes = await resetDemoMatch(id);
        res.json({ simulator: getSimulatorStatus(), ...resetRes });
        return;
      }

      if (req.body?.action === "clear_chat") {
        await pool.query(`DELETE FROM chat_messages WHERE match_id = $1`, [id]);
        await publishMatchEvent(id, { type: "chat_cleared", matchId: id });
        res.json({ simulator: getSimulatorStatus(), cleared: true });
        return;
      }

      res.json({ simulator: getSimulatorStatus() });
    } catch (err) {
      console.error("[matches] simulator control error:", err);
      res.status(500).json({ error: "Internal server error" });
    }
  }
);
