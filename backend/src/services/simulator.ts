import { pool } from "../db/pool.js";
import { env } from "../config/env.js";
import { recordBall, type DeliveryInput, type RecordedBallResult } from "./ballEngine.js";
import type { BallRecord } from "./scorecard.js";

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

export async function simulateNextBall(matchId: string): Promise<RecordedBallResult> {
  const matchRes = await pool.query<{
    id: string;
    status: string;
    current_innings: number;
    cycle: number;
  }>(`SELECT id, status, current_innings, cycle FROM matches WHERE id = $1`, [matchId]);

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
    await pool.query(
      `UPDATE matches SET cycle = $1, current_innings = 1, status = 'live' WHERE id = $2`,
      [cycle, matchId]
    );
  }

  const ballsRes = await pool.query<BallRecord>(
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
  let nextBatterIdx = 2;

  if (inningsBalls.length > 0) {
    const last = inningsBalls[inningsBalls.length - 1]!;
    const outCount = inningsBalls.filter((b) => b.is_wicket).length;
    nextBatterIdx = Math.min(2 + outCount, batters.length - 1);

    if (last.is_wicket) {
      striker = batters[nextBatterIdx] ?? last.batsman;
      non_striker = last.non_striker;
    } else {
      striker = last.batsman;
      non_striker = last.non_striker;
      const oddRuns = (last.runs_batter + (last.extra_type === "bye" || last.extra_type === "leg_bye" ? last.runs_extras : 0)) % 2 === 1;
      if (oddRuns) {
        [striker, non_striker] = [non_striker, striker];
      }
    }

    // Rotate strike at the start of a new over
    const lastOverLegal = inningsBalls.filter((b) => b.over_num === last.over_num && b.is_legal).length;
    if (last.over_num < over_num && lastOverLegal >= 6) {
      [striker, non_striker] = [non_striker, striker];
    }
  }

  const bowler = bowlers[(over_num - 1) % bowlers.length]!;
  const outcome = pickOutcome();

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

  return recordBall(matchId, delivery);
}

let simulatorTimer: NodeJS.Timeout | null = null;
let isTicking = false;

export function startDemoSimulator(): void {
  if (simulatorTimer || env.simulatorIntervalMs <= 0) return;
  const intervalMs = Math.max(1000, env.simulatorIntervalMs);
  console.log(`[simulator] Starting demo match loop every ${intervalMs}ms`);

  simulatorTimer = setInterval(async () => {
    if (isTicking) return;
    isTicking = true;
    try {
      await simulateNextBall("demo");
    } catch (err) {
      console.error("[simulator] tick error:", err);
    } finally {
      isTicking = false;
    }
  }, intervalMs);
}

export function stopDemoSimulator(): void {
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
}
