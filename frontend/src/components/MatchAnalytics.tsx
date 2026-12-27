"use client";

import { useMemo, useState } from "react";
import { getBallBadge } from "@/lib/ballUi";
import type {
  BallRecord,
  InningsSummaryItem,
  MatchScorecard,
  MatchSummary,
  PredictionBucket,
} from "@/lib/types";

interface MatchAnalyticsProps {
  match: MatchSummary | null;
  scorecard: MatchScorecard | null;
  balls: BallRecord[];
  inningsSummary: InningsSummaryItem | null;
  isDark: boolean;
}

type InsightMode = "runs" | "worm" | "rr" | "dist";

interface OverSummary {
  over: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  bowler: string;
  balls: BallRecord[];
  bucket: PredictionBucket;
}

interface WicketFallItem {
  wicketNum: number;
  batsman: string;
  wicketType: string;
  bowler: string;
  overLabel: string;
  scoreAtFall: string;
}

function getBucket(runs: number): PredictionBucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

function buildOverMap(innBalls: BallRecord[], totalOvers: number): OverSummary[] {
  const map = new Map<number, BallRecord[]>();
  for (const b of innBalls) {
    const list = map.get(b.over_num) ?? [];
    list.push(b);
    map.set(b.over_num, list);
  }
  const result: OverSummary[] = [];
  for (let ov = 1; ov <= totalOvers; ov += 1) {
    const ovBalls = map.get(ov) ?? [];
    const runs = ovBalls.reduce((sum, b) => sum + b.runs_batter + b.runs_extras, 0);
    const wickets = ovBalls.filter((b) => b.is_wicket).length;
    const legalBalls = ovBalls.filter((b) => b.is_legal).length;
    const bowler = ovBalls[ovBalls.length - 1]?.bowler ?? "";
    result.push({
      over: ov,
      runs,
      wickets,
      legalBalls,
      bowler,
      balls: ovBalls,
      bucket: getBucket(runs),
    });
  }
  return result;
}

function computeFallOfWickets(innBalls: BallRecord[]): WicketFallItem[] {
  let cumRuns = 0;
  let cumWickets = 0;
  const fow: WicketFallItem[] = [];
  for (const b of innBalls) {
    cumRuns += b.runs_batter + b.runs_extras;
    if (b.is_wicket) {
      cumWickets += 1;
      fow.push({
        wicketNum: cumWickets,
        batsman: b.batsman,
        wicketType: b.wicket_type ?? "out",
        bowler: b.bowler,
        overLabel: `${b.over_num - 1}.${b.ball_in_over}`,
        scoreAtFall: `${cumRuns}/${cumWickets}`,
      });
    }
  }
  return fow;
}

