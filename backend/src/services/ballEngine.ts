import { EventEmitter } from "node:events";
import type { PoolClient } from "pg";
import { pool } from "../db/pool.js";
import { redisPub } from "../redis/client.js";
import {
  computeMatchScorecard,
  scorePrediction,
  type BallRecord,
  type MatchScorecard,
  type PredictionBucket,
} from "./scorecard.js";

export const localMatchBus = new EventEmitter();
localMatchBus.setMaxListeners(200);

export interface DeliveryInput {
  innings: number;
  over_num: number;
  ball_in_over: number;
  is_legal: boolean;
  batsman: string;
  non_striker: string;
  bowler: string;
  runs_batter: number;
  runs_extras: number;
  extra_type: "none" | "wide" | "no_ball" | "bye" | "leg_bye";
  is_wicket: boolean;
  wicket_type: string | null;
}

export interface LockedMatchRow {
  id: string;
  current_innings: number;
  total_overs: number;
  next_seq: number;
  cycle: number;
  status: string;
}

export interface RecordedBallResult {
  ball: BallRecord;
  scorecard: MatchScorecard;
  overCompleted: boolean;
  inningsCompleted: boolean;
  matchStatus: "live" | "innings_break" | "completed";
  cycle: number;
}

type CommentaryHook = (ball: BallRecord, scorecard: MatchScorecard) => Promise<void>;
type InningsSummaryHook = (matchId: string, cycle: number, innings: number) => Promise<void>;

let commentaryHook: CommentaryHook | null = null;
let inningsSummaryHook: InningsSummaryHook | null = null;

export function registerAiHooks(hooks: {
  onBallCommentary?: CommentaryHook;
  onInningsComplete?: InningsSummaryHook;
}) {
  if (hooks.onBallCommentary) commentaryHook = hooks.onBallCommentary;
  if (hooks.onInningsComplete) inningsSummaryHook = hooks.onInningsComplete;
}

export async function publishMatchEvent(matchId: string, payload: Record<string, unknown>): Promise<void> {
  const serialized = JSON.stringify(payload);
  if (redisPub.status === "ready") {
    try {
      await redisPub.publish(`match:${matchId}:balls`, serialized);
      return;
    } catch (err) {
      console.error("[redisPub] publish error, falling back to local bus:", (err as Error).message);
    }
  }
  localMatchBus.emit(`match:${matchId}`, serialized);
}

