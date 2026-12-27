import { pool } from "../db/pool.js";
import { env } from "../config/env.js";
import {
  emitBallSideEffects,
  finalizeRecordedBallTx,
  publishMatchEvent,
  type DeliveryInput,
  type LockedMatchRow,
  type RecordedBallResult,
} from "./ballEngine.js";
import { computeMatchScorecard, type BallRecord } from "./scorecard.js";

export interface OutcomeOverride {
  runs_batter?: number;
  runs_extras?: number;
  extra_type?: DeliveryInput["extra_type"];
  is_legal?: boolean;
  is_wicket?: boolean;
  wicket_type?: string | null;
}

export interface SimulatorStatus {
  enabled: boolean;
  paused: boolean;
  intervalMs: number;
}

const IND_LINEUP = [
  "Rohit Sharma",
  "Yashasvi Jaiswal",
  "Virat Kohli",
  "Suryakumar Yadav",
  "Rishabh Pant",
  "Hardik Pandya",
  "Ravindra Jadeja",
  "Axar Patel",
  "Kuldeep Yadav",
  "Jasprit Bumrah",
  "Arshdeep Singh",
];

const AUS_LINEUP = [
  "Travis Head",
  "Mitchell Marsh",
  "Glenn Maxwell",
  "Josh Inglis",
  "Marcus Stoinis",
  "Tim David",
  "Matthew Wade",
  "Pat Cummins",
  "Mitchell Starc",
  "Adam Zampa",
  "Josh Hazlewood",
];

const IND_BOWLERS = ["Jasprit Bumrah", "Arshdeep Singh", "Hardik Pandya", "Kuldeep Yadav", "Axar Patel"];
const AUS_BOWLERS = ["Mitchell Starc", "Pat Cummins", "Josh Hazlewood", "Adam Zampa", "Glenn Maxwell"];
const WICKET_TYPES = ["caught", "bowled", "lbw", "caught & bowled", "run out"];

function pickOutcome(): {
  runs_batter: number;
  runs_extras: number;
  extra_type: DeliveryInput["extra_type"];
  is_legal: boolean;
  is_wicket: boolean;
  wicket_type: string | null;
} {
  const r = Math.random();
  if (r < 0.28) {
    return { runs_batter: 0, runs_extras: 0, extra_type: "none", is_legal: true, is_wicket: false, wicket_type: null };
  }
  if (r < 0.58) {
    return { runs_batter: 1, runs_extras: 0, extra_type: "none", is_legal: true, is_wicket: false, wicket_type: null };
  }
  if (r < 0.70) {
    return { runs_batter: 2, runs_extras: 0, extra_type: "none", is_legal: true, is_wicket: false, wicket_type: null };
  }
  if (r < 0.85) {
    return { runs_batter: 4, runs_extras: 0, extra_type: "none", is_legal: true, is_wicket: false, wicket_type: null };
  }
  if (r < 0.91) {
    return { runs_batter: 6, runs_extras: 0, extra_type: "none", is_legal: true, is_wicket: false, wicket_type: null };
  }
  if (r < 0.94) {
    return { runs_batter: 0, runs_extras: 1, extra_type: "wide", is_legal: false, is_wicket: false, wicket_type: null };
  }
  if (r < 0.95) {
    return { runs_batter: 1, runs_extras: 1, extra_type: "no_ball", is_legal: false, is_wicket: false, wicket_type: null };
  }
  const wType = WICKET_TYPES[Math.floor(Math.random() * WICKET_TYPES.length)] ?? "caught";
  return { runs_batter: 0, runs_extras: 0, extra_type: "none", is_legal: true, is_wicket: true, wicket_type: wType };
}

