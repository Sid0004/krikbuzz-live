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