export async function finalizeRecordedBallTx(
  client: PoolClient,
  match: LockedMatchRow,
  input: DeliveryInput
): Promise<{
  ball: BallRecord;
  cycle: number;
  overCompleted: boolean;
  inningsCompleted: boolean;
  nextInnings: number;
  nextStatus: "live" | "innings_break" | "completed";
  allCycleBalls: BallRecord[];
}> {
  const cycle = match.cycle;
  const seq = match.next_seq + 1;

  const insertRes = await client.query<BallRecord>(
    `INSERT INTO balls (
      match_id, cycle, seq, innings, over_num, ball_in_over, is_legal,
      batsman, non_striker, bowler, runs_batter, runs_extras, extra_type,
      is_wicket, wicket_type
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
    RETURNING *`,
    [
      match.id,
      cycle,
      seq,
      input.innings,
      input.over_num,
      input.ball_in_over,
      input.is_legal,
      input.batsman,
      input.non_striker,
      input.bowler,
      input.runs_batter,
      input.runs_extras,
      input.extra_type,
      input.is_wicket,
      input.wicket_type,
    ]
  );

  const ball = insertRes.rows[0]!;

  const cycleBallsRes = await client.query<BallRecord>(
    `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
    [match.id, cycle]
  );
  const allCycleBalls = cycleBallsRes.rows;

  const inningsBalls = allCycleBalls.filter((b) => b.innings === input.innings);
  const legalBallsInInnings = inningsBalls.filter((b) => b.is_legal).length;
  const wicketsInInnings = inningsBalls.filter((b) => b.is_wicket).length;

  const overBalls = inningsBalls.filter((b) => b.over_num === input.over_num);
  const legalInOver = overBalls.filter((b) => b.is_legal).length;
  const overCompleted = input.is_legal && legalInOver >= 6;

  if (overCompleted) {
    const overRuns = overBalls.reduce((sum, b) => sum + b.runs_batter + b.runs_extras, 0);
    const predsRes = await client.query<{ id: string; bucket: PredictionBucket }>(
      `SELECT id, bucket FROM predictions
       WHERE match_id = $1 AND cycle = $2 AND innings = $3 AND over_num = $4 AND points_awarded IS NULL`,
      [match.id, cycle, input.innings, input.over_num]
    );
    for (const pred of predsRes.rows) {
      const pts = scorePrediction(pred.bucket, overRuns);
      await client.query(`UPDATE predictions SET points_awarded = $1 WHERE id = $2`, [pts, pred.id]);
    }
  }

  let targetChased = false;
  if (input.innings === 2) {
    const inn1Runs = allCycleBalls
      .filter((b) => b.innings === 1)
      .reduce((sum, b) => sum + b.runs_batter + b.runs_extras, 0);
    const inn2Runs = inningsBalls.reduce((sum, b) => sum + b.runs_batter + b.runs_extras, 0);
    if (inn2Runs > inn1Runs) {
      targetChased = true;
    }
  }

  const inningsCompleted =
    legalBallsInInnings >= match.total_overs * 6 || wicketsInInnings >= 10 || targetChased;

  let nextInnings = input.innings;
  let nextStatus: "live" | "innings_break" | "completed" = "live";

  if (inningsCompleted) {
    if (input.innings === 1) {
      nextInnings = 2;
      nextStatus = "live";
    } else {
      nextInnings = 2;
      nextStatus = "completed";
    }
  }

  await client.query(
    `UPDATE matches SET next_seq = $1, current_innings = $2, status = $3 WHERE id = $4`,
    [seq, nextInnings, nextStatus, match.id]
  );

  return {
    ball,
    cycle,
    overCompleted,
    inningsCompleted,
    nextInnings,
    nextStatus,
    allCycleBalls,
  };
}

export async function saveCompletedMatchHistory(
  db: { query: PoolClient["query"] },
  params: {
    matchId: string;
    cycle: number;
    title: string;
    teamA: string;
    teamB: string;
    scorecard: MatchScorecard;
  }
): Promise<boolean> {
  const { matchId, cycle, title, teamA, teamB, scorecard } = params;
  const inn1 = scorecard.innings[0];
  const inn2 = scorecard.innings[1];
  if (!inn1 || !inn2) return false;

  let resultText = "Match Tied!";
  if (inn2.runs > inn1.runs) {
    resultText = `${teamB} won by ${Math.max(1, 10 - inn2.wickets)} wicket(s)`;
  } else if (inn1.runs > inn2.runs) {
    resultText = `${teamA} won by ${inn1.runs - inn2.runs} run(s)`;
  }

  const allBatters = scorecard.innings.flatMap((i) => i.batters ?? []);
  const topBat = [...allBatters].sort((a, b) => b.runs - a.runs)[0];
  const topBatStr = topBat ? `${topBat.name} ${topBat.runs}(${topBat.balls})` : null;

  const allBowlers = scorecard.innings.flatMap((i) => i.bowlers ?? []);
  const topBowl = [...allBowlers].sort(
    (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded
  )[0];
  const topBowlStr = topBowl ? `${topBowl.name} ${topBowl.wickets}/${topBowl.runsConceded}` : null;

  await db.query(
    `INSERT INTO match_history (
      match_id, cycle, title, team_a, team_b,
      inn1_runs, inn1_wickets, inn1_overs,
      inn2_runs, inn2_wickets, inn2_overs,
      result_text, top_batter, top_bowler, scorecard_json
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb)
    ON CONFLICT (match_id, cycle) DO NOTHING`,
    [
      matchId,
      cycle,
      title,
      teamA,
      teamB,
      inn1.runs,
      inn1.wickets,
      inn1.overs,
      inn2.runs,
      inn2.wickets,
      inn2.overs,
      resultText,
      topBatStr,
      topBowlStr,
      JSON.stringify(scorecard),
    ]
  );

  await db.query(
    `DELETE FROM match_history
     WHERE match_id = $1 AND id NOT IN (
       SELECT id FROM match_history WHERE match_id = $1 ORDER BY cycle DESC LIMIT 12
     )`,
    [matchId]
  );

  return true;
}

export async function emitBallSideEffects(
  matchId: string,
  txOut: Awaited<ReturnType<typeof finalizeRecordedBallTx>>
): Promise<RecordedBallResult> {
  const { ball, cycle, overCompleted, inningsCompleted, nextInnings, nextStatus, allCycleBalls } =
    txOut;
  const scorecard = computeMatchScorecard(allCycleBalls, nextInnings);

  await publishMatchEvent(matchId, {
    type: "ball",
    seq: ball.seq,
    matchId,
    cycle,
    matchStatus: nextStatus,
    currentInnings: nextInnings,
    ball,
    scorecard,
    overCompleted,
    inningsCompleted,
  });

  if (overCompleted) {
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
    await publishMatchEvent(matchId, {
      type: "leaderboard",
      matchId,
      leaderboard: lbRes.rows,
    });
  }

  if (commentaryHook) {
    void commentaryHook(ball, scorecard).catch((err) => {
      console.error("[ai] commentary hook failed:", err);
    });
  }

  if (inningsCompleted && inningsSummaryHook) {
    void inningsSummaryHook(matchId, cycle, ball.innings).catch((err) => {
      console.error("[ai] innings summary hook failed:", err);
    });
  }

  if (nextStatus === "completed") {
    try {
      const mRes = await pool.query<{ title: string; team_a: string; team_b: string }>(
        `SELECT title, team_a, team_b FROM matches WHERE id = $1`,
        [matchId]
      );
      const mRow = mRes.rows[0];
      if (mRow) {
        const saved = await saveCompletedMatchHistory(pool, {
          matchId,
          cycle,
          title: mRow.title,
          teamA: mRow.team_a,
          teamB: mRow.team_b,
          scorecard,
        });

        if (saved) {
          const histRes = await pool.query(
            `SELECT id, match_id, cycle, title, team_a, team_b,
                    inn1_runs, inn1_wickets, inn1_overs,
                    inn2_runs, inn2_wickets, inn2_overs,
                    result_text, top_batter, top_bowler, completed_at
             FROM match_history WHERE match_id = $1 ORDER BY cycle DESC LIMIT 10`,
            [matchId]
          );

          await publishMatchEvent(matchId, {
            type: "match_history",
            matchId,
            recentMatches: histRes.rows,
          });
        }
      }
    } catch (err) {
      console.error("[history] failed to save completed match:", err);
    }
  }

  return { ball, scorecard, overCompleted, inningsCompleted, matchStatus: nextStatus, cycle };
}

export async function recordBall(matchId: string, input: DeliveryInput): Promise<RecordedBallResult> {
  const client = await pool.connect();
  let txOut: Awaited<ReturnType<typeof finalizeRecordedBallTx>>;

  try {
    await client.query("BEGIN");

    const matchRes = await client.query<LockedMatchRow>(
      `SELECT id, current_innings, total_overs, next_seq, cycle, status
       FROM matches WHERE id = $1 FOR UPDATE`,
      [matchId]
    );

    const match = matchRes.rows[0];
    if (!match) {
      throw new Error(`Match not found: ${matchId}`);
    }

    txOut = await finalizeRecordedBallTx(client, match, input);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return emitBallSideEffects(matchId, txOut);
}

