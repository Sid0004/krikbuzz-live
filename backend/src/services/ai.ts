import { GoogleGenAI } from "@google/genai";
import { env } from "../config/env.js";
import { pool } from "../db/pool.js";
import { publishMatchEvent } from "./ballEngine.js";
import { computeMatchScorecard, type BallRecord, type MatchScorecard } from "./scorecard.js";

const aiClient = env.geminiApiKey ? new GoogleGenAI({ apiKey: env.geminiApiKey }) : null;

const BLOCKED_TERMS = [
  "fuck",
  "shit",
  "bitch",
  "asshole",
  "bastard",
  "dick",
  "cunt",
  "slut",
  "whore",
  "kill yourself",
  "kys",
  "nigger",
  "faggot",
  "retard",
];

function hasProfanity(text: string): boolean {
  const normalized = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  return BLOCKED_TERMS.some((term) => {
    const regex = new RegExp(`\\b${term.replace(/\s+/g, "\\s+")}\\b`, "i");
    return regex.test(normalized);
  });
}

async function generateTextWithTimeout(prompt: string, systemInstruction: string, timeoutMs = 4500): Promise<string | null> {
  if (!aiClient) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await aiClient.models.generateContent({
      model: env.geminiModel,
      contents: prompt,
      config: {
        systemInstruction,
        temperature: 0.2,
      },
    });
    const text = response.text?.trim();
    return text || null;
  } catch (err) {
    console.warn("[ai] Gemini call skipped/failed:", err instanceof Error ? err.message : err);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function moderateChatMessage(text: string): Promise<{ allowed: boolean; reason?: string }> {
  if (hasProfanity(text)) {
    return { allowed: false, reason: "Abusive or profane language is not allowed" };
  }

  if (aiClient) {
    const verdict = await generateTextWithTimeout(
      `Classify this cricket fan chat message as SAFE or UNSAFE (hate speech, harassment, slurs, threats, severe abuse). Reply with only one word: SAFE or UNSAFE.\nMessage: "${text}"`,
      "You are a strict content moderator. Output only SAFE or UNSAFE.",
      2500
    );
    if (verdict && verdict.toUpperCase().includes("UNSAFE")) {
      return { allowed: false, reason: "Message flagged by AI moderation" };
    }
  }

  return { allowed: true };
}

function fallbackCommentary(b: BallRecord): string {
  if (b.is_wicket) {
    return `OUT! ${b.bowler} strikes — ${b.batsman} is ${b.wicket_type ?? "dismissed"}!`;
  }
  if (b.extra_type === "wide") {
    return `Wide called down the leg side from ${b.bowler}, +${b.runs_extras} extra.`;
  }
  if (b.extra_type === "no_ball") {
    return `No ball from ${b.bowler}! ${b.batsman} takes ${b.runs_batter} off it.`;
  }
  if (b.runs_batter === 6) {
    return `SIX! ${b.batsman} launches ${b.bowler} high over the boundary!`;
  }
  if (b.runs_batter === 4) {
    return `FOUR! ${b.batsman} threads the gap off ${b.bowler}.`;
  }
  if (b.runs_batter === 0) {
    return `Dot ball — ${b.bowler} keeps ${b.batsman} quiet.`;
  }
  return `${b.batsman} works ${b.bowler} for ${b.runs_batter} run${b.runs_batter > 1 ? "s" : ""}.`;
}

export async function generateBallCommentary(ball: BallRecord, scorecard: MatchScorecard): Promise<void> {
  let commentary: string | null = null;

  if (aiClient) {
    const payload = {
      over: `${ball.over_num - 1}.${ball.ball_in_over}`,
      bowler: ball.bowler,
      batsman: ball.batsman,
      runs_batter: ball.runs_batter,
      runs_extras: ball.runs_extras,
      extra_type: ball.extra_type,
      is_wicket: ball.is_wicket,
      wicket_type: ball.wicket_type,
      team_score: `${scorecard.current.runs}/${scorecard.current.wickets} (${scorecard.current.overs} ov)`,
    };
    commentary = await generateTextWithTimeout(
      `Write exactly ONE punchy cricket commentary sentence (max 22 words) using ONLY these facts. Do not invent any player, shot, or number not in the JSON:\n${JSON.stringify(payload)}`,
      "You are a live cricket commentator. Never invent stats or facts outside the provided JSON.",
      3500
    );
  }

  const finalLine = commentary ?? fallbackCommentary(ball);

  await pool.query(`UPDATE balls SET commentary = $1 WHERE match_id = $2 AND seq = $3`, [
    finalLine,
    ball.match_id,
    ball.seq,
  ]);

  await publishMatchEvent(ball.match_id, {
    type: "commentary",
    seq: ball.seq,
    matchId: ball.match_id,
    commentary: finalLine,
  });
}

export async function generateInningsSummary(matchId: string, cycle: number, innings: number): Promise<void> {
  const ballsRes = await pool.query<BallRecord>(
    `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 AND innings = $3 ORDER BY seq ASC`,
    [matchId, cycle, innings]
  );
  const balls = ballsRes.rows;
  if (balls.length === 0) return;

  const scorecard = computeMatchScorecard(balls, innings);
  const inn = scorecard.current;
  const topBatter = [...inn.batters].sort((a, b) => b.runs - a.runs)[0];
  const topBowler = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];

  let highlights: string[] = [
    `Innings ${innings} closed at ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate}).`,
    topBatter
      ? `Top batter: ${topBatter.name} scored ${topBatter.runs} off ${topBatter.balls} balls.`
      : `Solid batting effort across the innings.`,
    topBowler
      ? `Top bowler: ${topBowler.name} finished with ${topBowler.wickets}/${topBowler.runsConceded} (${topBowler.overs} ov).`
      : `Disciplined bowling display.`,
  ];

  if (aiClient) {
    const raw = await generateTextWithTimeout(
      `Return a JSON array of exactly 3 short highlight strings summarizing this innings using ONLY these facts:\n${JSON.stringify(inn)}`,
      "Output valid JSON array of 3 strings only. Never invent numbers.",
      4500
    );
    if (raw) {
      try {
        const cleaned = raw.replace(/^```json\s*/i, "").replace(/```$/i, "").trim();
        const parsed = JSON.parse(cleaned) as unknown;
        if (Array.isArray(parsed) && parsed.length === 3 && parsed.every((x) => typeof x === "string")) {
          highlights = parsed;
        }
      } catch {
        // keep deterministic highlights
      }
    }
  }

  await pool.query(
    `INSERT INTO innings_summaries (match_id, cycle, innings, highlights)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (match_id, cycle, innings) DO UPDATE SET highlights = EXCLUDED.highlights`,
    [matchId, cycle, innings, JSON.stringify(highlights)]
  );

  await publishMatchEvent(matchId, {
    type: "innings_summary",
    matchId,
    innings,
    highlights,
  });
}

