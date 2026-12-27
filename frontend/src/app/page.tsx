"use client";

import Image from "next/image";
import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, MicOff } from "lucide-react";
import { MatchAnalytics } from "@/components/MatchAnalytics";
import { RecentMatchesCard } from "@/components/RecentMatchesCard";
import { useTheme } from "@/components/ThemeProvider";
import { AnimatedThemeToggler } from "@/components/ui/animated-theme-toggler";
import {
  askMatch,
  controlSimulator,
  fetchBallsSince,
  fetchChatMessages,
  fetchLeaderboard,
  fetchMatches,
  fetchMe,
  fetchMyPredictions,
  fetchSimulatorStatus,
  getWsUrl,
  login,
  postChatMessage,
  sendReaction,
  signup,
  simulateBall,
  submitPrediction,
  type ReactionKind,
  type SimulateBallOptions,
  type SimulatorStatus,
} from "@/lib/api";
import { getBallBadge } from "@/lib/ballUi";
import type {
  BallRecord,
  ChatMessage,
  InningsSummaryItem,
  LeaderboardEntry,
  MatchHistoryItem,
  MatchScorecard,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  User,
} from "@/lib/types";

type WsStatus = "connecting" | "live" | "reconnecting" | "offline";
type TabKey = "live" | "stats" | "recent" | "predict" | "chat" | "ask";
type LeftTabKey = "live" | "stats" | "recent";
type SideTabKey = "predict" | "chat" | "ask";
type MomentKind = "four" | "six" | "wicket" | "fifty" | "century";