export async function simulateNextBall(
  matchId: string,
  override?: OutcomeOverride
): Promise<RecordedBallResult> {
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

    let cycle = match.cycle;
    let innings = match.current_innings;

    // Loop the demo match seamlessly once 2nd innings completes
    if (match.status === "completed") {
      if (matchId !== "demo") {
        throw new Error(`Match ${matchId} is already completed`);
      }
      cycle += 1;
      innings = 1;
      await client.query(
        `UPDATE matches SET cycle = $1, current_innings = 1, status = 'live' WHERE id = $2`,
        [cycle, matchId]
      );
      match.cycle = cycle;
      match.current_innings = 1;
      match.status = "live";

      // Prune very old demo cycles (>5 cycles behind) to keep storage bounded on long runs
      if (cycle > 6) {
        await client.query(`DELETE FROM balls WHERE match_id = $1 AND cycle < $2`, [
          matchId,
          cycle - 5,
        ]);
        await client.query(`DELETE FROM innings_summaries WHERE match_id = $1 AND cycle < $2`, [
          matchId,
          cycle - 5,
        ]);
      }
    }

    const ballsRes = await client.query<BallRecord>(
      `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 ORDER BY seq ASC`,
      [matchId, cycle, innings]
    );
    const inningsBalls = ballsRes.rows;

    const batters = innings === 1 ? IND_LINEUP : AUS_LINEUP;
    const bowlers = innings === 1 ? AUS_BOWLERS : IND_BOWLERS;

    const legalBalls = inningsBalls.filter((b) => b.is_legal).length;
    const over_num = Math.floor(legalBalls / 6) + 1;
    const ball_in_over = (legalBalls % 6) + 1;

    let striker = batters[0]!;
    let non_striker = batters[1]!;

    if (inningsBalls.length > 0) {
      const last = inningsBalls[inningsBalls.length - 1]!;
      const dismissedSet = new Set(
        inningsBalls.filter((b) => b.is_wicket).map((b) => b.batsman)
      );

      if (last.is_wicket) {
        non_striker = last.non_striker;
        const incoming = batters.find(
          (name) => !dismissedSet.has(name) && name !== non_striker
        );
        striker = incoming ?? batters[batters.length - 1]!;
      } else {
        striker = last.batsman;
        non_striker = last.non_striker;
        const oddRuns =
          (last.runs_batter +
            (last.extra_type === "bye" || last.extra_type === "leg_bye" ? last.runs_extras : 0)) %
            2 ===
          1;
        if (oddRuns) {
          [striker, non_striker] = [non_striker, striker];
        }
      }

      // Rotate strike at the start of a new over
      const lastOverLegal = inningsBalls.filter(
        (b) => b.over_num === last.over_num && b.is_legal
      ).length;
      if (last.over_num < over_num && lastOverLegal >= 6) {
        [striker, non_striker] = [non_striker, striker];
      }
    }

    const bowler = bowlers[(over_num - 1) % bowlers.length]!;
    const randomOutcome = pickOutcome();
    const extraType = override?.extra_type ?? randomOutcome.extra_type;
    const isLegal =
      override?.is_legal !== undefined
        ? override.is_legal
        : override?.extra_type !== undefined
        ? extraType !== "wide" && extraType !== "no_ball"
        : randomOutcome.is_legal;
    const isWicket = override?.is_wicket ?? (override ? false : randomOutcome.is_wicket);
    const outcome = override
      ? {
          runs_batter: override.runs_batter ?? 0,
          runs_extras:
            override.runs_extras ??
            (extraType === "wide" || extraType === "no_ball" || extraType === "bye" || extraType === "leg_bye"
              ? 1
              : 0),
          extra_type: extraType,
          is_legal: isLegal,
          is_wicket: isWicket,
          wicket_type: isWicket ? override.wicket_type ?? "caught" : null,
        }
      : randomOutcome;

    const delivery: DeliveryInput = {
      innings,
      over_num,
      ball_in_over,
      is_legal: outcome.is_legal,
      batsman: striker,
      non_striker,
      bowler,
      runs_batter: outcome.runs_batter,
      runs_extras: outcome.runs_extras,
      extra_type: outcome.extra_type,
      is_wicket: outcome.is_wicket,
      wicket_type: outcome.wicket_type,
    };

    txOut = await finalizeRecordedBallTx(client, match, delivery);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  return emitBallSideEffects(matchId, txOut);
}