function computeWinProbability(
  match: MatchSummary | null,
  scorecard: MatchScorecard | null,
  teamA: string,
  teamB: string
): { teamAPct: number; teamBPct: number; note: string } {
  const inn1 = scorecard?.innings?.[0];
  const inn2 = scorecard?.innings?.[1];
  const current = scorecard?.current;
  const totalOvers = match?.total_overs ?? 5;
  const currentInningsNum = current?.innings ?? 1;

  if (match?.status === "completed" && inn1 && inn2) {
    if (inn2.runs > inn1.runs) {
      return { teamAPct: 0, teamBPct: 100, note: `${teamB} completed the chase` };
    }
    if (inn1.runs > inn2.runs) {
      return { teamAPct: 100, teamBPct: 0, note: `${teamA} defended ${inn1.runs}` };
    }
    return { teamAPct: 50, teamBPct: 50, note: "Scores finished level" };
  }

  if (currentInningsNum === 1) {
    if (!current || current.legalBalls === 0) {
      return { teamAPct: 50, teamBPct: 50, note: "Even before first ball" };
    }
    const crr = Number(current.runRate) || 0;
    const rawDelta = Math.max(-34, Math.min(34, (crr - 8.2) * 3.8 - current.wickets * 4.5));
    const teamAPct = Math.round(50 + rawDelta);
    return {
      teamAPct,
      teamBPct: 100 - teamAPct,
      note: `Based on CRR ${current.runRate} & ${10 - current.wickets} wkts in hand`,
    };
  }

  if (currentInningsNum === 2 && inn1 && current) {
    const target = inn1.runs + 1;
    const runsRemaining = Math.max(0, target - current.runs);
    if (runsRemaining === 0) {
      return { teamAPct: 0, teamBPct: 100, note: `${teamB} reached target` };
    }
    const ballsRemaining = Math.max(0, totalOvers * 6 - current.legalBalls);
    if (ballsRemaining === 0) {
      return { teamAPct: 100, teamBPct: 0, note: `${teamA} defended target` };
    }
    const crr = Number(current.runRate) || 0;
    const rrr = runsRemaining / (ballsRemaining / 6);
    const wktsRemaining = Math.max(0, 10 - current.wickets);
    const rawChase = 50 + (crr - rrr) * 5.2 + (wktsRemaining - 5) * 3.8;
    const teamBPct = Math.round(Math.max(8, Math.min(92, rawChase)));
    return {
      teamAPct: 100 - teamBPct,
      teamBPct,
      note: `Need ${runsRemaining} off ${ballsRemaining}b (RRR ${rrr.toFixed(2)})`,
    };
  }

  return { teamAPct: 50, teamBPct: 50, note: "Live probability estimate" };
}

