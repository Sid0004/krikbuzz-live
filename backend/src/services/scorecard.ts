export interface BallRecord {
  id?: string;
  match_id: string;
  cycle?: number;
  seq: number;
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
  commentary: string | null;
  created_at?: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: string;
  out: boolean;
  wicketType: string | null;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: string;
}

export interface InningsScorecard {
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: string;
  batters: BatterStats[];
  bowlers: BowlerStats[];
}

export interface MatchScorecard {
  innings: InningsScorecard[];
  current: InningsScorecard;
  striker: string | null;
  nonStriker: string | null;
  currentBowler: string | null;
  recentBalls: BallRecord[];
}

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function computeInningsScorecard(balls: BallRecord[], innings: number): InningsScorecard {
  const inningsBalls = balls.filter((b) => b.innings === innings);
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  const batterMap = new Map<
    string,
    { runs: number; balls: number; fours: number; sixes: number; out: boolean; wicketType: string | null }
  >();
  const bowlerMap = new Map<
    string,
    { legalBalls: number; runsConceded: number; wickets: number }
  >();

  for (const b of inningsBalls) {
    runs += b.runs_batter + b.runs_extras;
    if (b.is_wicket) wickets += 1;
    if (b.is_legal) legalBalls += 1;

    const bat = batterMap.get(b.batsman) ?? {
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      out: false,
      wicketType: null,
    };
    bat.runs += b.runs_batter;
    if (b.extra_type !== "wide") {
      bat.balls += 1;
    }
    if (b.runs_batter === 4) bat.fours += 1;
    if (b.runs_batter === 6) bat.sixes += 1;
    if (b.is_wicket) {
      bat.out = true;
      bat.wicketType = b.wicket_type;
    }
    batterMap.set(b.batsman, bat);

    if (!batterMap.has(b.non_striker)) {
      batterMap.set(b.non_striker, {
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        wicketType: null,
      });
    }

    const bowl = bowlerMap.get(b.bowler) ?? {
      legalBalls: 0,
      runsConceded: 0,
      wickets: 0,
    };
    if (b.is_legal) bowl.legalBalls += 1;
    if (b.extra_type !== "bye" && b.extra_type !== "leg_bye") {
      bowl.runsConceded += b.runs_batter + b.runs_extras;
    }
    if (b.is_wicket && b.wicket_type !== "run out") {
      bowl.wickets += 1;
    }
    bowlerMap.set(b.bowler, bowl);
  }

  const batters: BatterStats[] = Array.from(batterMap.entries()).map(([name, s]) => ({
    name,
    runs: s.runs,
    balls: s.balls,
    fours: s.fours,
    sixes: s.sixes,
    strikeRate: s.balls > 0 ? ((s.runs / s.balls) * 100).toFixed(1) : "0.0",
    out: s.out,
    wicketType: s.wicketType,
  }));

  const bowlers: BowlerStats[] = Array.from(bowlerMap.entries()).map(([name, s]) => ({
    name,
    legalBalls: s.legalBalls,
    overs: formatOvers(s.legalBalls),
    runsConceded: s.runsConceded,
    wickets: s.wickets,
    economy: s.legalBalls > 0 ? (s.runsConceded / (s.legalBalls / 6)).toFixed(2) : "0.00",
  }));

  return {
    innings,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: legalBalls > 0 ? (runs / (legalBalls / 6)).toFixed(2) : "0.00",
    batters,
    bowlers,
  };
}

export function computeMatchScorecard(balls: BallRecord[], currentInnings: number): MatchScorecard {
  const inn1 = computeInningsScorecard(balls, 1);
  const inn2 = computeInningsScorecard(balls, 2);
  const inningsList =
    inn2.legalBalls > 0 || inn2.runs > 0 || currentInnings === 2 ? [inn1, inn2] : [inn1];
  const current = currentInnings === 2 ? inn2 : inn1;
  const latest = balls[balls.length - 1] ?? null;

  return {
    innings: inningsList,
    current,
    striker: latest ? latest.batsman : null,
    nonStriker: latest ? latest.non_striker : null,
    currentBowler: latest ? latest.bowler : null,
    recentBalls: balls.slice(-12),
  };
}

export type PredictionBucket = "0-5" | "6-10" | "11+";

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

export function scorePrediction(predicted: PredictionBucket, actualRuns: number): number {
  const order: PredictionBucket[] = ["0-5", "6-10", "11+"];
  const actualBucket = bucketForRuns(actualRuns);
  const diff = Math.abs(order.indexOf(predicted) - order.indexOf(actualBucket));
  if (diff === 0) return 10;
  if (diff === 1) return 3;
  return 0;
}
