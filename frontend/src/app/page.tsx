"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  askMatch,
  fetchChatMessages,
  fetchLeaderboard,
  fetchMatches,
  fetchMe,
  fetchMyPredictions,
  login,
  postChatMessage,
  signup,
  simulateBall,
  submitPrediction,
  WS_URL,
} from "@/lib/api";
import type {
  BallRecord,
  ChatMessage,
  InningsSummaryItem,
  LeaderboardEntry,
  MatchScorecard,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  User,
} from "@/lib/types";

type WsStatus = "connecting" | "live" | "reconnecting" | "offline";
type TabKey = "live" | "predict" | "chat" | "ask";

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function ballBadge(b: BallRecord): { label: string; cls: string } {
  if (b.is_wicket) return { label: "W", cls: "bg-[#dc2626] text-white font-bold" };
  if (b.extra_type === "wide") return { label: "Wd", cls: "bg-[#d97706] text-white font-semibold" };
  if (b.extra_type === "no_ball") return { label: "Nb", cls: "bg-[#d97706] text-white font-semibold" };
  if (b.runs_batter === 6) return { label: "6", cls: "bg-[#009270] text-white font-bold" };
  if (b.runs_batter === 4) return { label: "4", cls: "bg-[#0284c7] text-white font-bold" };
  const total = b.runs_batter + b.runs_extras;
  return {
    label: String(total),
    cls: total === 0 ? "bg-[#e5e7eb] text-[#4b5563]" : "bg-[#d1d5db] text-[#111827] font-semibold",
  };
}

