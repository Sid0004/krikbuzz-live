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
  if (b.is_wicket) return { label: "W", cls: "bg-red-600 text-white" };
  if (b.extra_type === "wide") return { label: "Wd", cls: "bg-amber-600 text-white" };
  if (b.extra_type === "no_ball") return { label: "Nb", cls: "bg-amber-600 text-white" };
  if (b.runs_batter === 6) return { label: "6", cls: "bg-emerald-500 text-zinc-950 font-bold" };
  if (b.runs_batter === 4) return { label: "4", cls: "bg-sky-500 text-zinc-950 font-bold" };
  const total = b.runs_batter + b.runs_extras;
  return {
    label: String(total),
    cls: total === 0 ? "bg-zinc-800 text-zinc-400" : "bg-zinc-700 text-zinc-100",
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

  // Bonus: Wicket Alerts & Offline PWA
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const alertsEnabledRef = useRef(false);
  alertsEnabledRef.current = alertsEnabled;

  // Innings Summary (G2)
  const [inningsSummary, setInningsSummary] = useState<InningsSummaryItem | null>(null);

  const lastSeqRef = useRef(0);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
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

  const loadEngagementData = useCallback(
    async (authToken: string | null) => {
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
    },
    []
  );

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
          // fall through to error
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
                JSON.stringify({ match, scorecard: msg.scorecard, balls: next.slice(0, 20) })
              );
            }
            return next;
          });
          if (msg.scorecard) setScorecard(msg.scorecard);
          if (b.is_wicket && alertsEnabledRef.current && typeof Notification !== "undefined" && Notification.permission === "granted") {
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

  return (
    <div className="min-h-screen bg-[#0b0e14] text-[#f8fafc] pb-16">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 border-b border-[#232b3b] bg-[#0b0e14]/95 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-lg bg-[#00c853] text-xs font-black text-[#0b0e14]">
              KB
            </span>
            <span className="text-base font-bold tracking-tight text-[#f8fafc]">
              Krikbuzz
            </span>
            <span
              className={`inline-flex items-center rounded px-2 py-0.5 text-[11px] font-semibold tracking-wider ${
                wsStatus === "live"
                  ? "bg-red-500/15 text-red-400 border border-red-500/30"
                  : wsStatus === "offline"
                  ? "bg-slate-700/40 text-slate-300 border border-slate-600"
                  : "bg-amber-500/15 text-amber-300 border border-amber-500/30"
              }`}
            >
              {wsStatus === "live"
                ? "LIVE"
                : wsStatus === "offline"
                ? "OFFLINE"
                : wsStatus === "connecting"
                ? "CONNECTING"
                : "RECONNECTING"}
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleWicketAlerts}
              title="Toggle wicket push notifications"
              className={`min-h-[36px] whitespace-nowrap rounded-md border px-2.5 py-1 text-xs font-medium transition ${
                alertsEnabled
                  ? "border-[#00c853]/50 bg-[#00c853]/15 text-[#00c853]"
                  : "border-[#232b3b] text-slate-300 hover:bg-[#131822]"
              }`}
            >
              <span className="hidden sm:inline">Wicket </span>
              {alertsEnabled ? "Alerts On" : "Alerts"}
            </button>
            {user ? (
              <>
                <span className="hidden sm:inline text-xs text-slate-300">
                  {user.name}{" "}
                  <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] uppercase text-slate-300">
                    {user.role}
                  </span>
                </span>
                <button
                  onClick={handleLogout}
                  className="whitespace-nowrap rounded-md border border-white/15 px-2.5 py-1 text-xs text-slate-300 hover:bg-white/10"
                >
                  Logout
                </button>
              </>
            ) : (
              <button
                onClick={() => setAuthMode(authMode ? null : "login")}
                className="rounded-md bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-4">
        {/* Auth Drawer */}
        {authMode && !user && (
          <section className="rounded-xl border border-zinc-800 bg-zinc-900 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold">
                {authMode === "login" ? "Sign in to Krikbuzz" : "Create Fan Account"}
              </h2>
              <div className="flex gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => quickLogin("fan@krikbuzz.live", "fan123")}
                  className="rounded bg-zinc-800 px-2 py-1 text-zinc-300 hover:bg-zinc-700"
                >
                  Demo Fan
                </button>
                <button
                  type="button"
                  onClick={() => quickLogin("admin@krikbuzz.live", "admin123")}
                  className="rounded bg-zinc-800 px-2 py-1 text-amber-300 hover:bg-zinc-700"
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
                  className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-emerald-500"
                />
              )}
              <input
                type="email"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-emerald-500"
              />
              <input
                type="password"
                placeholder="Password (min 6 chars)"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-emerald-500"
              />
              {authError && <p className="text-xs text-red-400">{authError}</p>}
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => setAuthMode(authMode === "login" ? "signup" : "login")}
                  className="text-xs text-zinc-400 hover:text-zinc-200"
                >
                  {authMode === "login" ? "Need an account? Sign up" : "Have an account? Sign in"}
                </button>
                <button
                  type="submit"
                  disabled={authSubmitting}
                  className="rounded-lg bg-emerald-500 px-4 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
                >
                  {authSubmitting ? "Please wait..." : authMode === "login" ? "Login" : "Sign Up"}
                </button>
              </div>
            </form>
          </section>
        )}

        {error && (
          <div className="rounded-xl border border-red-800 bg-red-950/40 px-4 py-3 text-sm text-red-300">
            {error}
          </div>
        )}

        {/* Scoreboard */}
        <section
          aria-live="polite"
          className="rounded-xl border border-[#232b3b] bg-[#131822] p-4"
        >
          {loading ? (
            <div className="animate-pulse space-y-3">
              <div className="h-4 w-48 rounded bg-white/10" />
              <div className="h-10 w-36 rounded bg-white/10" />
              <div className="h-4 w-64 rounded bg-white/10" />
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between text-[11px] font-medium uppercase tracking-wider text-slate-400">
                <span>{match?.title ?? "India vs Australia"}</span>
                <span className="rounded bg-white/5 px-2 py-0.5 text-slate-300">
                  Inn {currentInningsNum} • {match?.total_overs ?? 5} Ov
                </span>
              </div>

              {currentInningsNum === 2 && inn1 && (
                <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-300">
                  <span className="rounded bg-blue-600/20 px-1.5 py-0.5 font-semibold text-blue-300">
                    {match?.team_a ?? "IND"} {inn1.runs}/{inn1.wickets} ({inn1.overs})
                  </span>
                  <span className="text-amber-300 font-medium">
                    Need {runsNeeded} off {ballsRemaining} balls
                  </span>
                </div>
              )}

              <div className="mt-3 flex items-end justify-between">
                <div className="flex items-baseline gap-2.5">
                  <span
                    className={`rounded px-2 py-1 text-xs font-bold tracking-wider ${
                      battingTeam === "IND"
                        ? "bg-blue-600 text-white"
                        : "bg-amber-500 text-slate-950"
                    }`}
                  >
                    {battingTeam}
                  </span>
                  <span className="font-mono text-3xl font-black tracking-tight text-white tabular-nums">
                    {current?.runs ?? 0}/{current?.wickets ?? 0}
                  </span>
                  <span className="font-mono text-sm text-slate-300 tabular-nums">
                    ({current?.overs ?? "0.0"})
                  </span>
                </div>
                <div className="text-right">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">CRR</div>
                  <div className="font-mono text-base font-bold text-emerald-400 tabular-nums">
                    {current?.runRate ?? "0.00"}
                  </div>
                </div>
              </div>

              <div className="mt-3.5 grid grid-cols-2 gap-3 border-t border-white/10 pt-3 text-xs">
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-slate-200">
                    <span className="truncate font-semibold">
                      {scorecard?.striker ? `${scorecard.striker}*` : "Waiting..."}
                    </span>
                    {strikerStats && (
                      <span className="ml-2 font-mono text-slate-300 tabular-nums">
                        {strikerStats.runs}({strikerStats.balls})
                      </span>
                    )}
                  </div>
                  {scorecard?.nonStriker && (
                    <div className="flex items-center justify-between text-slate-400">
                      <span className="truncate">{scorecard.nonStriker}</span>
                      {nonStrikerStats && (
                        <span className="ml-2 font-mono tabular-nums">
                          {nonStrikerStats.runs}({nonStrikerStats.balls})
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div className="border-l border-white/10 pl-3">
                  <div className="text-[10px] uppercase tracking-wider text-slate-400">Bowling</div>
                  <div className="mt-0.5 flex items-center justify-between text-slate-200">
                    <span className="truncate font-semibold">
                      {scorecard?.currentBowler ?? "—"}
                    </span>
                    {bowlerStats && (
                      <span className="ml-2 font-mono text-slate-300 tabular-nums">
                        {bowlerStats.wickets}-{bowlerStats.runsConceded} ({bowlerStats.overs})
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="mt-3 flex items-center gap-1.5 overflow-x-auto border-t border-white/10 pt-3">
                <span className="mr-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                  This Inn
                </span>
                {currentInningsRecentBalls.length === 0 ? (
                  <span className="text-xs text-slate-500">No balls bowled yet</span>
                ) : (
                  currentInningsRecentBalls.map((b) => {
                    const badge = ballBadge(b);
                    return (
                      <span
                        key={b.seq}
                        className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] ${badge.cls}`}
                      >
                        {badge.label}
                      </span>
                    );
                  })
                )}
              </div>
            </>
          )}
        </section>

        {/* AI Innings Highlights Banner (G2) */}
        {inningsSummary && (
          <section className="rounded-xl border border-emerald-800/60 bg-emerald-950/30 p-3.5 text-xs">
            <div className="mb-1.5 flex items-center justify-between font-semibold text-emerald-300">
              <span>AI Innings {inningsSummary.innings} Highlights</span>
              <button
                onClick={() => setInningsSummary(null)}
                className="text-zinc-400 hover:text-zinc-200"
              >
                Dismiss
              </button>
            </div>
            <ul className="list-disc space-y-1 pl-4 text-zinc-300">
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
              className="rounded-lg bg-amber-500 px-3.5 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
            >
              {simulating ? "Simulating..." : "+ Simulate Next Ball (Admin)"}
            </button>
          </div>
        )}

        {/* Mobile Tabs (< lg) */}
        <nav
          role="tablist"
          aria-label="Match sections"
          className="grid grid-cols-4 border-b border-white/10 lg:hidden"
        >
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
              className={`border-b-2 py-2.5 text-xs font-semibold tracking-wide transition ${
                activeTab === key
                  ? "border-emerald-400 text-emerald-400"
                  : "border-transparent text-slate-400 hover:text-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
        </nav>

        {/* Responsive 2-column grid on desktop (lg:), single column on mobile */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
          {/* Left Column (7/12 on desktop): Live Feed (always visible on desktop, or when Live tab active on mobile) */}
          <div className={`${activeTab === "live" ? "block" : "hidden"} lg:col-span-7 lg:block`}>
            <section className="rounded-2xl border border-white/10 bg-zinc-900/80 p-4">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold text-zinc-200">Ball-by-Ball Feed</h2>
              <div className="flex items-center gap-3">
                <button
                  onClick={() => setShowScoreTable((v) => !v)}
                  className="text-xs font-medium text-emerald-400 hover:underline"
                >
                  {showScoreTable ? "Hide Scorecard" : "Full Scorecard"}
                </button>
                <span className="text-xs text-zinc-500">Seq #{lastSeqRef.current}</span>
              </div>
            </div>

            {showScoreTable && current && (
              <div className="mb-4 space-y-3 rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs">
                <div>
                  <div className="mb-1.5 font-semibold text-zinc-300">Batting</div>
                  <div className="space-y-1">
                    {(current.batters ?? []).map((bat) => (
                      <div key={bat.name} className="flex justify-between text-zinc-300">
                        <span>
                          {bat.name} {bat.out ? `(${bat.wicketType ?? "out"})` : "*"}
                        </span>
                        <span className="font-mono">
                          {bat.runs} ({bat.balls}) • SR {bat.strikeRate}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="border-t border-zinc-800 pt-2">
                  <div className="mb-1.5 font-semibold text-zinc-300">Bowling</div>
                  <div className="space-y-1">
                    {(current.bowlers ?? []).map((bowl) => (
                      <div key={bowl.name} className="flex justify-between text-zinc-300">
                        <span>{bowl.name}</span>
                        <span className="font-mono">
                          {bowl.overs} ov • {bowl.wickets}/{bowl.runsConceded} • Econ {bowl.economy}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {balls.length === 0 ? (
              <p className="py-6 text-center text-sm text-zinc-500">
                Waiting for the next delivery...
              </p>
            ) : (
              <ul className="divide-y divide-white/5">
                {balls.map((b) => {
                  const badge = ballBadge(b);
                  const accent = b.is_wicket
                    ? "border-l-2 border-red-500 pl-3 bg-red-500/5"
                    : b.runs_batter === 6
                    ? "border-l-2 border-emerald-400 pl-3 bg-emerald-500/5"
                    : b.runs_batter === 4
                    ? "border-l-2 border-sky-400 pl-3 bg-sky-500/5"
                    : "pl-1";
                  return (
                    <li key={b.seq} className={`flex items-start gap-3 py-3 pr-2 rounded-r ${accent}`}>
                      <div className="flex flex-col items-center gap-1">
                        <span className="font-mono text-[11px] text-slate-400 tabular-nums">
                          {b.over_num - 1}.{b.ball_in_over}
                        </span>
                        <span
                          className={`inline-flex h-7 w-7 items-center justify-center rounded-full font-mono text-xs ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between text-xs text-slate-400">
                          <span className="font-semibold text-slate-200">
                            {b.bowler} to {b.batsman}
                          </span>
                          <span className="font-mono text-[10px] text-slate-500">#{b.seq}</span>
                        </div>
                        <p className="mt-0.5 text-sm leading-snug text-slate-300">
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

          {/* Right Column (5/12 on desktop): Predict / Chat / Ask AI */}
          <div className={`${activeTab === "live" ? "hidden lg:flex" : "flex"} flex-col gap-4 lg:col-span-5 lg:sticky lg:top-16`}>
            {/* Desktop Sidebar Tabs */}
            <nav
              role="tablist"
              aria-label="Engagement sections"
              className="hidden lg:grid lg:grid-cols-3 border-b border-white/10"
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
                    className={`border-b-2 py-2 text-xs font-semibold tracking-wide transition ${
                      selected
                        ? "border-emerald-400 text-emerald-400"
                        : "border-transparent text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </nav>

            {/* Predict & Leaderboard (default panel on desktop when Live tab is selected) */}
            {(activeTab === "predict" || activeTab === "live") && (
              <div className={`${activeTab === "live" ? "hidden lg:flex" : "flex"} flex-col gap-4`}>
            <section className="rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
              <div className="mb-2 flex items-center justify-between">
                <h2 className="text-sm font-semibold">
                  Predict Innings {currentInningsNum}, Over {nextPredictOver}
                </h2>
                <span className="text-xs text-zinc-400">10 pts exact • 3 pts adjacent</span>
              </div>

              {currentOverStarted >= (match?.total_overs ?? 5) ? (
                <p className="text-xs text-zinc-400">
                  Final over of the innings is underway — next prediction opens next innings.
                </p>
              ) : (
                <div className="grid grid-cols-3 gap-2 pt-1">
                  {(["0-5", "6-10", "11+"] as const).map((bucket) => (
                    <button
                      key={bucket}
                      disabled={predLoading || alreadyPredictedNext}
                      onClick={() => handlePredict(bucket)}
                      className="rounded-xl border border-zinc-700 bg-zinc-950 py-3 text-sm font-semibold text-zinc-100 hover:border-emerald-500 hover:text-emerald-400 disabled:opacity-40"
                    >
                      {bucket} runs
                    </button>
                  ))}
                </div>
              )}

              {predFeedback && (
                <p className="mt-2.5 text-xs text-emerald-400">{predFeedback}</p>
              )}

              {myPredictions.length > 0 && (
                <div className="mt-4 border-t border-zinc-800 pt-3">
                  <div className="mb-2 text-xs font-semibold text-zinc-400">Your Predictions</div>
                  <div className="space-y-1.5 text-xs">
                    {myPredictions.slice(0, 6).map((p) => (
                      <div key={p.id} className="flex justify-between text-zinc-300">
                        <span>
                          Inn {p.innings}, Over {p.over} → <strong>{p.bucket}</strong>
                        </span>
                        <span
                          className={
                            p.points_awarded === null
                              ? "text-zinc-500"
                              : p.points_awarded > 0
                              ? "font-semibold text-emerald-400"
                              : "text-zinc-500"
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

            <section className="rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
              <h2 className="mb-3 text-sm font-semibold">Live Leaderboard</h2>
              {leaderboard.length === 0 ? (
                <p className="text-xs text-zinc-500">No predictions scored yet.</p>
              ) : (
                <ul className="divide-y divide-zinc-800 text-sm">
                  {leaderboard.map((row, idx) => (
                    <li key={row.user_id} className="flex items-center justify-between py-2">
                      <div className="flex items-center gap-2.5">
                        <span className="w-5 font-mono text-xs text-zinc-500">#{idx + 1}</span>
                        <span className="font-medium text-zinc-200">{row.name}</span>
                      </div>
                      <span className="font-mono text-xs font-semibold text-emerald-400">
                        {row.points} pts
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>
        )}

        {/* Tab 3: Fan Chat */}
        {activeTab === "chat" && (
          <section className="flex flex-col gap-3 rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold">Fan Chat</h2>
              <span className="text-[11px] text-zinc-500">AI moderated • 5 msgs / 10s</span>
            </div>

            <div className="max-h-72 space-y-2 overflow-y-auto rounded-xl border border-zinc-800 bg-zinc-950 p-3">
              {chatMessages.length === 0 ? (
                <p className="py-6 text-center text-xs text-zinc-500">
                  No messages yet. Start the banter!
                </p>
              ) : (
                chatMessages.map((m) => (
                  <div key={m.id} className="text-xs">
                    <span className="font-semibold text-emerald-400">{m.user_name}: </span>
                    <span className="text-zinc-200">{m.text}</span>
                  </div>
                ))
              )}
            </div>

            {chatError && <p className="text-xs text-red-400">{chatError}</p>}

            <form onSubmit={handleSendChat} className="flex gap-2">
              <input
                type="text"
                placeholder={user ? "Say something about the match..." : "Sign in to chat..."}
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                maxLength={300}
                className="flex-1 rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm outline-none focus:border-emerald-500"
              />
              <button
                type="submit"
                disabled={chatSending}
                className="rounded-lg bg-emerald-500 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                Send
              </button>
            </form>
          </section>
        )}

        {/* Tab 4: Ask the Match */}
        {activeTab === "ask" && (
          <section className="flex flex-col gap-3 rounded-2xl border border-zinc-800 bg-zinc-900 p-4">
            <div>
              <h2 className="text-sm font-semibold">Ask the Match (Grounded AI)</h2>
              <p className="text-xs text-zinc-400">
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
                  className="rounded-full border border-zinc-700 bg-zinc-950 px-2.5 py-1 text-xs text-zinc-300 hover:border-emerald-500 hover:text-emerald-400"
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
                className="flex-1 rounded-lg border border-[#232b3b] bg-[#0b0e14] px-3 py-2 text-sm outline-none focus:border-[#00c853]"
              />
              <button
                type="button"
                onClick={handleVoiceAsk}
                title="Voice Ask"
                aria-label="Voice Ask"
                className={`min-h-[44px] rounded-lg border px-3 text-xs font-semibold transition ${
                  listening
                    ? "border-red-500 bg-red-500/20 text-red-300 animate-pulse"
                    : "border-[#232b3b] bg-[#0b0e14] text-slate-300 hover:border-[#00c853]"
                }`}
              >
                {listening ? "Listening..." : "Mic"}
              </button>
              <button
                type="submit"
                disabled={askLoading}
                className="min-h-[44px] rounded-lg bg-[#00c853] px-4 py-2 text-xs font-semibold text-[#0b0e14] hover:bg-emerald-400 disabled:opacity-50"
              >
                {askLoading ? "..." : "Ask"}
              </button>
            </form>

            <div className="space-y-2.5">
              {askHistory.map((item, idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-zinc-800 bg-zinc-950 p-3 text-xs space-y-1"
                >
                  <div className="font-semibold text-zinc-400">Q: {item.q}</div>
                  <div className="text-sm text-zinc-100">{item.a}</div>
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
