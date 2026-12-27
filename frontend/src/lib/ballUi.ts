import type { BallRecord } from "./types";

export function getBallBadge(b: BallRecord, isDark: boolean): { label: string; cls: string } {
  if (b.is_wicket) return { label: "W", cls: "bg-[#dc2626] text-white font-bold" };
  if (b.extra_type === "wide") return { label: "Wd", cls: "bg-[#d97706] text-white font-semibold" };
  if (b.extra_type === "no_ball") return { label: "Nb", cls: "bg-[#d97706] text-white font-semibold" };
  if (b.runs_batter === 6) return { label: "6", cls: "bg-[#009270] text-white font-bold" };
  if (b.runs_batter === 4) return { label: "4", cls: "bg-[#0284c7] text-white font-bold" };
  const total = b.runs_batter + b.runs_extras;
  if (total === 0) {
    return {
      label: "0",
      cls: isDark ? "bg-[#1e293b] text-slate-300" : "bg-[#e5e7eb] text-[#4b5563]",
    };
  }
  return {
    label: String(total),
    cls: isDark
      ? "bg-[#334155] text-white font-semibold"
      : "bg-[#d1d5db] text-[#111827] font-semibold",
  };
}