export default function Home() {
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [scorecard, setScorecard] = useState<MatchScorecard | null>(null);
  const [balls, setBalls] = useState<BallRecord[]>([]);
  const [wsStatus, setWsStatus] = useState<WsStatus>("connecting");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>("live");
  const [showScoreTable, setShowScoreTable] = useState(false);

  // Auth state
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [authMode, setAuthMode] = useState<"login" | "signup" | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [simulating, setSimulating] = useState(false);

  // Predictions & Leaderboard state
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predFeedback, setPredFeedback] = useState<string | null>(null);
  const [predLoading, setPredLoading] = useState(false);

  // Chat state
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatSending, setChatSending] = useState(false);

  // Ask AI state
  const [askInput, setAskInput] = useState("");
  const [askHistory, setAskHistory] = useState<Array<{ q: string; a: string }>>([]);
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);

  // Bonus: Wicket Alerts & Offline PWA + Theme
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const alertsEnabledRef = useRef(false);
  alertsEnabledRef.current = alertsEnabled;
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Innings Summary (G2) & Broadcast Event Flash
  const [inningsSummary, setInningsSummary] = useState<InningsSummaryItem | null>(null);
  const [eventFlash, setEventFlash] = useState<{
    kind: "four" | "six" | "wicket";
    title: string;
    sub: string;
  } | null>(null);
  const [scorePopKey, setScorePopKey] = useState(0);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const lastSeqRef = useRef(0);
  const matchRef = useRef<MatchSummary | null>(null);
  matchRef.current = match;
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const savedTheme = localStorage.getItem("kb_theme");
    if (savedTheme === "dark" || savedTheme === "light") {
      setTheme(savedTheme);
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    if (typeof Notification !== "undefined" && Notification.permission === "granted") {
      setAlertsEnabled(localStorage.getItem("kb_wicket_alerts") === "1");
    }

    const savedToken = localStorage.getItem("kb_token");
    const savedUser = localStorage.getItem("kb_user");
    if (savedToken && savedUser) {
      try {
        setToken(savedToken);
        setUser(JSON.parse(savedUser) as User);
        void fetchMe(savedToken)
          .then(({ user: freshUser }) => {
            setUser(freshUser);
            localStorage.setItem("kb_user", JSON.stringify(freshUser));
          })
          .catch(() => {
            setToken(null);
            setUser(null);
            localStorage.removeItem("kb_token");
            localStorage.removeItem("kb_user");
          });
      } catch {
        localStorage.removeItem("kb_token");
        localStorage.removeItem("kb_user");
      }
    }
  }, []);

  const loadEngagementData = useCallback(async (authToken: string | null) => {
    try {
      const [lbRes, chatRes] = await Promise.all([
        fetchLeaderboard("demo"),
        fetchChatMessages("demo"),
      ]);
      setLeaderboard(lbRes.leaderboard);
      setChatMessages(chatRes.messages);
      if (authToken) {
        const predRes = await fetchMyPredictions("demo", authToken);
        setMyPredictions(predRes.predictions);
      }
    } catch {
      // non-fatal
    }
  }, []);

  const loadInitialMatch = useCallback(async () => {
    try {
      setError(null);
      const { matches } = await fetchMatches();
      const demo = matches.find((m) => m.id === "demo") ?? matches[0] ?? null;
      if (!demo) {
        setError("No matches found.");
        return;
      }
      setMatch(demo);
      setScorecard(demo.scorecard);
      const recent = demo.scorecard.recentBalls ?? [];
      setBalls([...recent].reverse());
      if (recent.length > 0) {
        lastSeqRef.current = recent[recent.length - 1]!.seq;
      }
      localStorage.setItem(
        "kb_offline_snapshot",
        JSON.stringify({ match: demo, scorecard: demo.scorecard, balls: [...recent].reverse() })
      );
    } catch (err) {
      const cached = localStorage.getItem("kb_offline_snapshot");
      if (cached) {
        try {
          const parsed = JSON.parse(cached) as {
            match: MatchSummary;
            scorecard: MatchScorecard;
            balls: BallRecord[];
          };
          setMatch(parsed.match);
          setScorecard(parsed.scorecard);
          setBalls(parsed.balls);
          setWsStatus("offline");
          return;
        } catch {
          // fall through
        }
      }
      setError(err instanceof Error ? err.message : "Failed to load match");
    } finally {
      setLoading(false);
    }
  }, []);

  const connectWs = useCallback(() => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;
    setWsStatus((prev) => (prev === "connecting" ? "connecting" : "reconnecting"));

    const ws = new WebSocket(`${WS_URL}/ws?matchId=demo&since=${lastSeqRef.current}`);
    wsRef.current = ws;

    ws.onopen = () => {
      setWsStatus("live");
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as {
          type: string;
          seq?: number;
          ball?: BallRecord;
          scorecard?: MatchScorecard;
          commentary?: string;
          leaderboard?: LeaderboardEntry[];
          message?: ChatMessage;
          innings?: number;
          highlights?: string[];
        };

        if (msg.type === "ball" && msg.ball) {
          const b = msg.ball;
          if (b.seq > lastSeqRef.current) lastSeqRef.current = b.seq;
          setBalls((prev) => {
            if (prev.some((x) => x.seq === b.seq)) return prev;
            const next = [b, ...prev].slice(0, 60);
            if (msg.scorecard) {
              localStorage.setItem(
                "kb_offline_snapshot",
                JSON.stringify({ match: matchRef.current, scorecard: msg.scorecard, balls: next.slice(0, 20) })
              );
            }
            return next;
          });
          if (msg.scorecard) {
            setScorecard(msg.scorecard);
            setScorePopKey((k) => k + 1);
          }
          if (b.is_wicket || b.runs_batter === 6 || b.runs_batter === 4) {
            if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
            setEventFlash(
              b.is_wicket
                ? { kind: "wicket", title: "WICKET!", sub: `${b.batsman} (${b.wicket_type ?? "out"})` }
                : b.runs_batter === 6
                ? { kind: "six", title: "SIX!", sub: `${b.batsman} clears the ropes` }
                : { kind: "four", title: "FOUR!", sub: `${b.batsman} finds the boundary` }
            );
            flashTimerRef.current = setTimeout(() => setEventFlash(null), 2200);
          }
          if (
            b.is_wicket &&
            alertsEnabledRef.current &&
            typeof Notification !== "undefined" &&
            Notification.permission === "granted"
          ) {
            new Notification(`WICKET! ${b.batsman} (${b.wicket_type ?? "out"})`, {
              body: `${b.bowler} strikes! Score: ${msg.scorecard?.current.runs ?? ""}/${msg.scorecard?.current.wickets ?? ""}`,
            });
          }
        } else if (msg.type === "commentary" && typeof msg.seq === "number" && msg.commentary) {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary! } : b))
          );
        } else if (msg.type === "leaderboard" && msg.leaderboard) {
          setLeaderboard(msg.leaderboard);
        } else if (msg.type === "chat" && msg.message) {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message!.id)) return prev;
            return [...prev, msg.message!].slice(-50);
          });
        } else if (msg.type === "innings_summary" && msg.innings && msg.highlights) {
          setInningsSummary({ innings: msg.innings, highlights: msg.highlights });
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      setWsStatus("reconnecting");
      reconnectTimerRef.current = setTimeout(() => {
        connectWs();
      }, 1500);
    };

    ws.onerror = () => {
      ws.close();
    };
  }, []);

  useEffect(() => {
    void loadInitialMatch().then(() => {
      connectWs();
    });
    return () => {
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
    };
  }, [loadInitialMatch, connectWs]);

  useEffect(() => {
    void loadEngagementData(token);
  }, [token, loadEngagementData]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res =
        authMode === "signup"
          ? await signup(email, password, name)
          : await login(email, password);
      setToken(res.token);
      setUser(res.user);
      localStorage.setItem("kb_token", res.token);
      localStorage.setItem("kb_user", JSON.stringify(res.user));
      setAuthMode(null);
      setEmail("");
      setPassword("");
      setName("");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Auth failed");
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function quickLogin(presetEmail: string, presetPassword: string) {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await login(presetEmail, presetPassword);
      setToken(res.token);
      setUser(res.user);
      localStorage.setItem("kb_token", res.token);
      localStorage.setItem("kb_user", JSON.stringify(res.user));
      setAuthMode(null);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Quick login failed");
    } finally {
      setAuthSubmitting(false);
    }
  }

  function handleLogout() {
    setToken(null);
    setUser(null);
    setMyPredictions([]);
    localStorage.removeItem("kb_token");
    localStorage.removeItem("kb_user");
  }

  async function handleSimulate() {
    if (!token) return;
    setSimulating(true);
    setError(null);
    try {
      await simulateBall("demo", token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Simulate failed");
    } finally {
      setSimulating(false);
    }
  }

  const current = scorecard?.current;
  const inn1 = scorecard?.innings?.[0];
  const currentInningsNum = current?.innings ?? 1;
  const currentOverStarted = Math.floor((current?.legalBalls ?? 0) / 6) + 1;
  const nextPredictOver = Math.min(match?.total_overs ?? 5, currentOverStarted + 1);
  const alreadyPredictedNext = myPredictions.some(
    (p) => p.innings === currentInningsNum && p.over === nextPredictOver
  );
  const currentInningsRecentBalls = (scorecard?.recentBalls ?? []).filter(
    (b) => b.innings === currentInningsNum
  );
  const strikerStats = current?.batters?.find((b) => b.name === scorecard?.striker);
  const nonStrikerStats = current?.batters?.find((b) => b.name === scorecard?.nonStriker);
  const bowlerStats = current?.bowlers?.find((b) => b.name === scorecard?.currentBowler);
  const battingTeam = currentInningsNum === 2 ? match?.team_b ?? "AUS" : match?.team_a ?? "IND";
  const targetRuns = currentInningsNum === 2 && inn1 ? inn1.runs + 1 : null;
  const ballsRemaining = Math.max(0, (match?.total_overs ?? 5) * 6 - (current?.legalBalls ?? 0));
  const runsNeeded = targetRuns !== null ? Math.max(0, targetRuns - (current?.runs ?? 0)) : null;

  async function handlePredict(bucket: PredictionBucket) {
    if (!token) {
      setAuthMode("login");
      return;
    }
    setPredLoading(true);
    setPredFeedback(null);
    try {
      const { prediction } = await submitPrediction(
        "demo",
        token,
        currentInningsNum,
        nextPredictOver,
        bucket
      );
      setMyPredictions((prev) => [prediction, ...prev]);
      setPredFeedback(`Locked in ${bucket} runs for Innings ${currentInningsNum}, Over ${nextPredictOver}!`);
    } catch (err) {
      setPredFeedback(err instanceof Error ? err.message : "Prediction failed");
    } finally {
      setPredLoading(false);
    }
  }

  async function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    if (!token) {
      setAuthMode("login");
      return;
    }
    if (!chatInput.trim()) return;
    setChatSending(true);
    setChatError(null);
    try {
      await postChatMessage("demo", token, chatInput.trim());
      setChatInput("");
    } catch (err) {
      setChatError(err instanceof Error ? err.message : "Failed to send");
    } finally {
      setChatSending(false);
    }
  }

  function toggleTheme() {
    setTheme((prev) => {
      const next = prev === "light" ? "dark" : "light";
      localStorage.setItem("kb_theme", next);
      return next;
    });
  }

  async function toggleWicketAlerts() {
    if (typeof Notification === "undefined") {
      setError("Browser notifications are not supported in this browser.");
      return;
    }
    if (alertsEnabled) {
      setAlertsEnabled(false);
      localStorage.setItem("kb_wicket_alerts", "0");
      return;
    }
    const perm =
      Notification.permission === "granted"
        ? "granted"
        : await Notification.requestPermission();
    if (perm === "granted") {
      setAlertsEnabled(true);
      localStorage.setItem("kb_wicket_alerts", "1");
    } else {
      setError("Notification permission denied.");
    }
  }

  function handleVoiceAsk() {
    const win = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Rec = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!Rec) {
      setAskHistory((prev) => [
        { q: "Voice Input", a: "Voice recognition is not supported in this browser (try Chrome/Edge)." },
        ...prev,
      ]);
      return;
    }
    const rec = new Rec();
    rec.lang = "en-IN";
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (ev) => {
      const transcript = ev.results[0]?.[0]?.transcript ?? "";
      if (transcript) {
        setAskInput(transcript);
        void handleAsk(transcript);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  async function handleAsk(questionText?: string) {
    const q = (questionText ?? askInput).trim();
    if (!q) return;
    setAskLoading(true);
    if (!questionText) setAskInput("");
    try {
      const { answer } = await askMatch("demo", q);
      setAskHistory((prev) => [{ q, a: answer }, ...prev]);
    } catch (err) {
      setAskHistory((prev) => [
        { q, a: err instanceof Error ? err.message : "Failed to ask match" },
        ...prev,
      ]);
    } finally {
      setAskLoading(false);
    }
  }

  const isDark = theme === "dark";
  const pageBg = isDark ? "bg-[#0b0e14] text-[#f8fafc]" : "bg-[#f4f6f9] text-[#0f172a]";
  const cardCls = isDark
    ? "rounded-lg border border-[#232b3b] bg-[#131822] shadow-xs"
    : "rounded-lg border border-[#e2e8f0] bg-white shadow-xs";
  const mutedText = isDark ? "text-slate-400" : "text-[#64748b]";
  const borderCol = isDark ? "border-[#232b3b]" : "border-[#e2e8f0]";
  const inputCls = isDark
    ? "rounded-md border border-[#232b3b] bg-[#0b0e14] text-[#f8fafc] outline-none focus:border-[#2563eb]"
    : "rounded-md border border-[#cbd5e1] bg-white text-[#0f172a] outline-none focus:border-[#2563eb]";

  return (
    <div className={`min-h-screen pb-16 transition-colors ${pageBg}`}>
      {/* Clean Light/Dark Header */}
      <header
        className={`sticky top-0 z-30 border-b transition-colors ${
          isDark
            ? "border-[#232b3b] bg-[#131822] text-white"
            : "border-[#e2e8f0] bg-white text-[#0f172a]"
        }`}
      >
        <div className="relative mx-auto flex h-14 w-full items-center justify-between px-3 sm:px-6 lg:px-8">
          <div className="flex items-center gap-2">
            <div className="flex h-10 w-32 items-center overflow-hidden">
              <img
                src="/logo.svg"
                alt="Krikbuzz"
                className={`-ml-4 h-10 w-auto origin-left scale-[1.85] object-contain ${
                  isDark ? "invert" : ""
                }`}
              />
            </div>
            {wsStatus !== "live" && (
              <span
                className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                  wsStatus === "offline"
                    ? isDark
                      ? "bg-white/10 text-slate-300"
                      : "bg-slate-100 text-slate-600"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                {wsStatus === "offline"
                  ? "OFFLINE"
                  : wsStatus === "connecting"
                  ? "CONNECTING"
                  : "RECONNECTING"}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <span
              title={
                wsStatus === "live"
                  ? "Live connected"
                  : wsStatus === "offline"
                  ? "Offline (cached)"
                  : "Reconnecting..."
              }
              aria-label={wsStatus}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg ${
                wsStatus === "live"
                  ? "text-[#10b981]"
                  : wsStatus === "offline"
                  ? mutedText
                  : "text-amber-500"
              }`}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M5 12.55a11 11 0 0 1 14.08 0" />
                <path d="M1.42 9a16 16 0 0 1 21.16 0" />
                <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
                <line x1="12" y1="20" x2="12.01" y2="20" />
                {wsStatus === "offline" && <line x1="2" y1="2" x2="22" y2="22" />}
              </svg>
            </span>
            <button
              type="button"
              onClick={toggleTheme}
              title="Switch light/dark theme"
              className={`hidden sm:inline-flex h-8 items-center whitespace-nowrap rounded-lg border px-3 text-xs font-medium ${
                isDark
                  ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
                  : "border-[#e2e8f0] bg-[#f8fafc] text-[#334155] hover:bg-[#f1f5f9]"
              }`}
            >
              {isDark ? "Light Mode" : "Dark Mode"}
            </button>
            <button
              type="button"
              onClick={toggleWicketAlerts}
              title="Toggle wicket push notifications"
              className={`hidden sm:inline-flex h-8 items-center whitespace-nowrap rounded-lg border px-3 text-xs font-medium transition ${
                alertsEnabled
                  ? "border-[#10b981]/50 bg-[#10b981]/15 text-[#059669]"
                  : isDark
                  ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
                  : "border-[#e2e8f0] bg-[#f8fafc] text-[#334155] hover:bg-[#f1f5f9]"
              }`}
            >
              {alertsEnabled ? "Wicket Alerts: On" : "Wicket Alerts"}
            </button>
            {user ? (
              <>
                <span className={`hidden sm:inline text-xs font-medium ${mutedText}`}>
                  {user.name}{" "}
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] uppercase ${
                      isDark ? "bg-white/10 text-slate-200" : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {user.role}
                  </span>
                </span>
                <button
                  onClick={handleLogout}
                  className={`inline-flex h-8 items-center whitespace-nowrap rounded-lg border px-3 text-xs font-medium ${
                    isDark
                      ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
                      : "border-[#e2e8f0] bg-[#f8fafc] text-[#334155] hover:bg-[#f1f5f9]"
                  }`}
                >
                  Logout
                </button>
              </>
            ) : (
              <button
                onClick={() => setAuthMode(authMode ? null : "login")}
                className="inline-flex h-8 items-center whitespace-nowrap rounded-lg bg-[#2563eb] px-3 text-xs font-bold text-white hover:bg-[#1d4ed8]"
              >
                Sign In
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle settings menu"
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg border text-xs font-bold sm:hidden ${
                isDark
                  ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
                  : "border-[#e2e8f0] bg-[#f8fafc] text-[#334155] hover:bg-[#f1f5f9]"
              }`}
            >
              {mobileMenuOpen ? "✕" : "☰"}
            </button>
          </div>

          {/* Floating Overlay Menu (never shifts header height) */}
          {mobileMenuOpen && (
            <>
              <div
                className="fixed inset-0 z-30 sm:hidden"
                onClick={() => setMobileMenuOpen(false)}
              />
              <div
                className={`absolute right-4 top-12 z-40 w-56 rounded-xl border p-2 shadow-xl sm:hidden ${
                  isDark
                    ? "border-white/15 bg-[#131c2e] text-slate-200"
                    : "border-[#e2e8f0] bg-white text-[#0f172a]"
                }`}
              >
                {user && (
                  <div className={`mb-1.5 border-b px-2.5 py-1.5 text-xs ${borderCol} ${mutedText}`}>
                    Signed in as <strong>{user.name}</strong> ({user.role})
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    toggleTheme();
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium ${
                    isDark ? "hover:bg-white/10" : "hover:bg-slate-100"
                  }`}
                >
                  <span>Theme</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11px] ${
                      isDark ? "bg-white/10" : "bg-slate-100 text-slate-700"
                    }`}
                  >
                    {isDark ? "Dark" : "Light"}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void toggleWicketAlerts();
                    setMobileMenuOpen(false);
                  }}
                  className={`flex w-full items-center justify-between rounded-lg px-2.5 py-2 text-xs font-medium ${
                    isDark ? "hover:bg-white/10" : "hover:bg-slate-100"
                  }`}
                >
                  <span>Wicket Alerts</span>
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                      alertsEnabled
                        ? "bg-[#10b981]/20 text-[#059669]"
                        : isDark
                        ? "bg-white/10 text-slate-300"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {alertsEnabled ? "On" : "Off"}
                  </span>
                </button>
              </div>
            </>
          )}
        </div>

        {/* Sub-header Match Title + Mobile Tabs */}
        <div className={`border-t px-4 pt-2 sm:px-6 lg:hidden ${borderCol}`}>
          <div className={`truncate pb-1.5 text-xs font-medium ${mutedText}`}>
            {match?.title ?? "India vs Australia — T20 Live Demo"}
          </div>
          <nav role="tablist" aria-label="Match sections" className="grid grid-cols-4">
            {(
              [
                ["live", "Live"],
                ["predict", "Predict"],
                ["chat", "Chat"],
                ["ask", "Ask AI"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                role="tab"
                aria-selected={activeTab === key}
                onClick={() => setActiveTab(key)}
                className={`border-b-3 py-2 text-xs font-bold transition ${
                  activeTab === key
                    ? "border-[#2563eb] text-[#2563eb]"
                    : `border-transparent ${mutedText}`
                }`}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>
      </header>

      <main className="mx-auto flex w-full flex-col gap-3 px-3 py-3 sm:px-6 lg:px-8">
        {/* Auth Drawer */}
        {authMode && !user && (
          <section className="rounded-lg border border-[#e5e7eb] bg-white p-4 shadow-xs">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-bold text-[#111827]">
                {authMode === "login" ? "Sign in to Krikbuzz" : "Create Fan Account"}
              </h2>
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => quickLogin("fan@krikbuzz.live", "fan123")}
                  className="rounded bg-[#f3f4f6] px-2.5 py-1 font-medium text-[#374151] hover:bg-[#e5e7eb]"
                >
                  Demo Fan
                </button>
                <button
                  type="button"
                  onClick={() => quickLogin("admin@krikbuzz.live", "admin123")}
                  className="rounded bg-[#fef3c7] px-2.5 py-1 font-medium text-[#92400e] hover:bg-[#fde68a]"
                >
                  Demo Admin
                </button>
              </div>
            </div>
            <form onSubmit={handleAuthSubmit} className="flex flex-col gap-2.5">
              {authMode === "signup" && (
                <input
                  type="text"
                  placeholder="Your name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  className="rounded-md border border-[#d1d5db] bg-white px-3 py-2 text-sm outline-none focus:border-[#009270]"
                />
              )}
              <input
                type="email"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="rounded-md border border-[#d1d5db] bg-white px-3 py-2 text-sm outline-none focus:border-[#009270]"
              />
              <input
                type="password"
                placeholder="Password (min 6 chars)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="rounded-md border border-[#d1d5db] bg-white px-3 py-2 text-sm outline-none focus:border-[#009270]"
              />
              {authError && <p className="text-xs font-medium text-[#dc2626]">{authError}</p>}
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => setAuthMode(authMode === "login" ? "signup" : "login")}
                  className="text-xs font-medium text-[#0284c7] hover:underline"
                >
                  {authMode === "login" ? "Need an account? Sign up" : "Have an account? Sign in"}
                </button>
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="rounded-md bg-[#009270] px-4 py-2 text-xs font-bold text-white hover:bg-[#007a5e] disabled:opacity-50"
                >
                  {authSubmitting ? "Please wait..." : authMode === "login" ? "Login" : "Sign Up"}
                </button>
              </div>
            </form>
          </section>
        )}

        {error && (
          <div className="rounded-lg border border-[#fecaca] bg-[#fef2f2] px-4 py-2.5 text-xs font-medium text-[#b91c1c]">
            {error}
          </div>
        )}

        {/* Scoreboard Card */}
        <section
          aria-live="polite"
          className={`transition-all duration-300 ${cardCls} ${
            eventFlash?.kind === "wicket"
              ? "ring-2 ring-[#dc2626]"
              : eventFlash?.kind === "six"
              ? "ring-2 ring-[#10b981]"
              : eventFlash?.kind === "four"
              ? "ring-2 ring-[#0284c7]"
              : ""
          }`}
        >
          <div className="p-4">
          {loading ? (
            <div className="animate-pulse space-y-3">
              <div className="h-4 w-48 rounded bg-[#e5e7eb]" />
              <div className="h-9 w-36 rounded bg-[#e5e7eb]" />
              <div className="h-4 w-64 rounded bg-[#e5e7eb]" />
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between gap-2 text-xs text-[#6b7280]">
                <span className="hidden lg:inline font-semibold text-[#374151]">
                  {match?.title ?? "India vs Australia — T20 Live Demo"}
                </span>
                <span className="font-semibold text-[#dc2626] lg:hidden">
                  {currentInningsNum === 2 && inn1
                    ? `${battingTeam} need ${runsNeeded} runs in ${ballsRemaining} balls`
                    : `Innings ${currentInningsNum} of ${match?.total_overs ?? 5} overs`}
                </span>
                <span className="shrink-0 whitespace-nowrap rounded bg-[#f3f4f6] px-2 py-0.5 text-[11px] font-semibold text-[#374151]">
                  {wsStatus === "live" && <span className="mr-1 font-bold text-[#dc2626]">LIVE •</span>}
                  Inn {currentInningsNum} • {match?.total_overs ?? 5} Ov
                </span>
              </div>

              {currentInningsNum === 2 && inn1 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-semibold text-[#4b5563]">
                    {match?.team_a ?? "IND"} {inn1.runs}/{inn1.wickets} ({inn1.overs})
                  </span>
                  <span className="hidden lg:inline font-semibold text-[#dc2626]">
                    • {battingTeam} need {runsNeeded} off {ballsRemaining} balls
                  </span>
                </div>
              )}

              <div className="mt-2 flex items-baseline justify-between">
                <div className="flex items-baseline gap-2">
                  <span className={`text-sm font-bold uppercase tracking-wide ${mutedText}`}>
                    {battingTeam}
                  </span>
                  <span
                    key={scorePopKey}
                    className="kb-score-pop inline-block font-mono text-3xl font-extrabold tracking-tight tabular-nums"
                  >
                    {current?.runs ?? 0}-{current?.wickets ?? 0}
                  </span>
                  <span className={`font-mono text-base tabular-nums ${mutedText}`}>
                    ({current?.overs ?? "0.0"})
                  </span>
                </div>
                <div className="flex items-center gap-3">
                  {eventFlash && (
                    <div className="kb-slide-in flex items-center gap-1.5">
                      {eventFlash.kind === "wicket" ? (
                        <svg width="32" height="26" viewBox="0 0 32 26" aria-hidden="true">
                          <line x1="8" y1="6" x2="8" y2="24" stroke="#dc2626" strokeWidth="2.2" strokeLinecap="round" />
                          <line x1="15" y1="6" x2="15" y2="24" stroke="#dc2626" strokeWidth="2.2" strokeLinecap="round" />
                          <line
                            x1="22"
                            y1="6"
                            x2="22"
                            y2="24"
                            stroke="#dc2626"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            className="kb-stump-hit"
                          />
                          <line x1="7" y1="5" x2="15" y2="5" stroke="#f59e0b" strokeWidth="2" strokeLinecap="round" />
                        </svg>
                      ) : (
                        <svg width="46" height="24" viewBox="0 0 46 24" aria-hidden="true">
                          <path
                            d="M 4 20 Q 22 2 40 14"
                            fill="none"
                            stroke={eventFlash.kind === "six" ? "#10b981" : "#0284c7"}
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            className="kb-arc-draw"
                          />
                          <circle
                            cx="40"
                            cy="14"
                            r="3.2"
                            fill={eventFlash.kind === "six" ? "#10b981" : "#0284c7"}
                          />
                        </svg>
                      )}
                      <span
                        className={`text-xs font-extrabold uppercase tracking-wider ${
                          eventFlash.kind === "wicket"
                            ? "text-[#dc2626]"
                            : eventFlash.kind === "six"
                            ? "text-[#10b981]"
                            : "text-[#0284c7]"
                        }`}
                      >
                        {eventFlash.kind === "wicket" ? "OUT" : eventFlash.kind === "six" ? "SIX" : "FOUR"}
                      </span>
                    </div>
                  )}
                  <div className="text-right">
                    <span className={`text-xs font-medium ${mutedText}`}>CRR </span>
                    <span className="font-mono text-sm font-bold tabular-nums">
                      {current?.runRate ?? "0.00"}
                    </span>
                  </div>
                </div>
              </div>

              {/* Cricbuzz-style Batter & Bowler Mini Table */}
              <div className="mt-3 border-t border-[#e5e7eb] pt-2.5 text-xs">
                <div className="grid grid-cols-12 text-[11px] font-semibold text-[#6b7280] pb-1">
                  <span className="col-span-6">Batter</span>
                  <span className="col-span-1 text-right">R</span>
                  <span className="col-span-1 text-right">B</span>
                  <span className="col-span-1 text-right">4s</span>
                  <span className="col-span-1 text-right">6s</span>
                  <span className="col-span-2 text-right">SR</span>
                </div>
                {scorecard?.striker ? (
                  <div className="grid grid-cols-12 items-center py-0.5">
                    <span className="col-span-6 truncate font-semibold text-[#0284c7]">
                      {scorecard.striker} *
                    </span>
                    <span className="col-span-1 text-right font-mono font-bold tabular-nums">
                      {strikerStats?.runs ?? 0}
                    </span>
                    <span className="col-span-1 text-right font-mono text-[#4b5563] tabular-nums">
                      {strikerStats?.balls ?? 0}
                    </span>
                    <span className="col-span-1 text-right font-mono text-[#4b5563] tabular-nums">
                      {strikerStats?.fours ?? 0}
                    </span>
                    <span className="col-span-1 text-right font-mono text-[#4b5563] tabular-nums">
                      {strikerStats?.sixes ?? 0}
                    </span>
                    <span className="col-span-2 text-right font-mono text-[#4b5563] tabular-nums">
                      {strikerStats?.strikeRate ?? "0.0"}
                    </span>
                  </div>
                ) : (
                  <div className="py-1 text-[#6b7280]">Waiting for next delivery...</div>
                )}
                {scorecard?.nonStriker && (
                  <div className="grid grid-cols-12 items-center py-0.5">
                    <span className="col-span-6 truncate font-medium text-[#0284c7]">
                      {scorecard.nonStriker}
                    </span>
                    <span className="col-span-1 text-right font-mono font-bold tabular-nums">
                      {nonStrikerStats?.runs ?? 0}
                    </span>
                    <span className="col-span-1 text-right font-mono text-[#4b5563] tabular-nums">
                      {nonStrikerStats?.balls ?? 0}
                    </span>
                    <span className="col-span-1 text-right font-mono text-[#4b5563] tabular-nums">
                      {nonStrikerStats?.fours ?? 0}
                    </span>
                    <span className="col-span-1 text-right font-mono text-[#4b5563] tabular-nums">
                      {nonStrikerStats?.sixes ?? 0}
                    </span>
                    <span className="col-span-2 text-right font-mono text-[#4b5563] tabular-nums">
                      {nonStrikerStats?.strikeRate ?? "0.0"}
                    </span>
                  </div>
                )}

                <div className="mt-2 grid grid-cols-12 border-t border-[#f3f4f6] pt-2 text-[11px] font-semibold text-[#6b7280] pb-1">
                  <span className="col-span-6">Bowler</span>
                  <span className="col-span-2 text-right">O</span>
                  <span className="col-span-1 text-right">R</span>
                  <span className="col-span-1 text-right">W</span>
                  <span className="col-span-2 text-right">ECO</span>
                </div>
                {scorecard?.currentBowler && (
                  <div className="grid grid-cols-12 items-center py-0.5">
                    <span className="col-span-6 truncate font-semibold text-[#0284c7]">
                      {scorecard.currentBowler} *
                    </span>
                    <span className="col-span-2 text-right font-mono text-[#4b5563] tabular-nums">
                      {bowlerStats?.overs ?? "0.0"}
                    </span>
                    <span className="col-span-1 text-right font-mono text-[#4b5563] tabular-nums">
                      {bowlerStats?.runsConceded ?? 0}
                    </span>
                    <span className="col-span-1 text-right font-mono font-bold tabular-nums">
                      {bowlerStats?.wickets ?? 0}
                    </span>
                    <span className="col-span-2 text-right font-mono text-[#4b5563] tabular-nums">
                      {bowlerStats?.economy ?? "0.00"}
                    </span>
                  </div>
                )}
              </div>

              {/* Recent Balls Strip (no scrollbar) */}
              <div className="mt-3 flex items-center gap-2 border-t border-[#e5e7eb] pt-2.5">
                <span className="shrink-0 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-[#6b7280]">
                  Recent
                </span>
                <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                  {currentInningsRecentBalls.length === 0 ? (
                    <span className="text-xs text-[#9ca3af]">No balls bowled yet</span>
                  ) : (
                    currentInningsRecentBalls.map((b, idx) => {
                      const badge = ballBadge(b);
                      const isLatest = idx === currentInningsRecentBalls.length - 1;
                      return (
                        <span
                          key={b.seq}
                          className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] ${badge.cls} ${
                            isLatest ? "kb-score-pop" : ""
                          }`}
                        >
                          {badge.label}
                        </span>
                      );
                    })
                  )}
                </div>
              </div>
            </>
          )}
          </div>
        </section>

        {/* AI Innings Highlights Banner (G2) */}
        {inningsSummary && (
          <section className="rounded-lg border border-[#a7f3d0] bg-[#ecfdf5] p-3.5 text-xs">
            <div className="mb-1.5 flex items-center justify-between font-bold text-[#065f46]">
              <span>AI Innings {inningsSummary.innings} Highlights</span>
              <button
                onClick={() => setInningsSummary(null)}
                className="text-[#047857] hover:underline"
              >
                Dismiss
              </button>
            </div>
            <ul className="list-disc space-y-1 pl-4 text-[#064e3b]">
              {inningsSummary.highlights.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          </section>
        )}

        {/* Admin Simulate */}
        {user?.role === "admin" && (
          <div className="flex justify-end">
            <button
              onClick={handleSimulate}
              disabled={simulating}
              className="rounded-md bg-[#d97706] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#b45309] disabled:opacity-50"
            >
              {simulating ? "Simulating..." : "+ Simulate Next Ball (Admin)"}
            </button>
          </div>
        )}

        {/* Responsive 2-column grid on desktop (lg:), single column on mobile */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
          {/* Left Column (7/12): Live Feed */}
          <div className={`${activeTab === "live" ? "block" : "hidden"} lg:col-span-7 lg:block`}>
            <section className={`p-4 ${cardCls}`}>
              <div className={`mb-3 flex items-center justify-between gap-2 border-b pb-2 ${borderCol}`}>
                <h2 className="truncate text-sm font-bold">Commentary</h2>
                <div className="flex shrink-0 items-center gap-3 whitespace-nowrap">
                  <button
                    onClick={() => setShowScoreTable((v) => !v)}
                    className="text-xs font-semibold text-[#0284c7] hover:underline"
                  >
                    {showScoreTable ? "Hide Card" : "Full Card"}
                  </button>
                  <span className={`font-mono text-xs ${mutedText}`}>#{lastSeqRef.current}</span>
                </div>
              </div>

              {showScoreTable && current && (
                <div className="mb-4 space-y-3 rounded-md border border-[#e5e7eb] bg-[#f9fafb] p-3 text-xs">
                  <div>
                    <div className="mb-1.5 font-bold text-[#374151]">Batting</div>
                    <div className="space-y-1">
                      {(current.batters ?? []).map((bat) => (
                        <div key={bat.name} className="flex justify-between text-[#111827]">
                          <span>
                            {bat.name} {bat.out ? `(${bat.wicketType ?? "out"})` : "*"}
                          </span>
                          <span className="font-mono text-[#4b5563]">
                            {bat.runs} ({bat.balls}) • SR {bat.strikeRate}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="border-t border-[#e5e7eb] pt-2">
                    <div className="mb-1.5 font-bold text-[#374151]">Bowling</div>
                    <div className="space-y-1">
                      {(current.bowlers ?? []).map((bowl) => (
                        <div key={bowl.name} className="flex justify-between text-[#111827]">
                          <span>{bowl.name}</span>
                          <span className="font-mono text-[#4b5563]">
                            {bowl.overs} ov • {bowl.wickets}/{bowl.runsConceded} • Econ {bowl.economy}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {balls.length === 0 ? (
                <p className="py-8 text-center text-sm text-[#6b7280]">
                  Waiting for the next delivery...
                </p>
              ) : (
                <ul className="divide-y divide-[#f3f4f6]">
                  {balls.map((b, idx) => {
                    const badge = ballBadge(b);
                    return (
                      <li
                        key={b.seq}
                        className={`flex items-start gap-3 py-3 ${idx === 0 ? "kb-slide-in" : ""}`}
                      >
                        <div className="flex flex-col items-center gap-1">
                          <span className="font-mono text-xs font-semibold text-[#374151] tabular-nums">
                            {b.over_num - 1}.{b.ball_in_over}
                          </span>
                          <span
                            className={`inline-flex h-6 w-6 items-center justify-center rounded-full font-mono text-[11px] ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className={`flex items-center justify-between text-xs ${mutedText}`}>
                            <span className="font-semibold">
                              {b.bowler} to {b.batsman}
                            </span>
                            <span className="font-mono text-[11px]">#{b.seq}</span>
                          </div>
                          <p className="mt-0.5 text-sm leading-snug opacity-90">
                            {b.commentary ??
                              (b.is_wicket
                                ? `OUT! ${b.batsman} (${b.wicket_type ?? "wicket"})`
                                : b.extra_type !== "none"
                                ? `${b.extra_type.replace("_", " ")} (+${b.runs_batter + b.runs_extras})`
                                : b.runs_batter === 6
                                ? `SIX! ${b.batsman} launches it over the ropes!`
                                : b.runs_batter === 4
                                ? `FOUR! ${b.batsman} finds the boundary.`
                                : b.runs_batter === 0
                                ? `Dot ball, solid defense from ${b.batsman}.`
                                : `${b.runs_batter} run${b.runs_batter > 1 ? "s" : ""} taken.`)}
                          </p>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          </div>

          {/* Right Column (5/12): Predict / Chat / Ask AI */}
          <div
            className={`${
              activeTab === "live" ? "hidden lg:flex" : "flex"
            } flex-col gap-3 lg:col-span-5 lg:sticky lg:top-16`}
          >
            {/* Desktop Sidebar Tabs */}
            <nav
              role="tablist"
              aria-label="Engagement sections"
              className={`hidden lg:grid lg:grid-cols-3 p-1 ${cardCls}`}
            >
              {(
                [
                  ["predict", "Predict"],
                  ["chat", "Chat"],
                  ["ask", "Ask AI"],
                ] as const
              ).map(([key, label]) => {
                const selected = activeTab === key || (activeTab === "live" && key === "predict");
                return (
                  <button
                    key={key}
                    role="tab"
                    aria-selected={selected}
                    onClick={() => setActiveTab(key)}
                    className={`rounded-md py-2 text-xs font-bold transition ${
                      selected
                        ? "bg-[#2563eb] text-white"
                        : `${mutedText} hover:opacity-80`
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </nav>

            {/* Predict & Leaderboard */}
            {(activeTab === "predict" || activeTab === "live") && (
              <div className={`${activeTab === "live" ? "hidden lg:flex" : "flex"} flex-col gap-3`}>
                <section className={`p-4 ${cardCls}`}>
                  <div className="mb-2 flex items-center justify-between">
                    <h2 className="text-sm font-bold">
                      Predict Inn {currentInningsNum}, Over {nextPredictOver}
                    </h2>
                    <span className={`text-xs font-medium ${mutedText}`}>10 pts / 3 pts</span>
                  </div>

                  {currentOverStarted >= (match?.total_overs ?? 5) ? (
                    <p className="text-xs text-[#6b7280]">
                      Final over underway — next prediction opens next innings.
                    </p>
                  ) : (
                    <div className="grid grid-cols-3 gap-2 pt-1">
                      {(["0-5", "6-10", "11+"] as const).map((bucket) => (
                        <button
                          key={bucket}
                          disabled={predLoading || alreadyPredictedNext}
                          onClick={() => handlePredict(bucket)}
                          className="min-h-[44px] rounded-md border border-[#d1d5db] bg-[#f9fafb] py-2.5 text-sm font-bold text-[#111827] hover:border-[#009270] hover:bg-[#ecfdf5] hover:text-[#009270] disabled:opacity-40"
                        >
                          {bucket} runs
                        </button>
                      ))}
                    </div>
                  )}

                  {predFeedback && (
                    <p className="mt-2.5 text-xs font-semibold text-[#009270]">{predFeedback}</p>
                  )}

                  {myPredictions.length > 0 && (
                    <div className="mt-4 border-t border-[#e5e7eb] pt-3">
                      <div className="mb-2 text-xs font-bold text-[#4b5563]">Your Predictions</div>
                      <div className="space-y-1.5 text-xs">
                        {myPredictions.slice(0, 6).map((p) => (
                          <div key={p.id} className="flex justify-between text-[#111827]">
                            <span>
                              Inn {p.innings}, Over {p.over} → <strong>{p.bucket}</strong>
                            </span>
                            <span
                              className={
                                p.points_awarded === null
                                  ? "text-[#6b7280]"
                                  : p.points_awarded > 0
                                  ? "font-bold text-[#009270]"
                                  : "text-[#6b7280]"
                              }
                            >
                              {p.points_awarded === null ? "Pending" : `+${p.points_awarded} pts`}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </section>

                <section className={`p-4 ${cardCls}`}>
                  <h2 className="mb-3 text-sm font-bold">Live Leaderboard</h2>
                  {leaderboard.length === 0 ? (
                    <p className="text-xs text-[#6b7280]">No predictions scored yet.</p>
                  ) : (
                    <ul className="divide-y divide-[#f3f4f6] text-sm">
                      {leaderboard.map((row, idx) => (
                        <li key={row.user_id} className="flex items-center justify-between py-2">
                          <div className="flex items-center gap-2.5">
                            <span className="w-5 font-mono text-xs text-[#6b7280]">#{idx + 1}</span>
                            <span className="font-semibold text-[#111827]">{row.name}</span>
                          </div>
                          <span className="font-mono text-xs font-bold text-[#009270]">
                            {row.points} pts
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            )}

            {/* Fan Chat */}
            {activeTab === "chat" && (
              <section className={`flex flex-col gap-3 p-4 ${cardCls}`}>
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold">Fan Chat</h2>
                  <span className={`text-[11px] ${mutedText}`}>AI moderated • 5 msgs / 10s</span>
                </div>

                <div className={`flex max-h-80 flex-col gap-2 overflow-y-auto rounded-lg border p-3 ${borderCol} ${isDark ? "bg-[#0b0e14]" : "bg-[#f9fafb]"}`}>
                  {chatMessages.length === 0 ? (
                    <p className="py-8 text-center text-xs text-[#6b7280]">
                      No messages yet. Start the banter!
                    </p>
                  ) : (
                    chatMessages.map((m) => {
                      const isMine = user?.id === m.user_id;
                      return (
                        <div
                          key={m.id}
                          className={`flex max-w-[85%] flex-col rounded-xl px-3 py-2 text-xs ${
                            isMine
                              ? "self-end bg-[#009270] text-white"
                              : "self-start border border-[#e5e7eb] bg-white text-[#111827]"
                          }`}
                        >
                          <span
                            className={`mb-0.5 text-[10px] font-bold ${
                              isMine ? "text-white/80" : "text-[#0284c7]"
                            }`}
                          >
                            {isMine ? "You" : m.user_name}
                          </span>
                          <span className="break-words leading-relaxed">{m.text}</span>
                        </div>
                      );
                    })
                  )}
                </div>

                {chatError && <p className="text-xs font-medium text-[#dc2626]">{chatError}</p>}

                <form onSubmit={handleSendChat} className="flex gap-2">
                  <input
                    type="text"
                    placeholder={user ? "Message fans..." : "Sign in to chat..."}
                    value={chatInput}
                    onChange={(e) => setChatInput(e.target.value)}
                    maxLength={300}
                    className={`min-h-[44px] flex-1 px-3 py-2 text-sm ${inputCls}`}
                  />
                  <button
                    type="submit"
                    disabled={chatSending}
                    className="min-h-[44px] rounded-md bg-[#2563eb] px-4 py-2 text-xs font-bold text-white hover:bg-[#1d4ed8] disabled:opacity-50"
                  >
                    Send
                  </button>
                </form>
              </section>
            )}

            {/* Ask the Match */}
            {activeTab === "ask" && (
              <section className={`flex flex-col gap-3 p-4 ${cardCls}`}>
                <div>
                  <h2 className="text-sm font-bold">Ask the Match (Grounded AI)</h2>
                  <p className={`text-xs ${mutedText}`}>
                    Answers strictly from recorded match stats — never invents numbers.
                  </p>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {[
                    "Who is the top scorer?",
                    "Who took the most wickets?",
                    "What is the current run rate?",
                    "Who won the toss?",
                  ].map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => handleAsk(q)}
                      className="rounded-full border border-[#d1d5db] bg-[#f9fafb] px-2.5 py-1 text-xs font-medium text-[#374151] hover:border-[#009270] hover:text-[#009270]"
                    >
                      {q}
                    </button>
                  ))}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleAsk();
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    placeholder="Ask a question about the match..."
                    value={askInput}
                    onChange={(e) => setAskInput(e.target.value)}
                    maxLength={300}
                    className={`min-h-[44px] flex-1 px-3 py-2 text-sm ${inputCls}`}
                  />
                  <button
                    type="button"
                    onClick={handleVoiceAsk}
                    title="Voice Ask"
                    aria-label="Voice Ask"
                    className={`min-h-[44px] rounded-md border px-3 text-xs font-bold transition ${
                      listening
                        ? "border-[#dc2626] bg-[#fef2f2] text-[#dc2626]"
                        : `${borderCol} ${mutedText} hover:border-[#2563eb]`
                    }`}
                  >
                    {listening ? "Listening..." : "Mic"}
                  </button>
                  <button
                    type="submit"
                    disabled={askLoading}
                    className="min-h-[44px] rounded-md bg-[#2563eb] px-4 py-2 text-xs font-bold text-white hover:bg-[#1d4ed8] disabled:opacity-50"
                  >
                    {askLoading ? "..." : "Ask"}
                  </button>
                </form>

                <div className="space-y-2.5">
                  {askHistory.map((item, idx) => (
                    <div
                      key={idx}
                      className="space-y-1 rounded-md border border-[#e5e7eb] bg-[#f9fafb] p-3 text-xs"
                    >
                      <div className="font-semibold text-[#6b7280]">Q: {item.q}</div>
                      <div className="text-sm text-[#111827]">{item.a}</div>
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