let simulatorTimer: NodeJS.Timeout | null = null;
let autoResumeTimer: NodeJS.Timeout | null = null;
let isTicking = false;
let simulatorStarted = false;
let simulatorPaused = false;
let currentIntervalMs = Math.max(1000, env.simulatorIntervalMs || 3000);
const AUTO_RESUME_AFTER_PAUSE_MS = 5 * 60 * 1000;

export function getSimulatorStatus(): SimulatorStatus {
  return {
    enabled: env.simulatorIntervalMs > 0,
    paused: simulatorPaused,
    intervalMs: currentIntervalMs,
  };
}

function scheduleSimulatorTimer(): void {
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
  if (!simulatorStarted || env.simulatorIntervalMs <= 0 || simulatorPaused) return;

  simulatorTimer = setInterval(async () => {
    if (isTicking || simulatorPaused) return;
    isTicking = true;
    try {
      await simulateNextBall("demo");
    } catch (err) {
      console.error("[simulator] tick error:", err);
    } finally {
      isTicking = false;
    }
  }, currentIntervalMs);
}

export function setSimulatorPaused(paused: boolean): SimulatorStatus {
  simulatorPaused = paused;
  if (autoResumeTimer) {
    clearTimeout(autoResumeTimer);
    autoResumeTimer = null;
  }
  if (paused && simulatorStarted && env.simulatorIntervalMs > 0) {
    autoResumeTimer = setTimeout(() => {
      simulatorPaused = false;
      autoResumeTimer = null;
      scheduleSimulatorTimer();
    }, AUTO_RESUME_AFTER_PAUSE_MS);
    autoResumeTimer.unref();
  }
  scheduleSimulatorTimer();
  return getSimulatorStatus();
}

export function setSimulatorInterval(intervalMs: number): SimulatorStatus {
  currentIntervalMs = Math.min(30000, Math.max(1000, Math.floor(intervalMs)));
  scheduleSimulatorTimer();
  return getSimulatorStatus();
}

export async function resetDemoMatch(matchId: string): Promise<{ cycle: number }> {
  const client = await pool.connect();
  let newCycle = 1;
  try {
    await client.query("BEGIN");
    const matchRes = await client.query<{ cycle: number }>(
      `SELECT cycle FROM matches WHERE id = $1 FOR UPDATE`,
      [matchId]
    );
    const match = matchRes.rows[0];
    if (!match) {
      throw new Error(`Match not found: ${matchId}`);
    }
    newCycle = match.cycle + 1;
    await client.query(
      `UPDATE matches SET cycle = $1, current_innings = 1, status = 'live' WHERE id = $2`,
      [newCycle, matchId]
    );
    if (newCycle > 3) {
      await client.query(`DELETE FROM balls WHERE match_id = $1 AND cycle < $2`, [
        matchId,
        newCycle - 2,
      ]);
      await client.query(`DELETE FROM innings_summaries WHERE match_id = $1 AND cycle < $2`, [
        matchId,
        newCycle - 2,
      ]);
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }

  const scorecard = computeMatchScorecard([], 1);
  await publishMatchEvent(matchId, {
    type: "match_reset",
    matchId,
    cycle: newCycle,
    scorecard,
  });

  return { cycle: newCycle };
}

export function startDemoSimulator(): void {
  if (simulatorTimer || env.simulatorIntervalMs <= 0) return;
  simulatorStarted = true;
  currentIntervalMs = Math.max(1000, env.simulatorIntervalMs);
  console.log(`[simulator] Starting demo match loop every ${currentIntervalMs}ms`);
  scheduleSimulatorTimer();
}

export function stopDemoSimulator(): void {
  simulatorStarted = false;
  simulatorPaused = false;
  if (autoResumeTimer) {
    clearTimeout(autoResumeTimer);
    autoResumeTimer = null;
  }
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
}