function deterministicAskFallback(question: string, snapshot: ReturnType<typeof buildSnapshot>): string {
  const q = question.toLowerCase();
  const current = snapshot.currentInnings;
  const allBatters = snapshot.innings.flatMap((i) => i.batters);
  const allBowlers = snapshot.innings.flatMap((i) => i.bowlers);

  if (q.includes("top scorer") || q.includes("most runs") || q.includes("highest scorer")) {
    const top = [...allBatters].sort((a, b) => b.runs - a.runs)[0];
    if (!top) return "No batting stats are recorded yet in this match.";
    return `${top.name} is the top scorer with ${top.runs} runs off ${top.balls} balls (SR ${top.strikeRate}).`;
  }
  if (q.includes("wicket") && (q.includes("most") || q.includes("top") || q.includes("best"))) {
    const topB = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];
    if (!topB) return "No bowling stats are recorded yet in this match.";
    return `${topB.name} leads the bowling with ${topB.wickets} wicket(s) for ${topB.runsConceded} runs in ${topB.overs} overs.`;
  }
  if (q.includes("run rate") || q.includes("crr")) {
    return `The current run rate in Innings ${current.innings} is ${current.runRate} (${current.runs}/${current.wickets} in ${current.overs} overs).`;
  }
  if (q.includes("score") || q.includes("total") || q.includes("overs")) {
    return `${snapshot.match.title} — Innings ${current.innings}: ${current.runs}/${current.wickets} in ${current.overs} overs.`;
  }
  return "I can only answer questions about recorded match stats (score, overs, run rate, batters, and bowlers) from the stored ball-by-ball data.";
}

function buildSnapshot(
  match: { id: string; title: string; team_a: string; team_b: string; status: string; current_innings: number },
  balls: BallRecord[]
) {
  const scorecard = computeMatchScorecard(balls, match.current_innings);
  return {
    match: {
      id: match.id,
      title: match.title,
      team_a: match.team_a,
      team_b: match.team_b,
      status: match.status,
      current_innings: match.current_innings,
      total_balls_recorded: balls.length,
    },
    currentInnings: scorecard.current,
    innings: scorecard.innings,
    striker: scorecard.striker,
    nonStriker: scorecard.nonStriker,
    currentBowler: scorecard.currentBowler,
  };
}

export async function askMatchQuestion(matchId: string, question: string): Promise<string> {
  const matchRes = await pool.query<{
    id: string;
    title: string;
    team_a: string;
    team_b: string;
    status: string;
    current_innings: number;
    cycle: number;
  }>(
    `SELECT id, title, team_a, team_b, status, current_innings, cycle FROM matches WHERE id = $1`,
    [matchId]
  );

  const match = matchRes.rows[0];
  if (!match) {
    throw new Error("Match not found");
  }

  const ballsRes = await pool.query<BallRecord>(
    `SELECT * FROM balls WHERE match_id = $1 AND cycle = $2 ORDER BY seq ASC`,
    [matchId, match.cycle]
  );

  const snapshot = buildSnapshot(match, ballsRes.rows);

  if (ballsRes.rows.length === 0) {
    return "No deliveries have been bowled yet in the current innings, so there are no stats to answer from.";
  }

  if (aiClient) {
    const answer = await generateTextWithTimeout(
      `Match Data JSON:\n${JSON.stringify(snapshot)}\n\nFan Question: ${question}`,
      "You are Krikbuzz Match Q&A. Answer ONLY using exact numbers and facts present in the Match Data JSON. NEVER invent, estimate, or extrapolate any stat. If the Match Data JSON does not contain the answer (e.g. weather, toss, future prediction, external records), reply: 'I cannot answer that from the stored match data.'",
      4500
    );
    if (answer) return answer;
  }

  return deterministicAskFallback(question, snapshot);
}