export function MatchAnalytics({
  match,
  scorecard,
  balls,
  inningsSummary,
  isDark,
}: MatchAnalyticsProps) {
  const totalOvers = match?.total_overs ?? 5;
  const teamA = match?.team_a ?? "IND";
  const teamB = match?.team_b ?? "AUS";
  const currentInningsNum = scorecard?.current?.innings ?? 1;

  const [manualInnings, setManualInnings] = useState<number | null>(null);
  const [selectedOver, setSelectedOver] = useState<number | null>(null);
  const [insightMode, setInsightMode] = useState<InsightMode>("runs");

  const cardCls = isDark
    ? "rounded-lg border border-[#232b3b] bg-[#131822] text-[#f8fafc] shadow-xs"
    : "rounded-lg border border-[#e2e8f0] bg-white text-[#0f172a] shadow-xs";
  const subSurface = isDark
    ? "border-[#232b3b] bg-[#0b0e14] text-[#f1f5f9]"
    : "border-[#e5e7eb] bg-[#f8fafc] text-[#111827]";
  const mutedText = isDark ? "text-slate-400" : "text-[#64748b]";
  const secondaryText = isDark ? "text-slate-300" : "text-[#374151]";
  const borderCol = isDark ? "border-[#232b3b]" : "border-[#e2e8f0]";

  const chronoBalls = useMemo(
    () => [...balls].sort((a, b) => a.seq - b.seq),
    [balls]
  );

  const inn1Balls = useMemo(
    () => chronoBalls.filter((b) => b.innings === 1),
    [chronoBalls]
  );
  const inn2Balls = useMemo(
    () => chronoBalls.filter((b) => b.innings === 2),
    [chronoBalls]
  );

  const hasInn2 = inn2Balls.length > 0 || currentInningsNum === 2;
  const activeInnings =
    manualInnings === 2 && hasInn2
      ? 2
      : manualInnings === 1
      ? 1
      : currentInningsNum;

  const selectedBalls = activeInnings === 2 ? inn2Balls : inn1Balls;

  const inn1Overs = useMemo(
    () => buildOverMap(inn1Balls, totalOvers),
    [inn1Balls, totalOvers]
  );
  const inn2Overs = useMemo(
    () => buildOverMap(inn2Balls, totalOvers),
    [inn2Balls, totalOvers]
  );
  const activeOvers = activeInnings === 2 ? inn2Overs : inn1Overs;

  const latestBowledOver = useMemo(() => {
    for (let i = activeOvers.length - 1; i >= 0; i -= 1) {
      if (activeOvers[i]!.balls.length > 0) return activeOvers[i]!.over;
    }
    return null;
  }, [activeOvers]);

  const inspectedOverNum =
    selectedOver !== null &&
    activeOvers.some((o) => o.over === selectedOver && o.balls.length > 0)
      ? selectedOver
      : latestBowledOver;

  const inspectedOver = activeOvers.find((o) => o.over === inspectedOverNum) ?? null;

  const fallOfWickets = useMemo(
    () => computeFallOfWickets(selectedBalls),
    [selectedBalls]
  );

  const winProb = useMemo(
    () => computeWinProbability(match, scorecard, teamA, teamB),
    [match, scorecard, teamA, teamB]
  );

  const distribution = useMemo(() => {
    let dots = 0;
    let singlesDoubles = 0;
    let fours = 0;
    let sixes = 0;
    let extras = 0;
    for (const b of selectedBalls) {
      if (b.runs_extras > 0) extras += b.runs_extras;
      if (b.runs_batter === 0 && b.runs_extras === 0) dots += 1;
      else if (b.runs_batter === 4) fours += 4;
      else if (b.runs_batter === 6) sixes += 6;
      else singlesDoubles += b.runs_batter;
    }
    const totalScoredRuns = Math.max(1, singlesDoubles + fours + sixes + extras);
    return {
      dots,
      singlesDoubles,
      fours,
      sixes,
      extras,
      totalScoredRuns,
      ballsCount: selectedBalls.length,
    };
  }, [selectedBalls]);

  const scInn =
    scorecard?.innings?.find((i) => i.innings === activeInnings) ?? scorecard?.current;

  const computedHighlights = useMemo(() => {
    const topBatter = [...(scInn?.batters ?? [])].sort((a, b) => b.runs - a.runs)[0];
    const topBowler = [...(scInn?.bowlers ?? [])].sort(
      (a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded
    )[0];
    const biggestOver = [...activeOvers]
      .filter((o) => o.balls.length > 0)
      .sort((a, b) => b.runs - a.runs)[0];
    return { topBatter, topBowler, biggestOver, scInn };
  }, [scInn, activeOvers]);

  // Chart calculations (SVG 420 x 190)
  const chartGeom = useMemo(() => {
    const padL = 34;
    const padR = 14;
    const padT = 16;
    const padB = 28;
    const width = 420;
    const height = 190;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    const maxOverRuns = Math.max(
      12,
      ...inn1Overs.map((o) => o.runs),
      ...inn2Overs.map((o) => o.runs)
    );
    const maxOverCeil = Math.ceil(maxOverRuns / 4) * 4;

    const cum1: Array<{ over: number; runs: number; rr: number; wickets: number }> = [];
    const cum2: Array<{ over: number; runs: number; rr: number; wickets: number }> = [];
    let r1 = 0;
    let b1 = 0;
    for (const o of inn1Overs) {
      if (o.balls.length === 0) break;
      r1 += o.runs;
      b1 += o.legalBalls;
      cum1.push({
        over: o.over,
        runs: r1,
        rr: b1 > 0 ? r1 / (b1 / 6) : 0,
        wickets: o.wickets,
      });
    }
    let r2 = 0;
    let b2 = 0;
    for (const o of inn2Overs) {
      if (o.balls.length === 0) break;
      r2 += o.runs;
      b2 += o.legalBalls;
      cum2.push({
        over: o.over,
        runs: r2,
        rr: b2 > 0 ? r2 / (b2 / 6) : 0,
        wickets: o.wickets,
      });
    }

    const maxWorm = Math.max(
      20,
      ...cum1.map((p) => p.runs),
      ...cum2.map((p) => p.runs)
    );
    const maxWormCeil = Math.ceil(maxWorm / 10) * 10;

    const maxRR = Math.max(
      12,
      ...cum1.map((p) => p.rr),
      ...cum2.map((p) => p.rr)
    );
    const maxRRCeil = Math.ceil(maxRR / 3) * 3;

    return {
      width,
      height,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      maxOverCeil,
      cum1,
      cum2,
      maxWormCeil,
      maxRRCeil,
    };
  }, [inn1Overs, inn2Overs]);

  return (
    <div className="flex flex-col gap-3">
      {/* Win Probability Card */}
      <section className={`p-4 ${cardCls}`} aria-label="Live win probability">
        <div className="mb-2.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#10b981"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="22 7 13.5 15.5 8.5 10.5 2 17" />
              <polyline points="16 7 22 7 22 13" />
            </svg>
            <h2 className="text-sm font-bold">Win probability</h2>
          </div>
          <span className={`truncate text-[11px] ${mutedText}`}>{winProb.note}</span>
        </div>

        <div className="mb-2 flex items-baseline justify-between">
          <div className="flex items-baseline gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#2563eb]" />
            <span className="text-xs font-bold uppercase tracking-wide">{teamA}</span>
            <span className="font-mono text-lg font-extrabold tabular-nums">
              {winProb.teamAPct}%
            </span>
          </div>
          <div className="flex items-baseline gap-2">
            <span className="font-mono text-lg font-extrabold tabular-nums">
              {winProb.teamBPct}%
            </span>
            <span className="text-xs font-bold uppercase tracking-wide">{teamB}</span>
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[#f97316]" />
          </div>
        </div>

        <div
          className={`flex h-2.5 w-full overflow-hidden rounded-full ${
            isDark ? "bg-[#0b0e14]" : "bg-[#f1f5f9]"
          }`}
          role="img"
          aria-label={`${teamA} ${winProb.teamAPct}% vs ${teamB} ${winProb.teamBPct}%`}
        >
          <div
            className="h-full bg-[#2563eb] transition-all duration-500"
            style={{ width: `${winProb.teamAPct}%` }}
          />
          <div
            className="h-full bg-[#f97316] transition-all duration-500"
            style={{ width: `${winProb.teamBPct}%` }}
          />
        </div>
      </section>

      {/* Over-by-Over Bucket Grid */}
      <section className={`p-4 ${cardCls}`} aria-label="Over by over breakdown">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#10b981"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
            <h2 className="text-sm font-bold">Over by over</h2>
          </div>

          {hasInn2 && (
            <div className={`inline-flex rounded-md border p-0.5 ${borderCol}`}>
              {[
                { inn: 1, label: teamA },
                { inn: 2, label: teamB },
              ].map((t) => (
                <button
                  key={t.inn}
                  type="button"
                  onClick={() => {
                    setManualInnings(t.inn);
                    setSelectedOver(null);
                  }}
                  className={`rounded px-2.5 py-0.5 text-[11px] font-semibold transition ${
                    activeInnings === t.inn
                      ? "bg-[#2563eb] text-white"
                      : mutedText
                  }`}
                >
                  {t.label} (Inn {t.inn})
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="grid grid-cols-5 gap-2">
          {activeOvers.map((ov) => {
            const hasBowled = ov.balls.length > 0;
            const isSelected = inspectedOverNum === ov.over && hasBowled;

            let tileCls = isDark
              ? "border-[#232b3b] bg-[#0b0e14]/70 text-slate-500"
              : "border-[#e2e8f0] bg-[#f8fafc] text-slate-400";

            if (hasBowled) {
              if (ov.bucket === "11+") {
                tileCls = isDark
                  ? "border-emerald-500/40 bg-emerald-950/35 text-emerald-200 hover:border-emerald-400"
                  : "border-emerald-300 bg-emerald-50 text-emerald-900 hover:border-emerald-500";
              } else if (ov.bucket === "6-10") {
                tileCls = isDark
                  ? "border-sky-500/40 bg-sky-950/35 text-sky-200 hover:border-sky-400"
                  : "border-sky-300 bg-sky-50 text-sky-900 hover:border-sky-500";
              } else {
                tileCls = isDark
                  ? "border-slate-600/50 bg-[#172030] text-slate-200 hover:border-slate-400"
                  : "border-slate-300 bg-slate-100 text-slate-800 hover:border-slate-400";
              }
            }

            return (
              <button
                key={ov.over}
                type="button"
                disabled={!hasBowled}
                onClick={() => setSelectedOver(ov.over)}
                className={`relative flex flex-col items-center justify-center rounded-md border py-2 transition disabled:cursor-default ${tileCls} ${
                  isSelected
                    ? isDark
                      ? "ring-2 ring-[#10b981]"
                      : "ring-2 ring-[#2563eb]"
                    : ""
                }`}
              >
                <span className="font-mono text-[10px] opacity-75">
                  {String(ov.over).padStart(2, "0")}
                </span>
                <span className="font-mono text-sm font-extrabold tabular-nums">
                  {hasBowled ? ov.runs : "—"}
                </span>
                {ov.wickets > 0 && (
                  <span
                    title={`${ov.wickets} wicket(s)`}
                    className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-[#ef4444]"
                  />
                )}
              </button>
            );
          })}
        </div>

        {/* Prediction Bucket Legend */}
        <div className={`mt-2.5 flex flex-wrap items-center justify-center gap-3 text-[11px] ${mutedText}`}>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-slate-400" /> 0–5
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-[#0284c7]" /> 6–10
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-[#10b981]" /> 11+
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-[#ef4444]" /> Wicket
          </span>
        </div>

        {/* Inspected Over Ball Strip */}
        {inspectedOver && (
          <div className={`mt-3 flex flex-wrap items-center justify-between gap-2 border-t pt-3 ${borderCol}`}>
            <div className="min-w-[84px]">
              <div className="text-xs font-bold">Over {inspectedOver.over}</div>
              <div className={`truncate text-[11px] ${mutedText}`}>
                {inspectedOver.bowler || "Bowler"}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {inspectedOver.balls.map((b) => {
                const badge = getBallBadge(b, isDark);
                return (
                  <span
                    key={b.seq}
                    className={`inline-flex h-6 w-6 items-center justify-center rounded-full font-mono text-[11px] ${badge.cls}`}
                  >
                    {badge.label}
                  </span>
                );
              })}
            </div>
            <div className="font-mono text-xs font-bold tabular-nums">
              {inspectedOver.runs} {inspectedOver.runs === 1 ? "run" : "runs"}
            </div>
          </div>
        )}
      </section>

      {/* Match Insights Interactive Charts */}
      <section className={`p-4 ${cardCls}`} aria-label="Match insights charts">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="#10b981"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="20" x2="18" y2="10" />
              <line x1="12" y1="20" x2="12" y2="4" />
              <line x1="6" y1="20" x2="6" y2="14" />
            </svg>
            <h2 className="text-sm font-bold">Match insights</h2>
          </div>

          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ["runs", "Runs by over"],
                ["worm", "Worm"],
                ["rr", "Run rate"],
                ["dist", "Distribution"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setInsightMode(key)}
                className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold transition ${
                  insightMode === key
                    ? isDark
                      ? "border-[#10b981]/60 bg-[#10b981]/15 text-[#10b981]"
                      : "border-[#009270]/50 bg-[#ecfdf5] text-[#009270]"
                    : `${borderCol} ${mutedText} hover:opacity-80`
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {insightMode === "dist" ? (
          <div className="space-y-3">
            {distribution.ballsCount === 0 ? (
              <p className={`py-6 text-center text-xs ${mutedText}`}>
                Waiting for deliveries to compute run distribution...
              </p>
            ) : (
              <>
                <div className={`flex h-3 w-full overflow-hidden rounded-full ${isDark ? "bg-[#0b0e14]" : "bg-[#e2e8f0]"}`}>
                  <div
                    className="h-full bg-[#2563eb] transition-all duration-300"
                    style={{ width: `${(distribution.singlesDoubles / distribution.totalScoredRuns) * 100}%` }}
                    title={`1s/2s/3s: ${distribution.singlesDoubles} runs`}
                  />
                  <div
                    className="h-full bg-[#0284c7] transition-all duration-300"
                    style={{ width: `${(distribution.fours / distribution.totalScoredRuns) * 100}%` }}
                    title={`Fours: ${distribution.fours} runs`}
                  />
                  <div
                    className="h-full bg-[#009270] transition-all duration-300"
                    style={{ width: `${(distribution.sixes / distribution.totalScoredRuns) * 100}%` }}
                    title={`Sixes: ${distribution.sixes} runs`}
                  />
                  <div
                    className="h-full bg-[#d97706] transition-all duration-300"
                    style={{ width: `${(distribution.extras / distribution.totalScoredRuns) * 100}%` }}
                    title={`Extras: ${distribution.extras} runs`}
                  />
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {[
                    { label: "1s / 2s / 3s", value: `${distribution.singlesDoubles} r`, dot: "bg-[#2563eb]" },
                    { label: "Fours (4s)", value: `${distribution.fours} r`, dot: "bg-[#0284c7]" },
                    { label: "Sixes (6s)", value: `${distribution.sixes} r`, dot: "bg-[#009270]" },
                    { label: "Dots / Extras", value: `${distribution.dots}b / ${distribution.extras}r`, dot: "bg-[#d97706]" },
                  ].map((item) => (
                    <div key={item.label} className={`rounded-md border px-2.5 py-2 ${subSurface}`}>
                      <div className="flex items-center gap-1.5 text-[11px]">
                        <span className={`h-2 w-2 rounded-full ${item.dot}`} />
                        <span className={mutedText}>{item.label}</span>
                      </div>
                      <div className="mt-0.5 font-mono text-sm font-bold tabular-nums">
                        {item.value}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <div>
            <svg
              viewBox={`0 0 ${chartGeom.width} ${chartGeom.height}`}
              className="w-full overflow-visible"
              role="img"
              aria-label={`Match insights ${insightMode} chart`}
            >
              {/* Horizontal Grid Lines & Y-Axis Labels */}
              {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
                const y = chartGeom.padT + chartGeom.plotH * (1 - frac);
                const maxVal =
                  insightMode === "runs"
                    ? chartGeom.maxOverCeil
                    : insightMode === "worm"
                    ? chartGeom.maxWormCeil
                    : chartGeom.maxRRCeil;
                const val = Math.round(maxVal * frac);
                return (
                  <g key={frac}>
                    <line
                      x1={chartGeom.padL}
                      x2={chartGeom.width - chartGeom.padR}
                      y1={y}
                      y2={y}
                      stroke={isDark ? "#1e293b" : "#e2e8f0"}
                      strokeDasharray={frac === 0 ? undefined : "3 3"}
                    />
                    <text
                      x={chartGeom.padL - 6}
                      y={y + 3}
                      textAnchor="end"
                      fontSize="10"
                      fill={isDark ? "#94a3b8" : "#64748b"}
                    >
                      {val}
                    </text>
                  </g>
                );
              })}

              {/* X-Axis Over Labels */}
              {Array.from({ length: totalOvers }, (_, i) => i + 1).map((ov) => {
                const x =
                  insightMode === "runs"
                    ? chartGeom.padL + ((ov - 0.5) / totalOvers) * chartGeom.plotW
                    : chartGeom.padL + (ov / totalOvers) * chartGeom.plotW;
                return (
                  <text
                    key={ov}
                    x={x}
                    y={chartGeom.height - 8}
                    textAnchor="middle"
                    fontSize="10"
                    fill={isDark ? "#94a3b8" : "#64748b"}
                  >
                    Ov {ov}
                  </text>
                );
              })}

              {/* Mode: Runs by Over */}
              {insightMode === "runs" &&
                Array.from({ length: totalOvers }, (_, i) => i + 1).map((ov) => {
                  const slotW = chartGeom.plotW / totalOvers;
                  const barW = Math.min(18, slotW * 0.28);
                  const centerX = chartGeom.padL + (ov - 0.5) * slotW;
                  const o1 = inn1Overs[ov - 1];
                  const o2 = inn2Overs[ov - 1];
                  const h1 = o1 && o1.balls.length > 0 ? (o1.runs / chartGeom.maxOverCeil) * chartGeom.plotH : 0;
                  const h2 = o2 && o2.balls.length > 0 ? (o2.runs / chartGeom.maxOverCeil) * chartGeom.plotH : 0;
                  return (
                    <g key={ov}>
                      {o1 && o1.balls.length > 0 && (
                        <>
                          <rect
                            x={centerX - barW - 2}
                            y={chartGeom.padT + chartGeom.plotH - h1}
                            width={barW}
                            height={Math.max(2, h1)}
                            rx="3"
                            fill="#2563eb"
                          />
                          <text
                            x={centerX - barW / 2 - 2}
                            y={chartGeom.padT + chartGeom.plotH - h1 - 4}
                            textAnchor="middle"
                            fontSize="9"
                            fontWeight="700"
                            fill={isDark ? "#93c5fd" : "#1d4ed8"}
                          >
                            {o1.runs}
                          </text>
                        </>
                      )}
                      {o2 && o2.balls.length > 0 && (
                        <>
                          <rect
                            x={centerX + 2}
                            y={chartGeom.padT + chartGeom.plotH - h2}
                            width={barW}
                            height={Math.max(2, h2)}
                            rx="3"
                            fill="#f97316"
                          />
                          <text
                            x={centerX + barW / 2 + 2}
                            y={chartGeom.padT + chartGeom.plotH - h2 - 4}
                            textAnchor="middle"
                            fontSize="9"
                            fontWeight="700"
                            fill={isDark ? "#fdba74" : "#c2410c"}
                          >
                            {o2.runs}
                          </text>
                        </>
                      )}
                    </g>
                  );
                })}

              {/* Mode: Worm or Run Rate */}
              {(insightMode === "worm" || insightMode === "rr") &&
                (
                  [
                    { pts: chartGeom.cum1, color: "#2563eb" },
                    { pts: chartGeom.cum2, color: "#f97316" },
                  ] as const
                ).map((series, sIdx) => {
                  if (series.pts.length === 0) return null;
                  const maxVal =
                    insightMode === "worm" ? chartGeom.maxWormCeil : chartGeom.maxRRCeil;
                  const coords = [
                    ...(insightMode === "worm"
                      ? [`${chartGeom.padL},${chartGeom.padT + chartGeom.plotH}`]
                      : []),
                    ...series.pts.map((p) => {
                      const x = chartGeom.padL + (p.over / totalOvers) * chartGeom.plotW;
                      const v = insightMode === "worm" ? p.runs : p.rr;
                      const y = chartGeom.padT + chartGeom.plotH * (1 - v / maxVal);
                      return `${x.toFixed(1)},${y.toFixed(1)}`;
                    }),
                  ].join(" ");

                  return (
                    <g key={sIdx}>
                      <polyline
                        fill="none"
                        stroke={series.color}
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        points={coords}
                      />
                      {series.pts.map((p) => {
                        const x = chartGeom.padL + (p.over / totalOvers) * chartGeom.plotW;
                        const v = insightMode === "worm" ? p.runs : p.rr;
                        const y = chartGeom.padT + chartGeom.plotH * (1 - v / maxVal);
                        return (
                          <g key={p.over}>
                            <circle cx={x} cy={y} r="3.5" fill={series.color} />
                            {p.wickets > 0 && (
                              <circle
                                cx={x}
                                cy={y - 7}
                                r="3"
                                fill="#ef4444"
                                stroke={isDark ? "#131822" : "#ffffff"}
                                strokeWidth="1"
                              />
                            )}
                          </g>
                        );
                      })}
                    </g>
                  );
                })}
            </svg>

            <div className={`mt-1 flex items-center justify-center gap-4 text-[11px] ${mutedText}`}>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#2563eb]" /> {teamA}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-[#f97316]" /> {teamB}
              </span>
              {(insightMode === "worm" || insightMode === "rr") && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2 w-2 rounded-full bg-[#ef4444]" /> Wicket over
                </span>
              )}
            </div>
          </div>
        )}
      </section>

      {/* Fall of Wickets + Key Highlights */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <section className={`p-4 ${cardCls}`} aria-label="Fall of wickets">
          <div className="mb-2.5 flex items-center justify-between">
            <h2 className="text-sm font-bold">Fall of wickets</h2>
            <span className={`text-[11px] font-medium ${mutedText}`}>
              {activeInnings === 2 ? teamB : teamA}
            </span>
          </div>
          {fallOfWickets.length === 0 ? (
            <p className={`py-3 text-xs ${mutedText}`}>No wickets lost in this innings yet.</p>
          ) : (
            <ul className={`divide-y text-xs ${isDark ? "divide-[#1e293b]" : "divide-[#f1f5f9]"}`}>
              {fallOfWickets.map((w) => (
                <li key={w.wicketNum} className="flex items-center justify-between gap-2 py-2">
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{w.batsman}</div>
                    <div className={`truncate text-[11px] ${mutedText}`}>
                      {w.wicketType} b {w.bowler}
                    </div>
                  </div>
                  <div className="shrink-0 text-right font-mono">
                    <div className="font-bold">{w.scoreAtFall}</div>
                    <div className={`text-[11px] ${mutedText}`}>{w.overLabel} ov</div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className={`p-4 ${cardCls}`} aria-label="Innings highlights">
          <div className="mb-2.5 flex items-center justify-between">
            <h2 className="text-sm font-bold">
              Innings {activeInnings} highlights
            </h2>
            <span className={`text-[11px] font-medium ${mutedText}`}>Live stats</span>
          </div>
          {inningsSummary && inningsSummary.innings === activeInnings ? (
            <ul className={`list-disc space-y-1.5 pl-4 text-xs ${secondaryText}`}>
              {inningsSummary.highlights.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          ) : computedHighlights.scInn && computedHighlights.scInn.legalBalls > 0 ? (
            <ul className={`list-disc space-y-1.5 pl-4 text-xs ${secondaryText}`}>
              <li>
                {activeInnings === 2 ? teamB : teamA} at{" "}
                <strong>
                  {computedHighlights.scInn.runs}/{computedHighlights.scInn.wickets}
                </strong>{" "}
                in {computedHighlights.scInn.overs} overs (CRR {computedHighlights.scInn.runRate}).
              </li>
              {computedHighlights.topBatter && (
                <li>
                  Top scorer: <strong>{computedHighlights.topBatter.name}</strong> with{" "}
                  {computedHighlights.topBatter.runs} off {computedHighlights.topBatter.balls}b (
                  {computedHighlights.topBatter.fours}×4, {computedHighlights.topBatter.sixes}×6).
                </li>
              )}
              {computedHighlights.topBowler && (
                <li>
                  Leading bowler: <strong>{computedHighlights.topBowler.name}</strong> (
                  {computedHighlights.topBowler.wickets}/{computedHighlights.topBowler.runsConceded} in{" "}
                  {computedHighlights.topBowler.overs} ov).
                </li>
              )}
              {computedHighlights.biggestOver && (
                <li>
                  Biggest over: Over {computedHighlights.biggestOver.over} went for{" "}
                  <strong>{computedHighlights.biggestOver.runs} runs</strong> off{" "}
                  {computedHighlights.biggestOver.bowler || "bowler"}.
                </li>
              )}
            </ul>
          ) : (
            <p className={`py-3 text-xs ${mutedText}`}>
              Highlights will appear as overs progress.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
