"use client";

import { useEffect, useState } from "react";
import { ChevronRight, X } from "lucide-react";
import { fetchMatchHistoryDetail } from "@/lib/api";
import { getBallBadge } from "@/lib/ballUi";
import type { MatchHistoryDetail, MatchHistoryItem } from "@/lib/types";

interface RecentMatchesCardProps {
  recentMatches: MatchHistoryItem[];
  isDark: boolean;
}

export function RecentMatchesCard({ recentMatches, isDark }: RecentMatchesCardProps) {
  const [selected, setSelected] = useState<MatchHistoryDetail | null>(null);
  const [loadingCycle, setLoadingCycle] = useState<number | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [inningsIdx, setInningsIdx] = useState(0);
  const [viewMode, setViewMode] = useState<"scorecard" | "balls">("scorecard");

  useEffect(() => {
    if (!selected) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selected]);

  async function handleOpenMatch(item: MatchHistoryItem) {
    setLoadingCycle(item.cycle);
    setDetailError(null);
    try {
      const detail = await fetchMatchHistoryDetail(item.match_id, item.cycle);
      setSelected(detail);
      setInningsIdx(0);
      setViewMode("scorecard");
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Could not load match scorecard");
    } finally {
      setLoadingCycle(null);
    }
  }

  const cardCls = isDark
    ? "rounded-lg border border-[#232b3b] bg-[#131822] text-[#f8fafc] shadow-xs"
    : "rounded-lg border border-[#e2e8f0] bg-white text-[#0f172a] shadow-xs";
  const subSurface = isDark
    ? "border-[#232b3b] bg-[#0b0e14] text-[#f1f5f9]"
    : "border-[#e5e7eb] bg-[#f8fafc] text-[#111827]";
  const mutedText = isDark ? "text-slate-400" : "text-[#64748b]";
  const secondaryText = isDark ? "text-slate-300" : "text-[#374151]";
  const borderCol = isDark ? "border-[#232b3b]" : "border-[#e2e8f0]";
  const divideCol = isDark ? "divide-[#1e293b]" : "divide-[#f1f5f9]";

  const activeInnings =
    selected?.scorecard?.innings?.[inningsIdx] ?? selected?.scorecard?.innings?.[0] ?? null;
  const activeSummary = selected?.summaries?.find(
    (s) => s.innings === (activeInnings?.innings ?? inningsIdx + 1)
  );
  const activeBalls = (selected?.balls ?? [])
    .filter((b) => b.innings === (activeInnings?.innings ?? inningsIdx + 1))
    .slice()
    .reverse();

  return (
    <>
      <section className={`p-4 ${cardCls}`} aria-label="Recent finished matches">
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2 w-2 rounded-full bg-[#10b981]" />
            <h2 className="text-sm font-bold">Recent Matches</h2>
          </div>
          <span className={`text-[11px] font-medium ${mutedText}`}>
            {recentMatches.length} completed
          </span>
        </div>

        {detailError && (
          <p role="alert" className="mb-2 text-xs font-medium text-[#ef4444]">
            {detailError}
          </p>
        )}

        {recentMatches.length === 0 ? (
          <p className={`py-4 text-center text-xs ${mutedText}`}>
            Finished matches will appear here automatically once Innings 2 completes.
          </p>
        ) : (
          <div className="space-y-2.5">
            {recentMatches.map((m) => {
              const timeStr = m.completed_at
                ? new Date(m.completed_at).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : "";
              const isLoading = loadingCycle === m.cycle;
              return (
                <button
                  key={m.id}
                  type="button"
                  disabled={loadingCycle !== null}
                  onClick={() => void handleOpenMatch(m)}
                  className={`w-full cursor-pointer rounded-lg border p-3 text-left text-xs transition active:scale-[0.99] ${subSurface} ${
                    isDark
                      ? "hover:border-[#3b82f6]/60"
                      : "hover:border-[#2563eb]/50 hover:bg-white"
                  }`}
                >
                  <div
                    className={`mb-1.5 flex items-center justify-between gap-2 text-[11px] ${mutedText}`}
                  >
                    <span className="font-semibold">Match #{m.cycle} • T20</span>
                    <span className="inline-flex items-center gap-1 tabular-nums">
                      {isLoading ? "Loading..." : timeStr}
                      <ChevronRight className="h-3.5 w-3.5 opacity-70" />
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-bold">{m.team_a}</span>
                      <span className="font-mono font-bold tabular-nums">
                        {m.inn1_runs}/{m.inn1_wickets}{" "}
                        <span className={`font-normal ${mutedText}`}>({m.inn1_overs})</span>
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="font-bold">{m.team_b}</span>
                      <span className="font-mono font-bold tabular-nums">
                        {m.inn2_runs}/{m.inn2_wickets}{" "}
                        <span className={`font-normal ${mutedText}`}>({m.inn2_overs})</span>
                      </span>
                    </div>
                  </div>

                  <div
                    className={`mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t pt-2 ${borderCol}`}
                  >
                    <span className="font-semibold text-[#10b981]">{m.result_text}</span>
                    {(m.top_batter || m.top_bowler) && (
                      <span className={`truncate text-[11px] ${mutedText}`}>
                        {m.top_batter ? `Bat: ${m.top_batter}` : ""}
                        {m.top_batter && m.top_bowler ? " • " : ""}
                        {m.top_bowler ? `Bowl: ${m.top_bowler}` : ""}
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </section>

      {/* Archived Match Scorecard Modal */}
      {selected && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Match #${selected.match.cycle} full scorecard`}
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
          onClick={() => setSelected(null)}
        >
          <div
            className={`flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border shadow-2xl sm:rounded-xl ${
              isDark
                ? "border-[#232b3b] bg-[#131822] text-[#f8fafc]"
                : "border-[#e2e8f0] bg-white text-[#0f172a]"
            }`}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className={`flex items-start justify-between gap-2 border-b px-4 py-3 ${borderCol}`}>
              <div className="min-w-0">
                <div className={`text-[11px] font-semibold uppercase tracking-wider ${mutedText}`}>
                  Match #{selected.match.cycle} Archive
                </div>
                <h3 className="truncate text-sm font-bold">{selected.match.title}</h3>
                <p className="mt-0.5 text-xs font-semibold text-[#10b981]">
                  {selected.match.result_text}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelected(null)}
                aria-label="Close match scorecard"
                className={`inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border ${borderCol} ${mutedText} hover:opacity-80`}
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Innings Switcher + View Switcher */}
            <div className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5 ${borderCol}`}>
              <div className="flex items-center gap-1.5">
                {(selected.scorecard?.innings ?? []).map((inn, idx) => (
                  <button
                    key={inn.innings}
                    type="button"
                    onClick={() => setInningsIdx(idx)}
                    className={`rounded-md px-2.5 py-1 text-xs font-bold transition ${
                      inningsIdx === idx
                        ? "bg-[#2563eb] text-white"
                        : isDark
                        ? "bg-white/10 text-slate-300"
                        : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {inn.innings === 1 ? selected.match.team_a : selected.match.team_b}{" "}
                    {inn.runs}/{inn.wickets} ({inn.overs})
                  </button>
                ))}
              </div>

              {selected.balls.length > 0 && (
                <div className={`inline-flex rounded-md border p-0.5 ${borderCol}`}>
                  {(
                    [
                      ["scorecard", "Scorecard"],
                      ["balls", `Balls (${activeBalls.length})`],
                    ] as const
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setViewMode(mode)}
                      className={`rounded px-2.5 py-0.5 text-[11px] font-semibold transition ${
                        viewMode === mode ? "bg-[#009270] text-white" : mutedText
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Modal Body */}
            <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
              {viewMode === "balls" && selected.balls.length > 0 ? (
                <ul className={`divide-y ${divideCol}`}>
                  {activeBalls.map((b) => {
                    const badge = getBallBadge(b, isDark);
                    return (
                      <li key={b.seq} className="flex items-start gap-3 py-2">
                        <div className="flex w-16 shrink-0 items-center justify-between gap-1.5 pt-0.5">
                          <span className={`font-mono text-xs font-semibold tabular-nums ${mutedText}`}>
                            {b.over_num - 1}.{b.ball_in_over}
                          </span>
                          <span
                            className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-bold">
                            {b.bowler} to {b.batsman}
                          </div>
                          {b.commentary && (
                            <p className={`mt-0.5 ${secondaryText}`}>{b.commentary}</p>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              ) : activeInnings ? (
                <>
                  {activeSummary && activeSummary.highlights.length > 0 && (
                    <div
                      className={`rounded-lg border p-3 ${
                        isDark
                          ? "border-emerald-500/30 bg-emerald-950/30 text-emerald-200"
                          : "border-[#a7f3d0] bg-[#ecfdf5] text-[#064e3b]"
                      }`}
                    >
                      <div className="mb-1 font-bold">Innings {activeSummary.innings} Highlights</div>
                      <ul className="list-disc space-y-1 pl-4">
                        {activeSummary.highlights.map((h, i) => (
                          <li key={i}>{h}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div>
                    <div className={`mb-1.5 grid grid-cols-12 border-b pb-1 text-[11px] font-semibold ${borderCol} ${mutedText}`}>
                      <span className="col-span-6">Batter</span>
                      <span className="col-span-1 text-right">R</span>
                      <span className="col-span-1 text-right">B</span>
                      <span className="col-span-1 text-right">4s</span>
                      <span className="col-span-1 text-right">6s</span>
                      <span className="col-span-2 text-right">SR</span>
                    </div>
                    <div className={`divide-y ${divideCol}`}>
                      {(activeInnings.batters ?? []).map((bat) => (
                        <div key={bat.name} className="grid grid-cols-12 items-center py-1.5">
                          <div className="col-span-6 pr-2">
                            <div className="truncate font-semibold">
                              {bat.name} {!bat.out ? "*" : ""}
                            </div>
                            <div className={`truncate text-[10px] ${mutedText}`}>
                              {bat.out ? bat.wicketType ?? "out" : "not out"}
                            </div>
                          </div>
                          <span className="col-span-1 text-right font-mono font-bold tabular-nums">
                            {bat.runs}
                          </span>
                          <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                            {bat.balls}
                          </span>
                          <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                            {bat.fours}
                          </span>
                          <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                            {bat.sixes}
                          </span>
                          <span className={`col-span-2 text-right font-mono tabular-nums ${secondaryText}`}>
                            {bat.strikeRate}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className={`mb-1.5 grid grid-cols-12 border-b pb-1 text-[11px] font-semibold ${borderCol} ${mutedText}`}>
                      <span className="col-span-6">Bowler</span>
                      <span className="col-span-1 text-right">O</span>
                      <span className="col-span-1 text-right">R</span>
                      <span className="col-span-2 text-right">W</span>
                      <span className="col-span-2 text-right">ECO</span>
                    </div>
                    <div className={`divide-y ${divideCol}`}>
                      {(activeInnings.bowlers ?? []).map((bowl) => (
                        <div key={bowl.name} className="grid grid-cols-12 items-center py-1.5">
                          <span className="col-span-6 truncate font-semibold">{bowl.name}</span>
                          <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                            {bowl.overs}
                          </span>
                          <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                            {bowl.runsConceded}
                          </span>
                          <span className="col-span-2 text-right font-mono font-bold tabular-nums">
                            {bowl.wickets}
                          </span>
                          <span className={`col-span-2 text-right font-mono tabular-nums ${secondaryText}`}>
                            {bowl.economy}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : (
                <p className={`py-6 text-center ${mutedText}`}>Scorecard details unavailable.</p>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