const MOMENT_VIDEOS: Record<MomentKind, string> = {
  four: "/animations/four.webm",
  six: "/animations/six.webm",
  wicket: "/animations/wicket.webm",
  fifty: "/animations/fifty.webm",
  century: "/animations/century.webm",
};

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export default function Home() {
  const [match, setMatch] = useState<MatchSummary | null>(null);
  const [scorecard, setScorecard] = useState<MatchScorecard | null>(null);
  const [balls, setBalls] = useState<BallRecord[]>([]);
  const [wsStatus, setWsStatus] = useState<WsStatus>("connecting");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabKey>("live");
  const [leftTab, setLeftTab] = useState<LeftTabKey>("live");
  const [sideTab, setSideTab] = useState<SideTabKey>("predict");
  const [showScoreTable, setShowScoreTable] = useState(false);
  const [scorecardInningsIdx, setScorecardInningsIdx] = useState<number>(0);
  const [ballFilter, setBallFilter] = useState<"all" | "boundaries" | "wickets">("all");
  const [catchUpText, setCatchUpText] = useState<string | null>(null);
  const [catchUpLoading, setCatchUpLoading] = useState(false);
  const [audioCommentary, setAudioCommentary] = useState(false);
  const audioCommentaryRef = useRef(false);
  audioCommentaryRef.current = audioCommentary;
  const speechBusyRef = useRef(false);
  const pendingSpeechRef = useRef<string | null>(null);
  const speechSafetyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
  const [simOpen, setSimOpen] = useState(true);
  const [simStatus, setSimStatus] = useState<SimulatorStatus | null>(null);
  const [wicketType, setWicketType] = useState("caught");

  // Predictions & Leaderboard state
  const [myPredictions, setMyPredictions] = useState<PredictionRecord[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [predFeedback, setPredFeedback] = useState<{ text: string; isError: boolean } | null>(null);
  const [predLoading, setPredLoading] = useState(false);

  // Chat & live reactions state
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [chatInput, setChatInput] = useState("");
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatSending, setChatSending] = useState(false);
  const [unreadChat, setUnreadChat] = useState(0);
  const [floatingReactions, setFloatingReactions] = useState<
    Array<{ id: string; emoji: string; dir: "l" | "r"; offset: number; delayMs: number }>
  >([]);
  const chatListRef = useRef<HTMLDivElement | null>(null);
  const seenReactionsRef = useRef<Set<string>>(new Set());
  const isChatVisibleRef = useRef(false);
  isChatVisibleRef.current =
    activeTab === "chat" ||
    (typeof window !== "undefined" && window.innerWidth >= 1024 && sideTab === "chat");
  const recentScrollRef = useRef<HTMLDivElement | null>(null);

  // Ask AI state
  const [askInput, setAskInput] = useState("");
  const [askHistory, setAskHistory] = useState<Array<{ q: string; a: string }>>([]);
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const speechRecRef = useRef<SpeechRecognitionLike | null>(null);

  // Bonus: Wicket Alerts, Recent Matches, Toast & Offline PWA + Theme
  const [alertsEnabled, setAlertsEnabled] = useState(false);
  const alertsEnabledRef = useRef(false);
  alertsEnabledRef.current = alertsEnabled;
  const [recentMatches, setRecentMatches] = useState<MatchHistoryItem[]>([]);
  const [toast, setToast] = useState<{
    title: string;
    body?: string;
    tone?: "info" | "wicket" | "warn";
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const { theme } = useTheme();

  // Innings Summary (G2) & Broadcast Event Flash
  const [inningsSummary, setInningsSummary] = useState<InningsSummaryItem | null>(null);
  const [eventFlash, setEventFlash] = useState<{
    kind: MomentKind;
    title: string;
    sub: string;
    player: string;
    scoreLine: string;
  } | null>(null);
  const [scorePopKey, setScorePopKey] = useState(0);
  const [failedVideos, setFailedVideos] = useState<Partial<Record<MomentKind, boolean>>>({});
  const failedVideosRef = useRef<Partial<Record<MomentKind, boolean>>>({});
  failedVideosRef.current = failedVideos;
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const videoRefs = useRef<Partial<Record<MomentKind, HTMLVideoElement | null>>>({});

  const lastSeqRef = useRef(0);
  const cycleRef = useRef(1);
  const matchRef = useRef<MatchSummary | null>(null);
  matchRef.current = match;
  const tokenRef = useRef<string | null>(null);
  tokenRef.current = token;
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);

  useEffect(() => {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    if (localStorage.getItem("kb_wicket_alerts") === "1") {
      setAlertsEnabled(true);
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

  useEffect(() => {
    if (!authMode) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAuthMode(null);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [authMode]);

  const triggerReactionVisual = useCallback((id: string, kind: ReactionKind) => {
    if (seenReactionsRef.current.has(id)) return;
    seenReactionsRef.current.add(id);
    if (seenReactionsRef.current.size > 120) {
      const first = seenReactionsRef.current.values().next().value;
      if (first) seenReactionsRef.current.delete(first);
    }

    const emoji = kind === "confetti" ? "🎉" : "❤️";
    const baseSeed = id.charCodeAt(id.length - 1) || 7;
    const spawned = Array.from({ length: 5 }, (_, i) => ({
      id: `${id}-${i}`,
      emoji,
      dir: ((baseSeed + i) % 2 === 0 ? "l" : "r") as "l" | "r",
      offset: ((baseSeed + i * 5) % 14) - 7,
      delayMs: i * 95,
    }));

    setFloatingReactions((prev) => [...prev.slice(-28), ...spawned]);
    setTimeout(() => {
      const ids = new Set(spawned.map((s) => s.id));
      setFloatingReactions((prev) => prev.filter((item) => !ids.has(item.id)));
    }, 2450);
  }, []);
  const triggerReactionRef = useRef(triggerReactionVisual);
  triggerReactionRef.current = triggerReactionVisual;

  useEffect(() => {
    const desktopChat =
      typeof window !== "undefined" && window.innerWidth >= 1024 && sideTab === "chat";
    if (activeTab === "chat" || desktopChat) {
      setUnreadChat(0);
      const el = chatListRef.current;
      if (el) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [chatMessages.length, activeTab, sideTab]);

  function selectTab(key: TabKey) {
    setActiveTab(key);
    if (key === "live" || key === "stats" || key === "recent") {
      setLeftTab(key);
    } else {
      setSideTab(key);
    }
  }

  useEffect(() => {
    const el = recentScrollRef.current;
    if (el) {
      el.scrollTo({ left: el.scrollWidth, behavior: "smooth" });
    }
  }, [balls.length]);

  const showToast = useCallback(
    (title: string, body?: string, tone: "info" | "wicket" | "warn" = "info") => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      setToast({ title, body, tone });
      toastTimerRef.current = setTimeout(() => {
        setToast(null);
      }, 4000);
    },
    []
  );
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;

  const sendBrowserNotification = useCallback(async (title: string, body: string) => {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      if ("serviceWorker" in navigator) {
        const reg = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 600)),
        ]);
        if (reg && "showNotification" in reg) {
          await reg.showNotification(title, { body, icon: "/icon.svg" });
          return;
        }
      }
      new Notification(title, { body, icon: "/icon.svg" });
    } catch {
      // fallback silently to in-app toast already shown
    }
  }, []);
  const sendNotifRef = useRef(sendBrowserNotification);
  sendNotifRef.current = sendBrowserNotification;

  const speakCommentary = useCallback((rawText: string) => {
    if (
      !audioCommentaryRef.current ||
      typeof window === "undefined" ||
      !("speechSynthesis" in window)
    ) {
      return;
    }
    const cleaned = rawText
      .replace(/(\d+)\s*\/\s*(\d+)/g, "$1 for $2")
      .replace(/\bov\b\.?/gi, "overs")
      .replace(/\bCRR\b/g, "run rate")
      .replace(/\bRRR\b/g, "required rate")
      .replace(/[*_`#]+/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleaned) return;
    let spoken = cleaned;
    if (spoken.length > 105) {
      const firstSentence = spoken.split(/(?<=[.!?])\s+/)[0];
      if (firstSentence && firstSentence.length <= 115) {
        spoken = firstSentence;
      } else {
        const cut = spoken.slice(0, 100);
        const lastSpace = cut.lastIndexOf(" ");
        spoken = lastSpace > 40 ? cut.slice(0, lastSpace) : cut;
      }
    }

    if (speechBusyRef.current || window.speechSynthesis.speaking) {
      pendingSpeechRef.current = spoken;
      return;
    }

    speechBusyRef.current = true;
    if (speechSafetyTimerRef.current) clearTimeout(speechSafetyTimerRef.current);

    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      if (speechSafetyTimerRef.current) {
        clearTimeout(speechSafetyTimerRef.current);
        speechSafetyTimerRef.current = null;
      }
      speechBusyRef.current = false;
      if (!audioCommentaryRef.current) {
        pendingSpeechRef.current = null;
        return;
      }
      const queued = pendingSpeechRef.current;
      if (queued) {
        pendingSpeechRef.current = null;
        speakCommentaryRef.current(queued);
      }
    };

    speechSafetyTimerRef.current = setTimeout(finish, 6500);
    const utter = new SpeechSynthesisUtterance(spoken);
    utter.rate = 1.15;
    utter.onend = finish;
    utter.onerror = finish;
    window.speechSynthesis.speak(utter);
  }, []);
  const speakCommentaryRef = useRef(speakCommentary);
  speakCommentaryRef.current = speakCommentary;

  function openAuthDrawer(mode: "login" | "signup" = "login") {
    setAuthError(null);
    setAuthMode(mode);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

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
      cycleRef.current = demo.cycle ?? 1;
      setScorecard(demo.scorecard);
      setScorecardInningsIdx(Math.max(0, (demo.scorecard.innings?.length ?? 1) - 1));
      if (demo.summaries && demo.summaries.length > 0) {
        setInningsSummary(demo.summaries[demo.summaries.length - 1]!);
      }
      if (demo.recentMatches) {
        setRecentMatches(demo.recentMatches);
      }
      let fullBalls = demo.scorecard.recentBalls ?? [];
      try {
        const allRes = await fetchBallsSince(demo.id, 0);
        if (allRes.balls.length > 0) {
          fullBalls = allRes.balls;
        }
      } catch {
        // fallback to scorecard.recentBalls
      }
      const reversed = [...fullBalls].reverse();
      setBalls(reversed);
      if (fullBalls.length > 0) {
        lastSeqRef.current = fullBalls[fullBalls.length - 1]!.seq;
      }
      localStorage.setItem(
        "kb_offline_snapshot",
        JSON.stringify({ match: demo, scorecard: demo.scorecard, balls: reversed.slice(0, 60) })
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
    if (unmountedRef.current) return;
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (
      wsRef.current &&
      (wsRef.current.readyState === WebSocket.OPEN ||
        wsRef.current.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    setWsStatus((prev) => (prev === "connecting" ? "connecting" : "reconnecting"));

    const ws = new WebSocket(`${getWsUrl()}/ws?matchId=demo&since=${lastSeqRef.current}`);
    wsRef.current = ws;

    ws.onopen = () => {
      if (!unmountedRef.current) setWsStatus("live");
    };

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data as string) as {
          type: string;
          seq?: number;
          cycle?: number;
          matchStatus?: string;
          currentInnings?: number;
          ball?: BallRecord;
          scorecard?: MatchScorecard;
          commentary?: string;
          leaderboard?: LeaderboardEntry[];
          message?: ChatMessage;
          reaction?: { id: string; kind: ReactionKind };
          innings?: number;
          highlights?: string[];
          recentMatches?: MatchHistoryItem[];
        };

        if (msg.type === "ball" && msg.ball) {
          const b = msg.ball;
          if (b.seq > lastSeqRef.current) lastSeqRef.current = b.seq;

          // Handle new demo cycle reset cleanly
          if (typeof msg.cycle === "number" && msg.cycle !== cycleRef.current) {
            cycleRef.current = msg.cycle;
            setInningsSummary(null);
            setPredFeedback(null);
            setBalls([b]);
            if (msg.scorecard) {
              localStorage.setItem(
                "kb_offline_snapshot",
                JSON.stringify({
                  match: matchRef.current,
                  scorecard: msg.scorecard,
                  balls: [b],
                })
              );
            }
            if (tokenRef.current) {
              void fetchMyPredictions("demo", tokenRef.current)
                .then((res) => setMyPredictions(res.predictions))
                .catch(() => {});
            }
          } else {
            setBalls((prev) => {
              if (prev.some((x) => x.seq === b.seq)) return prev;
              const next = [b, ...prev].slice(0, 200);
              if (msg.scorecard) {
                localStorage.setItem(
                  "kb_offline_snapshot",
                  JSON.stringify({
                    match: matchRef.current,
                    scorecard: msg.scorecard,
                    balls: next.slice(0, 40),
                  })
                );
              }
              return next;
            });
          }

          if (msg.matchStatus || msg.currentInnings || msg.cycle) {
            setMatch((prev) =>
              prev
                ? {
                    ...prev,
                    status: msg.matchStatus ?? prev.status,
                    current_innings: msg.currentInnings ?? prev.current_innings,
                    cycle: msg.cycle ?? prev.cycle,
                  }
                : prev
            );
          }

          if (msg.scorecard) {
            setScorecard(msg.scorecard);
            setScorePopKey((k) => k + 1);
            if (msg.scorecard.innings.length > 0) {
              setScorecardInningsIdx(msg.scorecard.innings.length - 1);
            }
          }

          const batterAfter = msg.scorecard?.current.batters?.find(
            (bat) => bat.name === b.batsman
          );
          const batterRunsNow = batterAfter?.runs ?? 0;
          const batterRunsBefore = batterRunsNow - b.runs_batter;
          const crossedCentury =
            !b.is_wicket &&
            b.runs_batter > 0 &&
            batterRunsNow >= 100 &&
            batterRunsBefore < 100;
          const crossedFifty =
            !b.is_wicket &&
            b.runs_batter > 0 &&
            batterRunsNow >= 50 &&
            batterRunsBefore < 50;

          if (crossedCentury || crossedFifty || b.is_wicket || b.runs_batter === 6 || b.runs_batter === 4) {
            if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
            const curMatch = matchRef.current;
            const teamCode =
              b.innings === 2 ? curMatch?.team_b ?? "AUS" : curMatch?.team_a ?? "IND";
            const sc = msg.scorecard?.current;
            const scoreLine = sc
              ? `${teamCode} ${sc.runs}/${sc.wickets} • ${sc.overs} ov`
              : teamCode;
            const kind: MomentKind = crossedCentury
              ? "century"
              : crossedFifty
              ? "fifty"
              : b.is_wicket
              ? "wicket"
              : b.runs_batter === 6
              ? "six"
              : "four";

            setEventFlash(
              kind === "century"
                ? {
                    kind: "century",
                    title: "CENTURY",
                    sub: `${b.batsman} (${batterRunsNow} runs)`,
                    player: `${b.batsman} (${batterRunsNow})`,
                    scoreLine,
                  }
                : kind === "fifty"
                ? {
                    kind: "fifty",
                    title: "FIFTY",
                    sub: `${b.batsman} (${batterRunsNow} runs)`,
                    player: `${b.batsman} (${batterRunsNow})`,
                    scoreLine,
                  }
                : kind === "wicket"
                ? {
                    kind: "wicket",
                    title: "WICKET",
                    sub: `${b.batsman} (${b.wicket_type ?? "out"})`,
                    player: `${b.batsman}${b.wicket_type ? ` (${b.wicket_type})` : ""}`,
                    scoreLine,
                  }
                : kind === "six"
                ? {
                    kind: "six",
                    title: "SIX",
                    sub: `${b.batsman} • Over the boundary`,
                    player: b.batsman,
                    scoreLine,
                  }
                : {
                    kind: "four",
                    title: "FOUR",
                    sub: `${b.batsman} • Boundary`,
                    player: b.batsman,
                    scoreLine,
                  }
            );

            const vid = videoRefs.current[kind];
            if (vid && !failedVideosRef.current[kind]) {
              vid.currentTime = 0;
              vid.playbackRate = 1.4;
              void vid.play().catch(() => {});
            }

            flashTimerRef.current = setTimeout(() => setEventFlash(null), 2500);
          }

          if (b.is_wicket && alertsEnabledRef.current) {
            const title = `WICKET! ${b.batsman} (${b.wicket_type ?? "out"})`;
            const body = `${b.bowler} strikes! Score: ${msg.scorecard?.current.runs ?? ""}/${
              msg.scorecard?.current.wickets ?? ""
            }`;
            showToastRef.current(title, body, "wicket");
            void sendNotifRef.current(title, body);
          }
        } else if (msg.type === "commentary" && typeof msg.seq === "number" && msg.commentary) {
          setBalls((prev) =>
            prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary! } : b))
          );
          speakCommentaryRef.current(msg.commentary);
        } else if (msg.type === "leaderboard" && msg.leaderboard) {
          setLeaderboard(msg.leaderboard);
          if (tokenRef.current) {
            void fetchMyPredictions("demo", tokenRef.current)
              .then((res) => setMyPredictions(res.predictions))
              .catch(() => {});
          }
        } else if (msg.type === "chat" && msg.message) {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message!.id)) return prev;
            return [...prev, msg.message!].slice(-50);
          });
          if (!isChatVisibleRef.current) {
            setUnreadChat((c) => Math.min(99, c + 1));
          }
        } else if (msg.type === "innings_summary" && msg.innings && msg.highlights) {
          setInningsSummary({ innings: msg.innings, highlights: msg.highlights });
        } else if (msg.type === "match_history" && msg.recentMatches) {
          setRecentMatches(msg.recentMatches);
        } else if (msg.type === "chat_cleared") {
          setChatMessages([]);
          setUnreadChat(0);
        } else if (msg.type === "reaction" && msg.reaction?.id && msg.reaction?.kind) {
          triggerReactionRef.current(msg.reaction.id, msg.reaction.kind);
        } else if (msg.type === "match_reset" && msg.scorecard) {
          if (typeof msg.cycle === "number") cycleRef.current = msg.cycle;
          setBalls([]);
          setInningsSummary(null);
          setPredFeedback(null);
          setScorecard(msg.scorecard);
          setScorecardInningsIdx(0);
          setMatch((prev) =>
            prev
              ? {
                  ...prev,
                  status: "live",
                  current_innings: 1,
                  cycle: msg.cycle ?? prev.cycle,
                }
              : prev
          );
          if (tokenRef.current) {
            void fetchMyPredictions("demo", tokenRef.current)
              .then((res) => setMyPredictions(res.predictions))
              .catch(() => {});
          }
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      if (unmountedRef.current) return;
      setWsStatus(navigator.onLine ? "reconnecting" : "offline");
      reconnectTimerRef.current = setTimeout(() => {
        connectWs();
      }, 1500);
    };

    ws.onerror = () => {
      ws.close();
    };
  }, []);

  useEffect(() => {
    unmountedRef.current = false;
    void loadInitialMatch().then(() => {
      connectWs();
    });
    const onOnline = () => connectWs();
    const onOffline = () => setWsStatus("offline");
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      unmountedRef.current = true;
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      if (speechSafetyTimerRef.current) clearTimeout(speechSafetyTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      wsRef.current?.close();
    };
  }, [loadInitialMatch, connectWs]);

  useEffect(() => {
    void loadEngagementData(token);
    if (token && user?.role === "admin") {
      void fetchSimulatorStatus("demo", token)
        .then(({ simulator }) => setSimStatus(simulator))
        .catch(() => {});
    } else {
      setSimStatus(null);
    }
  }, [token, user?.role, loadEngagementData]);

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

  async function handleLogout() {
    if (token && user?.role === "admin") {
      await controlSimulator("demo", token, { paused: false }).catch(() => {});
    }
    setToken(null);
    setUser(null);
    setSimStatus(null);
    setMyPredictions([]);
    localStorage.removeItem("kb_token");
    localStorage.removeItem("kb_user");
  }

  async function handleSimulate(options?: SimulateBallOptions) {
    if (!token) return;
    setSimulating(true);
    setError(null);
    try {
      await simulateBall("demo", token, options);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Simulate failed");
    } finally {
      setSimulating(false);
    }
  }

  async function handleSimulatorControl(payload: {
    paused?: boolean;
    intervalMs?: number;
    action?: "complete_over" | "reset" | "clear_chat";
  }) {
    if (!token) return;
    setSimulating(true);
    setError(null);
    try {
      const res = await controlSimulator("demo", token, payload);
      setSimStatus(res.simulator);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Simulator control failed");
    } finally {
      setSimulating(false);
    }
  }

  const totalOvers = match?.total_overs ?? 5;
  const current = scorecard?.current;
  const inn1 = scorecard?.innings?.[0];
  const inn2 = scorecard?.innings?.[1];
  const currentInningsNum = current?.innings ?? 1;
  const currentLegalBalls = current?.legalBalls ?? 0;
  const hasAnyBallInCurrentInnings = balls.some((b) => b.innings === currentInningsNum);
  const completedOversInCurrent = Math.floor(currentLegalBalls / 6);
  const nextOverCandidate = completedOversInCurrent + 1;
  const nextOverStarted =
    nextOverCandidate <= totalOvers &&
    balls.some((b) => b.innings === currentInningsNum && b.over_num === nextOverCandidate);

  // Determine next predictable (innings, over) matching backend over-start lock
  let predictInnings = currentInningsNum;
  let predictOver = 1;
  let canPredict = true;
  if (match?.status === "completed") {
    canPredict = false;
  } else if (!hasAnyBallInCurrentInnings) {
    predictInnings = currentInningsNum;
    predictOver = 1;
  } else if (currentLegalBalls > 0 && currentLegalBalls % 6 === 0 && !nextOverStarted && nextOverCandidate <= totalOvers) {
    predictInnings = currentInningsNum;
    predictOver = nextOverCandidate;
  } else if (nextOverCandidate < totalOvers) {
    predictInnings = currentInningsNum;
    predictOver = nextOverCandidate + 1;
  } else if (currentInningsNum === 1) {
    predictInnings = 2;
    predictOver = 1;
  } else {
    canPredict = false;
  }

  const alreadyPredictedNext = myPredictions.some(
    (p) => p.innings === predictInnings && p.over === predictOver
  );
  const currentInningsRecentBalls = (scorecard?.recentBalls ?? []).filter(
    (b) => b.innings === currentInningsNum
  );
  const strikerStats = current?.batters?.find((b) => b.name === scorecard?.striker);
  const nonStrikerStats = current?.batters?.find((b) => b.name === scorecard?.nonStriker);
  const bowlerStats = current?.bowlers?.find((b) => b.name === scorecard?.currentBowler);
  const battingTeam = currentInningsNum === 2 ? match?.team_b ?? "AUS" : match?.team_a ?? "IND";
  const teamA = match?.team_a ?? "IND";
  const teamB = match?.team_b ?? "AUS";
  const targetRuns = currentInningsNum === 2 && inn1 ? inn1.runs + 1 : null;
  const ballsRemaining = Math.max(0, totalOvers * 6 - currentLegalBalls);
  const runsNeeded = targetRuns !== null ? Math.max(0, targetRuns - (current?.runs ?? 0)) : null;
  const reqRunRate =
    runsNeeded !== null && ballsRemaining > 0
      ? (runsNeeded / (ballsRemaining / 6)).toFixed(2)
      : null;

  let matchResultText: string | null = null;
  if (match?.status === "completed" && inn1 && inn2) {
    if (inn2.runs > inn1.runs) {
      matchResultText = `${teamB} won by ${Math.max(1, 10 - inn2.wickets)} wicket(s)`;
    } else if (inn1.runs > inn2.runs) {
      matchResultText = `${teamA} won by ${inn1.runs - inn2.runs} run(s)`;
    } else {
      matchResultText = "Match Tied!";
    }
  }

  async function handlePredict(bucket: PredictionBucket) {
    if (!token) {
      openAuthDrawer("login");
      return;
    }
    setPredLoading(true);
    setPredFeedback(null);
    try {
      const { prediction } = await submitPrediction(
        "demo",
        token,
        predictInnings,
        predictOver,
        bucket
      );
      setMyPredictions((prev) => [prediction, ...prev]);
      setPredFeedback({
        text: `Locked in ${bucket} runs for Innings ${predictInnings}, Over ${predictOver}!`,
        isError: false,
      });
    } catch (err) {
      setPredFeedback({
        text: err instanceof Error ? err.message : "Prediction failed",
        isError: true,
      });
    } finally {
      setPredLoading(false);
    }
  }

  async function handleReactionTap(kind: ReactionKind) {
    const localId = `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    triggerReactionVisual(localId, kind);
    try {
      const { reaction } = await sendReaction("demo", kind);
      seenReactionsRef.current.add(reaction.id);
    } catch {
      // ignore reaction rate-limit error silently to keep tapping smooth
    }
  }

  async function handleSendChat(e: React.FormEvent) {
    e.preventDefault();
    if (!token) {
      openAuthDrawer("login");
      return;
    }
    const text = chatInput.trim();
    if (!text) return;
    setChatSending(true);
    setChatError(null);
    try {
      await postChatMessage("demo", token, text);
      setChatInput("");
    } catch (err) {
      setChatError(err instanceof Error ? err.message : "Failed to send");
    } finally {
      setChatSending(false);
    }
  }

  async function toggleWicketAlerts() {
    if (alertsEnabled) {
      setAlertsEnabled(false);
      localStorage.setItem("kb_wicket_alerts", "0");
      showToast("Wicket alerts turned off", undefined, "info");
      return;
    }

    setAlertsEnabled(true);
    localStorage.setItem("kb_wicket_alerts", "1");

    if (typeof Notification === "undefined") {
      showToast(
        "In-app Wicket Alerts On",
        "Browser push API is unavailable here — alerts will appear in-app.",
        "info"
      );
      return;
    }

    let perm = Notification.permission;
    if (perm === "default") {
      try {
        perm = await Notification.requestPermission();
      } catch {
        perm = "denied";
      }
    }

    if (perm === "granted") {
      showToast(
        "Wicket Alerts On",
        "You will get live push + in-app notifications when wickets fall.",
        "info"
      );
      void sendBrowserNotification(
        "Krikbuzz Wicket Alerts On",
        "You will be notified live whenever a wicket falls!"
      );
    } else {
      showToast(
        "In-app Wicket Alerts On",
        "Browser push is blocked — enable site Notifications in browser settings for OS popups.",
        "warn"
      );
    }
  }

  function handleVoiceAsk() {
    if (listening && speechRecRef.current) {
      speechRecRef.current.stop();
      setListening(false);
      return;
    }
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
    speechRecRef.current = rec;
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
    rec.onerror = () => {
      speechRecRef.current = null;
      setListening(false);
    };
    rec.onend = () => {
      speechRecRef.current = null;
      setListening(false);
    };
    rec.start();
  }

  async function handleCatchMeUp() {
    setCatchUpLoading(true);
    try {
      const { answer } = await askMatch(
        "demo",
        "Give the current match score, overs, top scorer, and leading bowler so far."
      );
      setCatchUpText(answer);
    } catch {
      setCatchUpText("Unable to load catch-up summary right now.");
    } finally {
      setCatchUpLoading(false);
    }
  }

  function toggleAudioCommentary() {
    const next = !audioCommentary;
    setAudioCommentary(next);
    audioCommentaryRef.current = next;
    if (!next) {
      pendingSpeechRef.current = null;
      speechBusyRef.current = false;
      if (speechSafetyTimerRef.current) {
        clearTimeout(speechSafetyTimerRef.current);
        speechSafetyTimerRef.current = null;
      }
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
      return;
    }
    const latestComm = balls.find((b) => Boolean(b.commentary))?.commentary;
    speakCommentary(latestComm ?? "Live audio commentary enabled.");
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

  function handleTabKeyDown(e: React.KeyboardEvent, keys: readonly TabKey[], currentKey: TabKey) {
    const idx = keys.indexOf(currentKey);
    if (e.key === "ArrowRight") {
      e.preventDefault();
      selectTab(keys[(idx + 1) % keys.length]!);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      selectTab(keys[(idx - 1 + keys.length) % keys.length]!);
    }
  }

  const isDark = theme === "dark";
  const pageBg = isDark ? "bg-[#0b0e14] text-[#f8fafc]" : "bg-[#f4f6f9] text-[#0f172a]";
  const cardCls = isDark
    ? "rounded-lg border border-[#232b3b] bg-[#131822] text-[#f8fafc] shadow-xs"
    : "rounded-lg border border-[#e2e8f0] bg-white text-[#0f172a] shadow-xs";
  const subSurface = isDark
    ? "border-[#232b3b] bg-[#0b0e14] text-[#f1f5f9]"
    : "border-[#e5e7eb] bg-[#f9fafb] text-[#111827]";
  const mutedText = isDark ? "text-slate-400" : "text-[#64748b]";
  const secondaryText = isDark ? "text-slate-300" : "text-[#374151]";
  const borderCol = isDark ? "border-[#232b3b]" : "border-[#e2e8f0]";
  const divideCol = isDark ? "divide-[#1e293b]" : "divide-[#f3f4f6]";
  const inputCls = isDark
    ? "rounded-md border border-[#2d3748] bg-[#0b0e14] text-[#f8fafc] placeholder:text-slate-500 outline-none focus:border-[#3b82f6] focus-visible:ring-2 focus-visible:ring-[#3b82f6]/40"
    : "rounded-md border border-[#cbd5e1] bg-white text-[#0f172a] placeholder:text-slate-400 outline-none focus:border-[#2563eb] focus-visible:ring-2 focus-visible:ring-[#2563eb]/30";

  const activeScorecardInnings =
    scorecard?.innings?.[scorecardInningsIdx] ?? scorecard?.current ?? null;

  return (
    <div className={`min-h-screen overflow-x-clip pb-20 lg:pb-6 transition-colors ${pageBg}`}>
      {/* Toast Notification Banner */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`kb-slide-in fixed bottom-16 right-3 left-3 z-40 mx-auto flex max-w-sm items-start justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs shadow-lg backdrop-blur-md sm:left-auto sm:bottom-5 sm:right-5 ${
            toast.tone === "wicket"
              ? isDark
                ? "border-red-500/50 bg-[#2a1216]/95 text-red-100"
                : "border-red-300 bg-red-50/95 text-red-900"
              : toast.tone === "warn"
              ? isDark
                ? "border-amber-500/40 bg-[#261c0c]/95 text-amber-100"
                : "border-amber-300 bg-amber-50/95 text-amber-900"
              : isDark
              ? "border-[#10b981]/40 bg-[#131822]/95 text-slate-100"
              : "border-[#10b981]/40 bg-white/95 text-[#0f172a]"
          }`}
        >
          <div className="min-w-0 flex-1">
            <div className="font-bold">{toast.title}</div>
            {toast.body && <div className="mt-0.5 opacity-85">{toast.body}</div>}
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="Dismiss alert"
            className="shrink-0 font-bold opacity-70 hover:opacity-100"
          >
            ✕
          </button>
        </div>
      )}

      {/* Header */}
      <header
        className={`sticky top-0 z-30 border-b transition-colors ${
          isDark
            ? "border-[#232b3b] bg-[#131822] text-white"
            : "border-[#e2e8f0] bg-white text-[#0f172a]"
        }`}
      >
        <div className="relative mx-auto flex h-14 w-full max-w-6xl items-center justify-between gap-2 px-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-10 w-24 shrink-0 items-center overflow-hidden sm:w-32">
              <Image
                src="/logo.svg"
                alt="Krikbuzz"
                width={128}
                height={40}
                priority
                className={`-ml-3 sm:-ml-4 h-10 w-auto origin-left scale-[1.55] sm:scale-[1.85] object-contain ${
                  isDark ? "invert" : ""
                }`}
              />
            </div>
            {wsStatus !== "live" && (
              <button
                type="button"
                onClick={connectWs}
                title="Click to reconnect live stream"
                className={`hidden sm:inline-flex shrink-0 items-center rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                  wsStatus === "offline"
                    ? isDark
                      ? "bg-white/10 text-slate-300"
                      : "bg-slate-100 text-slate-700"
                    : isDark
                    ? "bg-amber-500/20 text-amber-300"
                    : "bg-amber-100 text-amber-800"
                }`}
              >
                {wsStatus === "offline"
                  ? "OFFLINE • RETRY"
                  : wsStatus === "connecting"
                  ? "CONNECTING"
                  : "RECONNECTING"}
              </button>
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
              aria-label={`Stream status: ${wsStatus}`}
              className={`inline-flex h-8 w-8 items-center justify-center rounded-lg ${
                wsStatus === "live"
                  ? "text-[#10b981]"
                  : wsStatus === "offline"
                  ? mutedText
                  : "text-amber-500"
              }`}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 12.55a11 11 0 0 1 14.08 0" />
                <path d="M1.42 9a16 16 0 0 1 21.16 0" />
                <path d="M8.53 16.11a6 6 0 0 1 6.95 0" />
                <line x1="12" y1="20" x2="12.01" y2="20" />
                {wsStatus === "offline" && <line x1="2" y1="2" x2="22" y2="22" />}
              </svg>
            </span>
            <AnimatedThemeToggler />
            <button
              type="button"
              onClick={toggleWicketAlerts}
              title={alertsEnabled ? "Wicket push alerts enabled" : "Enable wicket push alerts"}
              aria-label={alertsEnabled ? "Disable wicket alerts" : "Enable wicket alerts"}
              className={`inline-flex h-8 w-8 sm:w-auto sm:px-2.5 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border text-xs font-medium transition ${
                alertsEnabled
                  ? "border-[#10b981]/50 bg-[#10b981]/15 text-[#10b981]"
                  : isDark
                  ? "border-white/15 bg-white/5 text-slate-200 hover:bg-white/10"
                  : "border-[#e2e8f0] bg-[#f8fafc] text-[#334155] hover:bg-[#f1f5f9]"
              }`}
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
                <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
              </svg>
              <span className="hidden sm:inline">
                {alertsEnabled ? "Alerts: On" : "Alerts"}
              </span>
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
                  type="button"
                  onClick={handleLogout}
                  className={`inline-flex h-8 items-center whitespace-nowrap rounded-lg border px-2.5 sm:px-3 text-xs font-medium ${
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
                type="button"
                onClick={() => (authMode ? setAuthMode(null) : openAuthDrawer("login"))}
                className="inline-flex h-8 items-center whitespace-nowrap rounded-lg bg-[#2563eb] px-3 text-xs font-bold text-white transition active:scale-[0.97] hover:bg-[#1d4ed8]"
              >
                Sign In
              </button>
            )}
          </div>
        </div>

        {/* Sub-header Match Title (mobile) */}
        <div className={`border-t px-4 py-1.5 sm:px-6 lg:hidden ${borderCol}`}>
          <div className={`truncate text-xs font-medium ${mutedText}`}>
            {match?.title ?? "India vs Australia — T20 Live Demo"}
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-6xl flex-col gap-3 px-3 py-3 sm:px-6 lg:px-8">
        {/* Auth Drawer */}
        {authMode && !user && (
          <section
            aria-label="Authentication"
            className={`p-4 ${cardCls}`}
          >
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <div className={`inline-flex rounded-lg border p-0.5 ${borderCol}`}>
                {(
                  [
                    ["login", "Sign In"],
                    ["signup", "Create Account"],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      setAuthError(null);
                      setAuthMode(mode);
                    }}
                    className={`rounded-md px-3 py-1 text-xs font-bold transition ${
                      authMode === mode
                        ? "bg-[#2563eb] text-white"
                        : `${mutedText} hover:opacity-80`
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setAuthMode(null)}
                aria-label="Close authentication drawer"
                className={`rounded px-2 py-1 text-xs font-bold ${mutedText} hover:opacity-80`}
              >
                ✕
              </button>
            </div>
            <p className={`mb-2.5 text-xs ${mutedText}`}>
              {authMode === "signup"
                ? "Create your own account so your name appears in Fan Chat and Leaderboard."
                : "Sign in with your email and password to predict and chat."}
            </p>
            <form onSubmit={handleAuthSubmit} className="flex flex-col gap-2.5">
              {authMode === "signup" && (
                <div>
                  <label htmlFor="auth-name" className="sr-only">
                    Your name
                  </label>
                  <input
                    id="auth-name"
                    type="text"
                    placeholder="Your name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    required
                    className={`w-full px-3 py-2 text-sm ${inputCls}`}
                  />
                </div>
              )}
              <div>
                <label htmlFor="auth-email" className="sr-only">
                  Email
                </label>
                <input
                  id="auth-email"
                  type="email"
                  placeholder="Email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  className={`w-full px-3 py-2 text-sm ${inputCls}`}
                />
              </div>
              <div>
                <label htmlFor="auth-password" className="sr-only">
                  Password
                </label>
                <input
                  id="auth-password"
                  type="password"
                  placeholder="Password (min 6 chars)"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className={`w-full px-3 py-2 text-sm ${inputCls}`}
                />
              </div>
              {authError && (
                <p role="alert" className="text-xs font-medium text-[#ef4444]">
                  {authError}
                </p>
              )}
              <div className="flex items-center justify-between pt-1">
                <button
                  type="button"
                  onClick={() => setAuthMode(authMode === "login" ? "signup" : "login")}
                  className="text-xs font-medium text-[#3b82f6] hover:underline"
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
          <div
            role="alert"
            className={`flex items-center justify-between gap-2 rounded-lg border px-4 py-2.5 text-xs font-medium ${
              isDark
                ? "border-red-500/30 bg-red-950/40 text-red-300"
                : "border-[#fecaca] bg-[#fef2f2] text-[#b91c1c]"
            }`}
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              aria-label="Dismiss error"
              className="font-bold opacity-75 hover:opacity-100"
            >
              ✕
            </button>
          </div>
        )}

        {/* Scoreboard Card */}
        <section className={`relative overflow-hidden ${cardCls}`}>
          <p className="sr-only" aria-live="polite">
            {loading
              ? "Loading match scoreboard"
              : `${battingTeam} ${current?.runs ?? 0} for ${current?.wickets ?? 0} in ${current?.overs ?? "0.0"} overs`}
          </p>
          {/* Preloaded Dropmotion WebM Moment Overlays (bottom blank strap cropped, 0px layout shift) */}
          <div
            aria-hidden="true"
            className={`pointer-events-none absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-[#090d14]/80 px-3 backdrop-blur-[2px] transition-opacity duration-200 ${
              eventFlash && !failedVideos[eventFlash.kind] ? "opacity-100" : "opacity-0"
            }`}
          >
            {/* Cropped 16:9 viewport showing top 73% of animation (hides blank bottom stub) */}
            <div
              className="relative w-full max-w-[430px] overflow-hidden"
              style={{ aspectRatio: "16 / 6.55" }}
            >
              {(Object.entries(MOMENT_VIDEOS) as Array<[MomentKind, string]>).map(
                ([kind, src]) => (
                  <video
                    key={kind}
                    ref={(el) => {
                      videoRefs.current[kind] = el;
                    }}
                    src={src}
                    preload="auto"
                    muted
                    playsInline
                    onError={() =>
                      setFailedVideos((prev) => ({ ...prev, [kind]: true }))
                    }
                    className={`absolute left-0 top-0 block aspect-video w-full transition-opacity duration-150 ${
                      eventFlash?.kind === kind ? "opacity-100" : "opacity-0"
                    }`}
                  />
                )
              )}
            </div>

            {eventFlash && !failedVideos[eventFlash.kind] && (
              <div className="kb-slide-in flex max-w-[94%] items-center overflow-hidden rounded-full border border-white/15 bg-[#111827]/95 shadow-lg">
                <span
                  className={`ml-2.5 inline-block h-2 w-2 shrink-0 rounded-full ${
                    eventFlash.kind === "wicket"
                      ? "bg-[#ef4444]"
                      : eventFlash.kind === "six"
                      ? "bg-[#ec4899]"
                      : eventFlash.kind === "four"
                      ? "bg-[#38bdf8]"
                      : "bg-[#f59e0b]"
                  }`}
                />
                <span className="truncate px-2.5 py-1.5 text-xs font-bold text-white">
                  {eventFlash.player}
                </span>
                <span className="shrink-0 bg-[#064e3b] px-3 py-1.5 font-mono text-[11px] font-bold text-white">
                  {eventFlash.scoreLine}
                </span>
              </div>
            )}
          </div>

          <div className="p-4">
            {loading ? (
              <div className="animate-pulse space-y-3">
                <div className={`h-4 w-48 rounded ${isDark ? "bg-white/10" : "bg-[#e5e7eb]"}`} />
                <div className={`h-9 w-36 rounded ${isDark ? "bg-white/10" : "bg-[#e5e7eb]"}`} />
                <div className={`h-4 w-64 rounded ${isDark ? "bg-white/10" : "bg-[#e5e7eb]"}`} />
              </div>
            ) : (
              <>
                <div className={`relative flex h-7 items-center justify-between gap-2 text-xs ${mutedText}`}>
                  <span className={`hidden lg:inline truncate font-semibold ${secondaryText}`}>
                    {match?.title ?? "India vs Australia — T20 Live Demo"}
                  </span>
                  <span className="truncate font-semibold text-[#ef4444] lg:hidden">
                    {matchResultText
                      ? matchResultText
                      : currentInningsNum === 2 && inn1
                      ? `${battingTeam} need ${runsNeeded} in ${ballsRemaining}b${reqRunRate ? ` • RRR ${reqRunRate}` : ""}`
                      : `Innings ${currentInningsNum} of ${totalOvers} overs`}
                  </span>
                  <span
                    className={`shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-[11px] font-semibold ${
                      isDark ? "bg-white/10 text-slate-200" : "bg-[#f3f4f6] text-[#374151]"
                    }`}
                  >
                    {match?.status === "completed" ? (
                      <span className="mr-1 font-bold text-[#10b981]">FINAL •</span>
                    ) : wsStatus === "live" ? (
                      <span className="mr-1 font-bold text-[#ef4444]">LIVE •</span>
                    ) : null}
                    Inn {currentInningsNum} • {totalOvers} Ov
                  </span>

                  {/* Fallback Fixed-height Broadcast Event Strip (0px layout shift) */}
                  {eventFlash && failedVideos[eventFlash.kind] && (
                    <div
                      key={`flash-${scorePopKey}`}
                      className={`kb-event-reveal absolute inset-0 z-10 flex items-center gap-2 overflow-hidden rounded-md border px-2.5 ${
                        eventFlash.kind === "wicket"
                          ? isDark
                            ? "border-red-500/40 bg-[#2a1216]"
                            : "border-red-200 bg-red-50"
                          : eventFlash.kind === "six"
                          ? isDark
                            ? "border-emerald-500/40 bg-[#0d261e]"
                            : "border-emerald-200 bg-emerald-50"
                          : isDark
                          ? "border-sky-500/40 bg-[#0d2136]"
                          : "border-sky-200 bg-sky-50"
                      }`}
                    >
                      <span className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center">
                        <span
                          aria-hidden="true"
                          className={`kb-ripple absolute inset-0 rounded-full ${
                            eventFlash.kind === "wicket"
                              ? "bg-[#dc2626]"
                              : eventFlash.kind === "six"
                              ? "bg-[#009270]"
                              : "bg-[#0284c7]"
                          }`}
                        />
                        <span
                          className={`relative inline-flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10px] font-extrabold text-white ${
                            eventFlash.kind === "wicket"
                              ? "bg-[#dc2626]"
                              : eventFlash.kind === "six"
                              ? "bg-[#009270]"
                              : "bg-[#0284c7]"
                          }`}
                        >
                          {eventFlash.kind === "wicket" ? "W" : eventFlash.kind === "six" ? "6" : "4"}
                        </span>
                      </span>
                      <div className="flex min-w-0 flex-1 items-baseline gap-1.5 truncate">
                        <span
                          className={`text-[11px] font-extrabold uppercase tracking-wider ${
                            eventFlash.kind === "wicket"
                              ? isDark
                                ? "text-red-400"
                                : "text-red-700"
                              : eventFlash.kind === "six"
                              ? isDark
                                ? "text-emerald-400"
                                : "text-emerald-700"
                              : isDark
                              ? "text-sky-400"
                              : "text-sky-700"
                          }`}
                        >
                          {eventFlash.title}
                        </span>
                        <span className={`truncate text-xs font-medium ${secondaryText}`}>
                          {eventFlash.sub}
                        </span>
                      </div>
                      <div
                        aria-hidden="true"
                        className={`kb-bar-drain absolute bottom-0 left-0 h-[2px] w-full ${
                          eventFlash.kind === "wicket"
                            ? "bg-[#dc2626]"
                            : eventFlash.kind === "six"
                            ? "bg-[#009270]"
                            : "bg-[#0284c7]"
                        }`}
                      />
                    </div>
                  )}
                </div>

                {currentInningsNum === 2 && inn1 && (
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                    <span className={`font-semibold ${secondaryText}`}>
                      {teamA} {inn1.runs}/{inn1.wickets} ({inn1.overs})
                    </span>
                    <span
                      className={`hidden lg:inline font-semibold ${
                        matchResultText ? "text-[#10b981]" : "text-[#ef4444]"
                      }`}
                    >
                      •{" "}
                      {matchResultText ??
                        `${battingTeam} need ${runsNeeded} off ${ballsRemaining} balls${
                          reqRunRate ? ` (RRR ${reqRunRate})` : ""
                        }`}
                    </span>
                  </div>
                )}

                <div className="mt-2 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-baseline gap-2">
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
                  <div className="shrink-0 text-right">
                    <span className={`text-xs font-medium ${mutedText}`}>CRR </span>
                    <span className="font-mono text-sm font-bold tabular-nums">
                      {current?.runRate ?? "0.00"}
                    </span>
                  </div>
                </div>

                {/* Batter & Bowler Mini Table */}
                <div className={`mt-3 border-t pt-2.5 text-xs ${borderCol}`}>
                  <div className={`grid grid-cols-12 pb-1 text-[11px] font-semibold ${mutedText}`}>
                    <span className="col-span-6">Batter</span>
                    <span className="col-span-1 text-right">R</span>
                    <span className="col-span-1 text-right">B</span>
                    <span className="col-span-1 text-right">4s</span>
                    <span className="col-span-1 text-right">6s</span>
                    <span className="col-span-2 text-right">SR</span>
                  </div>
                  {scorecard?.striker ? (
                    <div className="grid grid-cols-12 items-center py-0.5">
                      <span
                        className={`col-span-6 truncate font-semibold ${
                          isDark ? "text-[#38bdf8]" : "text-[#0284c7]"
                        }`}
                      >
                        {scorecard.striker} *
                      </span>
                      <span className="col-span-1 text-right font-mono font-bold tabular-nums">
                        {strikerStats?.runs ?? 0}
                      </span>
                      <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                        {strikerStats?.balls ?? 0}
                      </span>
                      <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                        {strikerStats?.fours ?? 0}
                      </span>
                      <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                        {strikerStats?.sixes ?? 0}
                      </span>
                      <span className={`col-span-2 text-right font-mono tabular-nums ${secondaryText}`}>
                        {strikerStats?.strikeRate ?? "0.0"}
                      </span>
                    </div>
                  ) : (
                    <div className={`py-1 ${mutedText}`}>Waiting for next delivery...</div>
                  )}
                  {scorecard?.nonStriker && (
                    <div className="grid grid-cols-12 items-center py-0.5">
                      <span
                        className={`col-span-6 truncate font-medium ${
                          isDark ? "text-[#7dd3fc]" : "text-[#0369a1]"
                        }`}
                      >
                        {scorecard.nonStriker}
                      </span>
                      <span className="col-span-1 text-right font-mono font-bold tabular-nums">
                        {nonStrikerStats?.runs ?? 0}
                      </span>
                      <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                        {nonStrikerStats?.balls ?? 0}
                      </span>
                      <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                        {nonStrikerStats?.fours ?? 0}
                      </span>
                      <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                        {nonStrikerStats?.sixes ?? 0}
                      </span>
                      <span className={`col-span-2 text-right font-mono tabular-nums ${secondaryText}`}>
                        {nonStrikerStats?.strikeRate ?? "0.0"}
                      </span>
                    </div>
                  )}

                  <div
                    className={`mt-2 grid grid-cols-12 border-t pb-1 pt-2 text-[11px] font-semibold ${borderCol} ${mutedText}`}
                  >
                    <span className="col-span-6">Bowler</span>
                    <span className="col-span-1 text-right">O</span>
                    <span className="col-span-1 text-right">R</span>
                    <span className="col-span-2 text-right">W</span>
                    <span className="col-span-2 text-right">ECO</span>
                  </div>
                  {scorecard?.currentBowler && (
                    <div className="grid grid-cols-12 items-center py-0.5">
                      <span
                        className={`col-span-6 truncate font-semibold ${
                          isDark ? "text-[#38bdf8]" : "text-[#0284c7]"
                        }`}
                      >
                        {scorecard.currentBowler} *
                      </span>
                      <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                        {bowlerStats?.overs ?? "0.0"}
                      </span>
                      <span className={`col-span-1 text-right font-mono tabular-nums ${secondaryText}`}>
                        {bowlerStats?.runsConceded ?? 0}
                      </span>
                      <span className="col-span-2 text-right font-mono font-bold tabular-nums">
                        {bowlerStats?.wickets ?? 0}
                      </span>
                      <span className={`col-span-2 text-right font-mono tabular-nums ${secondaryText}`}>
                        {bowlerStats?.economy ?? "0.00"}
                      </span>
                    </div>
                  )}
                </div>

                {/* Recent Balls Strip */}
                <div className={`mt-3 flex items-center gap-2 border-t pt-2.5 ${borderCol}`}>
                  <span
                    className={`shrink-0 whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider ${mutedText}`}
                  >
                    Recent
                  </span>
                  <div
                    ref={recentScrollRef}
                    className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-1 py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                  >
                    {currentInningsRecentBalls.length === 0 ? (
                      <span className={`text-xs ${mutedText}`}>No balls bowled yet</span>
                    ) : (
                      currentInningsRecentBalls.map((b, idx) => {
                        const badge = getBallBadge(b, isDark);
                        const isLatest = idx === currentInningsRecentBalls.length - 1;
                        const hideOnNarrowMobile = idx < currentInningsRecentBalls.length - 6;
                        const prevBall = idx > 0 ? currentInningsRecentBalls[idx - 1] : null;
                        const showOverDivider =
                          prevBall !== null && prevBall.over_num !== b.over_num;
                        return (
                          <div
                            key={b.seq}
                            className={`${
                              hideOnNarrowMobile ? "hidden sm:inline-flex" : "inline-flex"
                            } shrink-0 items-center gap-1.5`}
                          >
                            {showOverDivider && (
                              <span
                                aria-hidden="true"
                                className={`text-xs font-light ${mutedText}`}
                              >
                                |
                              </span>
                            )}
                            <span
                              className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full font-mono text-[11px] ${
                                badge.cls
                              } ${
                                isLatest
                                  ? `kb-score-pop ring-2 ${
                                      isDark
                                        ? "ring-white/40 ring-offset-1 ring-offset-[#131822]"
                                        : "ring-[#2563eb]/40 ring-offset-1 ring-offset-white"
                                    }`
                                  : ""
                              }`}
                            >
                              {badge.label}
                            </span>
                          </div>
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
          <section
            aria-label="Innings highlights"
            className={`rounded-lg border p-3.5 text-xs ${
              isDark
                ? "border-emerald-500/30 bg-emerald-950/30 text-emerald-200"
                : "border-[#a7f3d0] bg-[#ecfdf5] text-[#064e3b]"
            }`}
          >
            <div
              className={`mb-1.5 flex items-center justify-between font-bold ${
                isDark ? "text-emerald-300" : "text-[#065f46]"
              }`}
            >
              <span>AI Innings {inningsSummary.innings} Highlights</span>
              <button
                type="button"
                onClick={() => setInningsSummary(null)}
                className="hover:underline"
              >
                Dismiss
              </button>
            </div>
            <ul className="list-disc space-y-1 pl-4">
              {inningsSummary.highlights.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          </section>
        )}

        {/* Admin Simulator Studio */}
        {user?.role === "admin" && (
          <section aria-label="Admin Simulator Studio" className={`p-3.5 ${cardCls}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-2 w-2 rounded-full bg-[#d97706]" />
                <h2 className="text-xs font-bold uppercase tracking-wider">
                  Admin Simulator
                </h2>
                {simStatus && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                      simStatus.paused || !simStatus.enabled
                        ? isDark
                          ? "bg-white/10 text-slate-300"
                          : "bg-slate-100 text-slate-600"
                        : "bg-[#10b981]/15 text-[#10b981]"
                    }`}
                  >
                    {!simStatus.enabled
                      ? "Auto Off"
                      : simStatus.paused
                      ? "Paused"
                      : `Auto ${(simStatus.intervalMs / 1000).toFixed(1).replace(/\.0$/, "")}s`}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5">
                {simStatus?.enabled && (
                  <button
                    type="button"
                    disabled={simulating}
                    onClick={() => handleSimulatorControl({ paused: !simStatus.paused })}
                    className={`rounded-md border px-2.5 py-1 text-[11px] font-bold transition active:scale-[0.97] disabled:opacity-50 ${
                      simStatus.paused
                        ? "border-[#10b981]/40 bg-[#10b981]/15 text-[#10b981]"
                        : "border-[#d97706]/40 bg-[#d97706]/15 text-[#d97706]"
                    }`}
                  >
                    {simStatus.paused ? "Resume Auto" : "Pause Auto"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSimOpen((v) => !v)}
                  className={`rounded-md border px-2.5 py-1 text-[11px] font-semibold ${borderCol} ${mutedText}`}
                >
                  {simOpen ? "Hide" : "Options"}
                </button>
              </div>
            </div>

            {simOpen && (
              <div className={`mt-3 space-y-2.5 border-t pt-3 ${borderCol}`}>
                {/* Quick Ball Outcomes */}
                <div>
                  <div className={`mb-1.5 text-[11px] font-semibold ${mutedText}`}>
                    Deliver Next Ball
                  </div>
                  <div className="grid grid-cols-6 gap-1.5 sm:grid-cols-10">
                    {(
                      [
                        { label: "0", opts: { runs_batter: 0 }, cls: "" },
                        { label: "1", opts: { runs_batter: 1 }, cls: "" },
                        { label: "2", opts: { runs_batter: 2 }, cls: "" },
                        { label: "3", opts: { runs_batter: 3 }, cls: "" },
                        {
                          label: "4",
                          opts: { runs_batter: 4 },
                          cls: "border-[#0284c7]/40 bg-[#0284c7]/15 text-[#38bdf8]",
                        },
                        {
                          label: "6",
                          opts: { runs_batter: 6 },
                          cls: "border-[#009270]/40 bg-[#009270]/15 text-[#10b981]",
                        },
                        {
                          label: "Wd",
                          opts: { extra_type: "wide" as const, runs_extras: 1 },
                          cls: "border-[#d97706]/40 bg-[#d97706]/15 text-[#f59e0b]",
                        },
                        {
                          label: "Nb",
                          opts: { extra_type: "no_ball" as const, runs_batter: 1, runs_extras: 1 },
                          cls: "border-[#d97706]/40 bg-[#d97706]/15 text-[#f59e0b]",
                        },
                        {
                          label: "Bye",
                          opts: { extra_type: "bye" as const, runs_extras: 1 },
                          cls: "",
                        },
                        {
                          label: "Rnd",
                          opts: undefined,
                          cls: "border-[#2563eb]/40 bg-[#2563eb]/15 text-[#3b82f6]",
                        },
                      ] as const
                    ).map((btn) => (
                      <button
                        key={btn.label}
                        type="button"
                        disabled={simulating}
                        onClick={() => handleSimulate(btn.opts)}
                        className={`min-h-[38px] rounded-md border text-xs font-bold transition active:scale-[0.96] disabled:opacity-40 ${
                          btn.cls ||
                          (isDark
                            ? "border-[#2d3748] bg-[#0b0e14] text-slate-200 hover:border-slate-500"
                            : "border-[#d1d5db] bg-[#f9fafb] text-[#111827] hover:bg-[#f3f4f6]")
                        }`}
                      >
                        {btn.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Wicket + Match Controls */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="sim-wicket-type" className="sr-only">
                      Wicket type
                    </label>
                    <select
                      id="sim-wicket-type"
                      value={wicketType}
                      onChange={(e) => setWicketType(e.target.value)}
                      className={`h-9 rounded-md border px-2 text-xs font-medium ${inputCls}`}
                    >
                      <option value="caught">Caught</option>
                      <option value="bowled">Bowled</option>
                      <option value="lbw">LBW</option>
                      <option value="run out">Run Out</option>
                      <option value="stumped">Stumped</option>
                    </select>
                    <button
                      type="button"
                      disabled={simulating}
                      onClick={() => handleSimulate({ is_wicket: true, wicket_type: wicketType })}
                      className="h-9 rounded-md bg-[#dc2626] px-3 text-xs font-bold text-white transition active:scale-[0.97] hover:bg-[#b91c1c] disabled:opacity-40"
                    >
                      + Wicket
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {simStatus?.enabled && (
                      <div className={`inline-flex rounded-md border p-0.5 ${borderCol}`}>
                        {[
                          { label: "1.5s", ms: 1500 },
                          { label: "3s", ms: 3000 },
                          { label: "5s", ms: 5000 },
                        ].map((sp) => (
                          <button
                            key={sp.ms}
                            type="button"
                            disabled={simulating}
                            onClick={() => handleSimulatorControl({ intervalMs: sp.ms })}
                            className={`rounded px-2 py-1 text-[11px] font-semibold transition ${
                              simStatus.intervalMs === sp.ms
                                ? "bg-[#2563eb] text-white"
                                : mutedText
                            }`}
                          >
                            {sp.label}
                          </button>
                        ))}
                      </div>
                    )}
                    <button
                      type="button"
                      disabled={simulating}
                      onClick={() => handleSimulatorControl({ action: "complete_over" })}
                      className={`h-8 rounded-md border px-2.5 text-[11px] font-semibold transition active:scale-[0.97] disabled:opacity-40 ${
                        isDark
                          ? "border-[#2d3748] bg-[#0b0e14] text-slate-200 hover:border-[#3b82f6]"
                          : "border-[#cbd5e1] bg-[#f8fafc] text-[#334155] hover:border-[#2563eb]"
                      }`}
                    >
                      Finish Over
                    </button>
                    <button
                      type="button"
                      disabled={simulating}
                      onClick={() => handleSimulatorControl({ action: "reset" })}
                      className={`h-8 rounded-md border px-2.5 text-[11px] font-semibold transition active:scale-[0.97] disabled:opacity-40 ${
                        isDark
                          ? "border-red-500/30 bg-red-950/30 text-red-300 hover:bg-red-950/50"
                          : "border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                      }`}
                    >
                      Reset Match
                    </button>
                  </div>
                </div>
              </div>
            )}
          </section>
        )}

        {/* Responsive 2-column grid on desktop (lg:), single column on mobile */}
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
          {/* Left Column (7/12): Live Feed, Match Analytics, or Recent Matches */}
          <div
            id={`panel-${leftTab}`}
            role="tabpanel"
            aria-labelledby={`mobile-tab-${leftTab}`}
            className={`${
              activeTab === "live" || activeTab === "stats" || activeTab === "recent"
                ? "flex"
                : "hidden"
            } flex-col gap-3 lg:col-span-7 lg:flex`}
          >
            {/* Desktop Main View Switcher */}
            <div
              role="tablist"
              aria-label="Match centre view"
              className={`hidden lg:grid lg:grid-cols-3 p-1 ${cardCls}`}
            >
              {(
                [
                  ["live", "Ball by ball"],
                  ["stats", "Analytics"],
                  [
                    "recent",
                    recentMatches.length > 0 ? `Recent (${recentMatches.length})` : "Recent",
                  ],
                ] as const
              ).map(([key, label]) => {
                const selected = leftTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    onKeyDown={(e) => handleTabKeyDown(e, ["live", "stats", "recent"], key)}
                    onClick={() => selectTab(key)}
                    className={`rounded-md py-2 text-xs font-bold transition active:scale-[0.98] ${
                      selected
                        ? "bg-[#009270] text-white"
                        : `${mutedText} hover:opacity-80`
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {leftTab === "stats" ? (
              <MatchAnalytics
                match={match}
                scorecard={scorecard}
                balls={balls}
                inningsSummary={inningsSummary}
                isDark={isDark}
              />
            ) : leftTab === "recent" ? (
              <RecentMatchesCard recentMatches={recentMatches} isDark={isDark} />
            ) : (
            <section className={`p-4 ${cardCls}`}>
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
                    aria-hidden="true"
                  >
                    <line x1="4" y1="9" x2="4" y2="15" />
                    <line x1="9" y1="5" x2="9" y2="19" />
                    <line x1="14" y1="8" x2="14" y2="16" />
                    <line x1="19" y1="4" x2="19" y2="20" />
                  </svg>
                  <h2 className="truncate text-sm font-bold">Ball by ball</h2>
                </div>
                <div className="flex shrink-0 items-center gap-2.5 whitespace-nowrap">
                  <button
                    type="button"
                    disabled={catchUpLoading}
                    onClick={handleCatchMeUp}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#10b981] hover:underline disabled:opacity-50"
                  >
                    <span>{catchUpLoading ? "Loading..." : "Catch me up"}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowScoreTable((v) => !v)}
                    className="text-xs font-semibold text-[#3b82f6] hover:underline"
                  >
                    {showScoreTable ? "Hide Card" : "Full Card"}
                  </button>
                  <span className={`font-mono text-xs ${mutedText}`}>#{lastSeqRef.current}</span>
                </div>
              </div>

              {/* Action Strip: Filter + Listen Toggle */}
              <div className={`mb-3 flex flex-wrap items-center justify-between gap-2 border-b pb-2.5 ${borderCol}`}>
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      ["all", "All balls"],
                      ["boundaries", "4s & 6s"],
                      ["wickets", "Wickets"],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      onClick={() => setBallFilter(key)}
                      className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                        ballFilter === key
                          ? isDark
                            ? "border-[#10b981]/50 bg-[#10b981]/15 text-[#10b981]"
                            : "border-[#009270]/40 bg-[#ecfdf5] text-[#009270]"
                          : `${borderCol} ${mutedText} hover:opacity-80`
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={toggleAudioCommentary}
                  aria-pressed={audioCommentary}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                    audioCommentary
                      ? "border-[#2563eb] bg-[#2563eb]/15 text-[#3b82f6]"
                      : `${borderCol} ${mutedText}`
                  }`}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 18v-6a9 9 0 0 1 18 0v6" />
                    <path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z" />
                  </svg>
                  <span>{audioCommentary ? "Listening" : "Listen"}</span>
                </button>
              </div>

              {catchUpText && (
                <div className={`kb-slide-in mb-3 flex items-start justify-between gap-2 rounded-md border p-2.5 text-xs ${subSurface}`}>
                  <div className="space-y-0.5">
                    <div className="text-[11px] font-bold uppercase tracking-wider text-[#10b981]">
                      AI Catch-Up
                    </div>
                    <p className="leading-relaxed">{catchUpText}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCatchUpText(null)}
                    aria-label="Dismiss catch-up"
                    className={`shrink-0 text-xs font-bold ${mutedText} hover:opacity-80`}
                  >
                    ✕
                  </button>
                </div>
              )}

              {showScoreTable && activeScorecardInnings && (
                <div className={`mb-4 space-y-3 rounded-md border p-3 text-xs ${subSurface}`}>
                  {(scorecard?.innings?.length ?? 0) > 1 && (
                    <div className="flex gap-1.5 pb-1">
                      {scorecard!.innings.map((inn, idx) => (
                        <button
                          key={inn.innings}
                          type="button"
                          onClick={() => setScorecardInningsIdx(idx)}
                          className={`rounded px-2.5 py-1 text-xs font-semibold ${
                            scorecardInningsIdx === idx
                              ? "bg-[#2563eb] text-white"
                              : isDark
                              ? "bg-white/10 text-slate-300"
                              : "bg-slate-200 text-slate-700"
                          }`}
                        >
                          {inn.innings === 1 ? teamA : teamB} ({inn.runs}/{inn.wickets})
                        </button>
                      ))}
                    </div>
                  )}
                  <div>
                    <div className={`mb-1.5 font-bold ${secondaryText}`}>Batting</div>
                    <div className="space-y-1">
                      {(activeScorecardInnings.batters ?? []).map((bat) => (
                        <div key={bat.name} className="flex justify-between">
                          <span>
                            {bat.name} {bat.out ? `(${bat.wicketType ?? "out"})` : "*"}
                          </span>
                          <span className={`font-mono ${mutedText}`}>
                            {bat.runs} ({bat.balls}) • SR {bat.strikeRate}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className={`border-t pt-2 ${borderCol}`}>
                    <div className={`mb-1.5 font-bold ${secondaryText}`}>Bowling</div>
                    <div className="space-y-1">
                      {(activeScorecardInnings.bowlers ?? []).map((bowl) => (
                        <div key={bowl.name} className="flex justify-between">
                          <span>{bowl.name}</span>
                          <span className={`font-mono ${mutedText}`}>
                            {bowl.overs} ov • {bowl.wickets}/{bowl.runsConceded} • Econ {bowl.economy}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {(() => {
                const filteredBalls = balls.filter((b) => {
                  if (ballFilter === "boundaries") return b.runs_batter === 4 || b.runs_batter === 6;
                  if (ballFilter === "wickets") return b.is_wicket;
                  return true;
                });

                if (balls.length === 0) {
                  return (
                    <p className={`py-8 text-center text-sm ${mutedText}`}>
                      Waiting for the next delivery...
                    </p>
                  );
                }

                if (filteredBalls.length === 0) {
                  return (
                    <p className={`py-8 text-center text-xs ${mutedText}`}>
                      No {ballFilter === "wickets" ? "wickets" : "boundaries"} recorded in recent feed yet.
                    </p>
                  );
                }

                return (
                  <ul className={`divide-y ${divideCol}`}>
                    {filteredBalls.map((b, idx) => {
                      const badge = getBallBadge(b, isDark);
                      const prevBall = idx > 0 ? filteredBalls[idx - 1] : null;
                      const showInningsHeader = idx === 0 || (prevBall && prevBall.innings !== b.innings);
                      const innTeamName = b.innings === 2 ? teamB : teamA;
                      return (
                        <li key={b.seq} className={idx === 0 ? "kb-slide-in" : ""}>
                          {showInningsHeader && (
                            <div
                              className={`mb-1 rounded px-2.5 py-1 text-[11px] font-bold tracking-wide ${
                                isDark
                                  ? "bg-white/5 text-slate-300"
                                  : "bg-[#f1f5f9] text-[#334155]"
                              }`}
                            >
                              {innTeamName} innings (Inn {b.innings})
                            </div>
                          )}
                          <div className="flex items-start gap-3 py-2.5">
                            <div className="flex w-16 shrink-0 items-center justify-between gap-1.5 pt-0.5">
                              <span className={`font-mono text-xs font-semibold tabular-nums ${mutedText}`}>
                                {b.over_num - 1}.{b.ball_in_over}
                              </span>
                              <span
                                className={`inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full font-mono text-xs ${badge.cls}`}
                              >
                                {badge.label}
                              </span>
                            </div>
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2 text-xs">
                                <span className="truncate font-bold">
                                  {b.bowler} to {b.batsman}
                                </span>
                                <span className={`shrink-0 font-mono text-[10px] ${mutedText}`}>
                                  #{b.seq}
                                </span>
                              </div>
                              <p className={`mt-0.5 text-sm leading-snug ${secondaryText}`}>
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
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                );
              })()}
            </section>
            )}
          </div>

          {/* Right Column (5/12): Predict / Chat / Ask AI */}
          <div
            className={`${
              activeTab === "live" || activeTab === "stats" || activeTab === "recent"
                ? "hidden lg:flex"
                : "flex"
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
                const selected = sideTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`panel-${key}`}
                    onKeyDown={(e) => handleTabKeyDown(e, ["predict", "chat", "ask"], key)}
                    onClick={() => selectTab(key)}
                    className={`rounded-md py-2 text-xs font-bold transition active:scale-[0.98] ${
                      selected
                        ? "bg-[#2563eb] text-white"
                        : `${mutedText} hover:opacity-80`
                    }`}
                  >
                    <span className="inline-flex items-center justify-center gap-1">
                      {label}
                      {key === "chat" && unreadChat > 0 && (
                        <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#10b981] px-1 text-[10px] font-bold text-white">
                          {unreadChat}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </nav>

            {/* Predict & Leaderboard */}
            {sideTab === "predict" && (
              <div
                id="panel-predict"
                role="tabpanel"
                className="flex flex-col gap-3"
              >
                <section className={`p-4 ${cardCls}`}>
                  <div className="mb-2 flex items-center justify-between">
                    <h2 className="text-sm font-bold">
                      {canPredict
                        ? `Predict Inn ${predictInnings}, Over ${predictOver}`
                        : "Predictions"}
                    </h2>
                    <span className={`text-xs font-medium ${mutedText}`}>10 pts / 3 pts</span>
                  </div>

                  {!canPredict ? (
                    <p className={`text-xs ${mutedText}`}>
                      {match?.status === "completed"
                        ? "Match complete — new demo match starts shortly."
                        : "Final over underway — new match opens shortly."}
                    </p>
                  ) : (
                    <div className="grid grid-cols-3 gap-2 pt-1">
                      {(["0-5", "6-10", "11+"] as const).map((bucket) => (
                        <button
                          key={bucket}
                          type="button"
                          disabled={predLoading || alreadyPredictedNext}
                          onClick={() => handlePredict(bucket)}
                          className={`min-h-[44px] rounded-md border py-2.5 text-sm font-bold transition active:scale-[0.97] disabled:opacity-40 ${
                            isDark
                              ? "border-[#2d3748] bg-[#0b0e14] text-[#f8fafc] hover:border-[#10b981] hover:bg-emerald-950/40 hover:text-[#10b981]"
                              : "border-[#d1d5db] bg-[#f9fafb] text-[#111827] hover:border-[#009270] hover:bg-[#ecfdf5] hover:text-[#009270]"
                          }`}
                        >
                          {bucket} runs
                        </button>
                      ))}
                    </div>
                  )}

                  {!user && canPredict && (
                    <div
                      className={`mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${subSurface}`}
                    >
                      <span className={mutedText}>Sign in or create an account to predict</span>
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openAuthDrawer("signup")}
                          className={`rounded border px-2.5 py-1 font-semibold ${borderCol}`}
                        >
                          Sign Up
                        </button>
                        <button
                          type="button"
                          onClick={() => openAuthDrawer("login")}
                          className="rounded bg-[#2563eb] px-2.5 py-1 font-bold text-white hover:bg-[#1d4ed8]"
                        >
                          Sign In
                        </button>
                      </div>
                    </div>
                  )}

                  {predFeedback && (
                    <p
                      role="status"
                      className={`mt-2.5 text-xs font-semibold ${
                        predFeedback.isError ? "text-[#ef4444]" : "text-[#10b981]"
                      }`}
                    >
                      {predFeedback.text}
                    </p>
                  )}

                  {myPredictions.length > 0 && (
                    <div className={`mt-4 border-t pt-3 ${borderCol}`}>
                      <div className={`mb-2 text-xs font-bold ${secondaryText}`}>Your Predictions</div>
                      <div className="space-y-1.5 text-xs">
                        {myPredictions.slice(0, 6).map((p) => (
                          <div key={p.id} className="flex justify-between">
                            <span>
                              Inn {p.innings}, Over {p.over} → <strong>{p.bucket}</strong>
                            </span>
                            <span
                              className={
                                p.points_awarded === null
                                  ? mutedText
                                  : p.points_awarded > 0
                                  ? "font-bold text-[#10b981]"
                                  : mutedText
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
                    <p className={`text-xs ${mutedText}`}>No predictions scored yet.</p>
                  ) : (
                    <ul className={`divide-y text-sm ${divideCol}`}>
                      {leaderboard.map((row, idx) => (
                        <li key={row.user_id} className="flex items-center justify-between py-2">
                          <div className="flex items-center gap-2.5">
                            <span className={`w-5 font-mono text-xs ${mutedText}`}>#{idx + 1}</span>
                            <span className="font-semibold">{row.name}</span>
                          </div>
                          <span className="font-mono text-xs font-bold text-[#10b981]">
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
            {sideTab === "chat" && (
              <section id="panel-chat" role="tabpanel" className={`flex flex-col gap-2.5 p-3.5 ${cardCls}`}>
                <div className="flex items-center justify-between gap-2">
                  <h2 className="text-sm font-bold">Fan Chat</h2>
                  <div className="flex items-center gap-2">
                    <span className={`text-[11px] ${mutedText}`}>5 msgs / 10s</span>
                    {user?.role === "admin" && chatMessages.length > 0 && (
                      <button
                        type="button"
                        disabled={simulating}
                        onClick={() => handleSimulatorControl({ action: "clear_chat" })}
                        className={`rounded border px-2 py-0.5 text-[10px] font-semibold transition ${
                          isDark
                            ? "border-red-500/30 bg-red-950/30 text-red-300 hover:bg-red-950/50"
                            : "border-red-200 bg-red-50 text-red-700 hover:bg-red-100"
                        }`}
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                {/* Live Chat Stream + IG Live Floating Emoji Overlay */}
                <div className="relative">
                  <div
                    ref={chatListRef}
                    className={`flex h-[290px] sm:h-[340px] flex-col gap-1.5 overflow-y-auto rounded-lg px-2.5 py-2 ${
                      isDark ? "bg-[#0b0e14]" : "bg-[#f8fafc]"
                    }`}
                  >
                    {chatMessages.length === 0 ? (
                      <div className="my-auto py-6 text-center">
                        <p className={`text-xs font-semibold ${secondaryText}`}>
                          Live chat is open
                        </p>
                        <p className={`mt-0.5 text-[11px] ${mutedText}`}>
                          Say hello or tap ❤️ / 🎉 next to Send
                        </p>
                      </div>
                    ) : (
                      chatMessages.map((m) => {
                        const isMine = user?.id === m.user_id;
                        const initial = (m.user_name?.trim()[0] ?? "F").toUpperCase();
                        const timeLabel = m.created_at
                          ? new Date(m.created_at).toLocaleTimeString([], {
                              hour: "2-digit",
                              minute: "2-digit",
                            })
                          : "";
                        return (
                          <div
                            key={m.id}
                            className={`kb-slide-in flex items-start gap-2 ${
                              isMine ? "justify-end" : "justify-start"
                            }`}
                          >
                            {!isMine && (
                              <span
                                aria-hidden="true"
                                className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[10px] font-bold ${
                                  isDark
                                    ? "bg-[#1e293b] text-[#38bdf8]"
                                    : "bg-[#e0f2fe] text-[#0369a1]"
                                }`}
                              >
                                {initial}
                              </span>
                            )}
                            <div
                              className={`max-w-[85%] rounded-xl px-2.5 py-1.5 text-xs ${
                                isMine
                                  ? "bg-[#009270] text-white"
                                  : isDark
                                  ? "bg-[#172030] text-[#f1f5f9]"
                                  : "bg-white text-[#0f172a] shadow-2xs"
                              }`}
                            >
                              <div className="flex items-baseline gap-1.5">
                                <span
                                  className={`text-[10px] font-bold ${
                                    isMine
                                      ? "text-white/85"
                                      : isDark
                                      ? "text-[#38bdf8]"
                                      : "text-[#0284c7]"
                                  }`}
                                >
                                  {isMine ? "You" : m.user_name}
                                </span>
                                {timeLabel && (
                                  <span
                                    className={`text-[9px] tabular-nums ${
                                      isMine ? "text-white/70" : mutedText
                                    }`}
                                  >
                                    {timeLabel}
                                  </span>
                                )}
                              </div>
                              <p className="break-words leading-snug">{m.text}</p>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>

                  {/* IG Live Floating Emojis Overlay */}
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 z-10 overflow-hidden rounded-lg"
                  >
                    {floatingReactions.map((r) => (
                      <span
                        key={r.id}
                        style={{
                          right: `${16 + r.offset}px`,
                          animationDelay: `${r.delayMs}ms`,
                        }}
                        className={`${
                          r.dir === "l" ? "kb-ig-float-l" : "kb-ig-float-r"
                        } absolute bottom-1 select-none text-lg leading-none`}
                      >
                        {r.emoji}
                      </span>
                    ))}
                  </div>
                </div>

                {chatError && (
                  <p role="alert" className="text-xs font-medium text-[#ef4444]">
                    {chatError}
                  </p>
                )}

                {!user ? (
                  <div className="flex items-center gap-1.5">
                    <div
                      className={`flex flex-1 items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${subSurface}`}
                    >
                      <span className={`truncate ${mutedText}`}>Join chat with your name</span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openAuthDrawer("signup")}
                          className={`rounded-md border px-2 py-1 text-[11px] font-semibold ${borderCol}`}
                        >
                          Sign Up
                        </button>
                        <button
                          type="button"
                          onClick={() => openAuthDrawer("login")}
                          className="rounded-md bg-[#2563eb] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#1d4ed8]"
                        >
                          Sign In
                        </button>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleReactionTap("heart")}
                      aria-label="Send Heart reaction"
                      title="Heart"
                      className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border text-base transition active:scale-90 ${
                        isDark
                          ? "border-[#2d3748] bg-[#0b0e14] hover:border-[#ef4444]"
                          : "border-[#cbd5e1] bg-white hover:border-[#fb7185]"
                      }`}
                    >
                      ❤️
                    </button>
                    <button
                      type="button"
                      onClick={() => handleReactionTap("confetti")}
                      aria-label="Send Confetti reaction"
                      title="Confetti"
                      className={`inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md border text-base transition active:scale-90 ${
                        isDark
                          ? "border-[#2d3748] bg-[#0b0e14] hover:border-[#38bdf8]"
                          : "border-[#cbd5e1] bg-white hover:border-[#38bdf8]"
                      }`}
                    >
                      🎉
                    </button>
                  </div>
                ) : (
                  <form onSubmit={handleSendChat} className="flex items-center gap-1.5">
                    <div className="relative min-w-0 flex-1">
                      <label htmlFor="chat-input" className="sr-only">
                        Chat message
                      </label>
                      <input
                        id="chat-input"
                        type="text"
                        placeholder="Message fans..."
                        value={chatInput}
                        onChange={(e) => setChatInput(e.target.value)}
                        maxLength={300}
                        className={`min-h-[42px] w-full px-3 py-2 text-sm ${
                          chatInput.length > 0 ? "pr-12" : ""
                        } ${inputCls}`}
                      />
                      {chatInput.length > 0 && (
                        <span
                          className={`pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[10px] tabular-nums ${mutedText}`}
                        >
                          {chatInput.length}/300
                        </span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => handleReactionTap("heart")}
                      aria-label="Send Heart reaction"
                      title="Heart"
                      className={`inline-flex h-[42px] w-10 shrink-0 items-center justify-center rounded-md border text-base transition active:scale-90 ${
                        isDark
                          ? "border-[#2d3748] bg-[#0b0e14] hover:border-[#ef4444]"
                          : "border-[#cbd5e1] bg-white hover:border-[#fb7185]"
                      }`}
                    >
                      ❤️
                    </button>
                    <button
                      type="button"
                      onClick={() => handleReactionTap("confetti")}
                      aria-label="Send Confetti reaction"
                      title="Confetti"
                      className={`inline-flex h-[42px] w-10 shrink-0 items-center justify-center rounded-md border text-base transition active:scale-90 ${
                        isDark
                          ? "border-[#2d3748] bg-[#0b0e14] hover:border-[#38bdf8]"
                          : "border-[#cbd5e1] bg-white hover:border-[#38bdf8]"
                      }`}
                    >
                      🎉
                    </button>
                    <button
                      type="submit"
                      disabled={chatSending || !chatInput.trim()}
                      className="min-h-[42px] shrink-0 rounded-md bg-[#2563eb] px-3.5 py-2 text-xs font-bold text-white transition active:scale-[0.97] hover:bg-[#1d4ed8] disabled:opacity-50"
                    >
                      {chatSending ? "..." : "Send"}
                    </button>
                  </form>
                )}
              </section>
            )}

            {/* Ask the Match */}
            {sideTab === "ask" && (
              <section id="panel-ask" role="tabpanel" className={`flex flex-col gap-3 p-4 ${cardCls}`}>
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
                      className={`rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                        isDark
                          ? "border-[#2d3748] bg-[#0b0e14] text-slate-300 hover:border-[#10b981] hover:text-[#10b981]"
                          : "border-[#d1d5db] bg-[#f9fafb] text-[#374151] hover:border-[#009270] hover:text-[#009270]"
                      }`}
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
                  className="flex items-center gap-2"
                >
                  <label htmlFor="ask-input" className="sr-only">
                    Ask a question about the match
                  </label>
                  <input
                    id="ask-input"
                    type="text"
                    placeholder="Ask a question..."
                    value={askInput}
                    onChange={(e) => setAskInput(e.target.value)}
                    maxLength={300}
                    className={`min-h-[44px] min-w-0 flex-1 px-3 py-2 text-sm ${inputCls}`}
                  />
                  <button
                    type="button"
                    onClick={handleVoiceAsk}
                    title={listening ? "Stop listening" : "Voice Ask"}
                    aria-label={listening ? "Stop listening" : "Voice Ask"}
                    className={`inline-flex h-[44px] w-11 shrink-0 items-center justify-center rounded-md border transition ${
                      listening
                        ? "animate-pulse border-[#dc2626] bg-[#dc2626]/15 text-[#ef4444]"
                        : `${borderCol} ${mutedText} hover:border-[#2563eb]`
                    }`}
                  >
                    {listening ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                  </button>
                  <button
                    type="submit"
                    disabled={askLoading}
                    className="min-h-[44px] shrink-0 rounded-md bg-[#2563eb] px-3.5 sm:px-4 py-2 text-xs font-bold text-white hover:bg-[#1d4ed8] disabled:opacity-50"
                  >
                    {askLoading ? "..." : "Ask"}
                  </button>
                </form>

                {askHistory.length === 0 ? (
                  <p className={`py-4 text-center text-xs ${mutedText}`}>
                    Ask about batters, bowlers, run rates, or test a refusal question like &ldquo;Who won the toss?&rdquo;
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {askHistory.map((item, idx) => (
                      <div key={idx} className={`space-y-1 rounded-md border p-3 text-xs ${subSurface}`}>
                        <div className={`font-semibold ${mutedText}`}>Q: {item.q}</div>
                        <div className="text-sm">{item.a}</div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
      </main>

      {/* Mobile Fixed Bottom Navigation Bar */}
      <nav
        role="tablist"
        aria-label="Mobile match navigation"
        className={`fixed bottom-0 inset-x-0 z-30 grid grid-cols-6 border-t backdrop-blur-md lg:hidden ${
          isDark
            ? "border-[#232b3b] bg-[#131822]/95 text-slate-300"
            : "border-[#e2e8f0] bg-white/95 text-[#475569]"
        }`}
      >
        {(
          [
            {
              key: "live" as const,
              label: "Feed",
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
              ),
            },
            {
              key: "stats" as const,
              label: "Stats",
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <line x1="18" y1="20" x2="18" y2="10" />
                  <line x1="12" y1="20" x2="12" y2="4" />
                  <line x1="6" y1="20" x2="6" y2="14" />
                </svg>
              ),
            },
            {
              key: "recent" as const,
              label: "Recent",
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <polyline points="12 6 12 12 16 14" />
                </svg>
              ),
            },
            {
              key: "predict" as const,
              label: "Predict",
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <circle cx="12" cy="12" r="6" />
                  <circle cx="12" cy="12" r="2" />
                </svg>
              ),
            },
            {
              key: "chat" as const,
              label: "Chat",
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              ),
            },
            {
              key: "ask" as const,
              label: "Ask AI",
              icon: (
                <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" y1="19" x2="12" y2="22" />
                </svg>
              ),
            },
          ] as const
        ).map((tab) => {
          const isSelected = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              id={`mobile-tab-${tab.key}`}
              aria-selected={isSelected}
              aria-controls={`panel-${tab.key}`}
              onKeyDown={(e) =>
                handleTabKeyDown(
                  e,
                  ["live", "stats", "recent", "predict", "chat", "ask"],
                  tab.key
                )
              }
              onClick={() => selectTab(tab.key)}
              className={`relative flex flex-col items-center justify-center gap-0.5 py-2 text-[10px] font-semibold transition active:scale-95 ${
                isSelected
                  ? isDark
                    ? "text-[#10b981]"
                    : "text-[#2563eb]"
                  : mutedText
              }`}
            >
              <span className="relative">
                {tab.icon}
                {tab.key === "chat" && unreadChat > 0 && (
                  <span className="absolute -right-2.5 -top-1 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#10b981] px-1 text-[9px] font-bold text-white">
                    {unreadChat}
                  </span>
                )}
                {tab.key === "recent" && recentMatches.length > 0 && (
                  <span className="absolute -right-2.5 -top-1 inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-[#2563eb] px-1 text-[9px] font-bold text-white">
                    {recentMatches.length}
                  </span>
                )}
              </span>
              <span>{tab.label}</span>
            </button>
          );
        })}
      </nav>
    </div>
  );
}
