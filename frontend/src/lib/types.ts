export type UserRole = "fan" | "admin";

export interface User {
  id: string;
  email: string;
  name: string;
  role: UserRole;
}

export interface BallRecord {
  id?: string;
  match_id: string;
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
  batters?: BatterStats[];
  bowlers?: BowlerStats[];
}

export interface MatchScorecard {
  innings: InningsScorecard[];
  current: InningsScorecard;
  striker: string | null;
  nonStriker: string | null;
  currentBowler: string | null;
  recentBalls: BallRecord[];
}

export interface MatchHistoryItem {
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
  completed_at: string;
}

export interface MatchHistoryDetail {
  match: MatchHistoryItem;
  scorecard: MatchScorecard;
  summaries: InningsSummaryItem[];
  balls: BallRecord[];
}

export interface MatchSummary {
  id: string;
  title: string;
  team_a: string;
  team_b: string;
  status: string;
  current_innings: number;
  total_overs: number;
  next_seq: number;
  cycle: number;
  scorecard: MatchScorecard;
  summaries?: InningsSummaryItem[];
  recentMatches?: MatchHistoryItem[];
}

export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface PredictionRecord {
  id: string;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  points_awarded: number | null;
}

export interface LeaderboardEntry {
  user_id: string;
  name: string;
  points: number;
  predictions_count?: number;
}

export interface ChatMessage {
  id: string;
  match_id: string;
  user_id: string;
  user_name: string;
  text: string;
  created_at: string;
}

export interface InningsSummaryItem {
  innings: number;
  highlights: string[];
}
