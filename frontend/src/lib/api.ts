import type {
  BallRecord,
  ChatMessage,
  LeaderboardEntry,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  User,
} from "./types";

export const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
export const WS_URL = process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:4000";

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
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

export function simulateBall(matchId: string, token: string): Promise<unknown> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/simulate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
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

export function askMatch(
  matchId: string,
  question: string
): Promise<{ answer: string }> {
  return request(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
    method: "POST",
    body: JSON.stringify({ question }),
  });
}
