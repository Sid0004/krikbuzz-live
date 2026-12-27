import type {
  BallRecord,
  ChatMessage,
  LeaderboardEntry,
  MatchHistoryDetail,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  User,
} from "./types";

const RAW_API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const RAW_WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:4000";

function resolveLoopbackUrl(raw: string, ws = false): string {
  if (typeof window === "undefined") return raw;
  const host = window.location.hostname;
  if (!raw || raw === "/") {
    if (ws) {
      const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
      return `${proto}//${window.location.host}`;
    }
    return window.location.origin;
  }
  if (host !== "localhost" && host !== "127.0.0.1") {
    return raw.replace("://localhost", `://${host}`).replace("://127.0.0.1", `://${host}`);
  }
  return raw;
}

export function getApiUrl(): string {
  return resolveLoopbackUrl(RAW_API_URL, false);
}

export function getWsUrl(): string {
  return resolveLoopbackUrl(RAW_WS_URL, true);
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${getApiUrl()}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers ?? {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export function fetchMatches(): Promise<{ matches: MatchSummary[] }> {
  return request("/api/matches");
}

export function fetchBallsSince(matchId: string, since: number): Promise<{ balls: BallRecord[] }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`);
}

export function login(email: string, password: string): Promise<{ token: string; user: User }> {
  return request("/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
}

export function signup(
  email: string,
  password: string,
  name: string
): Promise<{ token: string; user: User }> {
  return request("/api/auth/signup", {
    method: "POST",
    body: JSON.stringify({ email, password, name }),
  });
}

export function fetchMe(token: string): Promise<{ user: User }> {
  return request("/api/auth/me", {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export interface SimulateBallOptions {
  runs_batter?: number;
  runs_extras?: number;
  extra_type?: "none" | "wide" | "no_ball" | "bye" | "leg_bye";
  is_wicket?: boolean;
  wicket_type?: string | null;
}

export interface SimulatorStatus {
  enabled: boolean;
  paused: boolean;
  intervalMs: number;
}

export function simulateBall(
  matchId: string,
  token: string,
  options?: SimulateBallOptions
): Promise<unknown> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/simulate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(options ?? {}),
  });
}

export function fetchSimulatorStatus(
  matchId: string,
  token: string
): Promise<{ simulator: SimulatorStatus }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/simulator`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function controlSimulator(
  matchId: string,
  token: string,
  payload: { paused?: boolean; intervalMs?: number; action?: "complete_over" | "reset" | "clear_chat" }
): Promise<{ simulator: SimulatorStatus }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/simulator`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify(payload),
  });
}

export function submitPrediction(
  matchId: string,
  token: string,
  innings: number,
  over: number,
  bucket: PredictionBucket
): Promise<{ prediction: PredictionRecord }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/predictions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ innings, over, bucket }),
  });
}

export function fetchMyPredictions(
  matchId: string,
  token: string
): Promise<{ predictions: PredictionRecord[] }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/predictions/me`, {
    headers: { Authorization: `Bearer ${token}` },
  });
}

export function fetchLeaderboard(
  matchId: string
): Promise<{ leaderboard: LeaderboardEntry[] }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/leaderboard`);
}

export function fetchChatMessages(
  matchId: string
): Promise<{ messages: ChatMessage[] }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/chat`);
}

export function postChatMessage(
  matchId: string,
  token: string,
  text: string
): Promise<{ message: ChatMessage }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/chat`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({ text }),
  });
}

export type ReactionKind = "heart" | "confetti" | "fire" | "clap";

export function sendReaction(
  matchId: string,
  kind: ReactionKind
): Promise<{ reaction: { id: string; kind: ReactionKind } }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/react`, {
    method: "POST",
    body: JSON.stringify({ kind }),
  });
}

export function askMatch(
  matchId: string,
  question: string
): Promise<{ answer: string }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
    method: "POST",
    body: JSON.stringify({ question }),
  });
}

export function fetchMatchHistoryDetail(
  matchId: string,
  cycle: number
): Promise<MatchHistoryDetail> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/history/${cycle}`);
}
