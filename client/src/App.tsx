import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from "react";
import {
  Activity,
  ArrowUpRight,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  CircleHelp,
  Clock3,
  Flame,
  Globe,
  LogOut,
  Menu,
  MessageCircle,
  Mic,
  Radio,
  Send,
  Shield,
  Sparkles,
  Target,
  Trophy,
  TrendingUp,
  Users,
  Wifi,
  WifiOff,
  X,
  Zap
} from "lucide-react";
import { ApiError, api, clearSession, getWebSocketUrl, readSession, saveSession } from "./api";
import type { BallEvent, ChatMessage, Fan, LeaderboardEntry, Match, PredictionBucket } from "./types";

const MATCH_ID = new URLSearchParams(window.location.search).get("match") || "demo";
const CACHE_KEY = `krikbuzz:match:${MATCH_ID}`;
const BUCKETS: PredictionBucket[] = ["0-5", "6-10", "11+"];
const EMPTY_MATCH: Match = {
  matchId: MATCH_ID,
  status: "live",
  homeTeam: "India",
  awayTeam: "Pakistan",
  battingTeam: "India",
  innings: 1,
  runs: 0,
  wickets: 0,
  legalBalls: 0,
  overs: "0.0",
  runRate: 0,
  seq: 0
};

interface CachedMatch {
  match: Match;
  balls: BallEvent[];
}

interface IncomingCommentary {
  type: "commentary";
  matchId: string;
  seq: number;
  commentary: string;
}

interface IncomingChat {
  type: "chat";
  matchId: string;
  message: ChatMessage;
}

interface IncomingLeaderboard {
  type: "leaderboard";
  matchId: string;
  leaderboard: LeaderboardEntry[];
}

interface IncomingSummary {
  type: "innings-summary";
  matchId: string;
  innings: number;
  highlights: string[];
}

type IncomingMessage = BallEvent | IncomingCommentary | IncomingChat | IncomingLeaderboard | IncomingSummary;

interface SpeechResultLike {
  results: ArrayLike<ArrayLike<{ transcript: string }>>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  onresult: ((event: SpeechResultLike) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

interface BrowserWithSpeech extends Window {
  SpeechRecognition?: new () => SpeechRecognitionLike;
  webkitSpeechRecognition?: new () => SpeechRecognitionLike;
}

function readCache(): CachedMatch {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return { match: EMPTY_MATCH, balls: [] };
    const cached = JSON.parse(raw) as CachedMatch;
    return {
      match: { ...EMPTY_MATCH, ...cached.match },
      balls: Array.isArray(cached.balls) ? cached.balls.slice(-120) : []
    };
  } catch (error) {
    console.error("Could not restore the offline scorecard:", error);
    return { match: EMPTY_MATCH, balls: [] };
  }
}

function predictionOver(legalBalls: number): number {
  if (legalBalls === 0) return 0;
  const completedOvers = Math.floor(legalBalls / 6);
  return legalBalls % 6 === 0 ? completedOvers : completedOvers + 1;
}

function updateMatchFromBall(match: Match, ball: BallEvent): Match {
  const runRate = ball.score.legalBalls
    ? Number((ball.score.runs / (ball.score.legalBalls / 6)).toFixed(2))
    : 0;
  return {
    ...match,
    matchId: ball.matchId,
    innings: ball.innings,
    runs: ball.score.runs,
    wickets: ball.score.wickets,
    overs: ball.score.overs,
    legalBalls: ball.score.legalBalls,
    target: ball.score.target,
    seq: ball.seq,
    battingTeam: ball.innings === 1 ? match.homeTeam : match.awayTeam,
    runRate
  };
}

function labelBall(ball: BallEvent): string {
  if (ball.wicket) return "W";
  if (ball.extrasType === "wide") return "Wd";
  if (ball.extrasType === "no-ball") return "Nb";
  return String(ball.total);
}

function countryCode(team: string): string {
  return team === "India" ? "IND" : team === "Pakistan" ? "PAK" : team.slice(0, 3).toUpperCase();
}

function formatTime(date: string): string {
  return new Intl.DateTimeFormat("en-IN", { hour: "2-digit", minute: "2-digit" }).format(new Date(date));
}

function App(): ReactElement {
  const cached = useMemo(readCache, []);
  const [match, setMatch] = useState<Match>(cached.match);
  const [balls, setBalls] = useState<BallEvent[]>(cached.balls);
  const [connection, setConnection] = useState<"connecting" | "live" | "offline">("connecting");
  const [viewerCount, setViewerCount] = useState(0);
  const [online, setOnline] = useState(navigator.onLine);
  const [auth, setAuth] = useState(() => readSession());
  const [authOpen, setAuthOpen] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState("");
  const [authMode, setAuthMode] = useState<"login" | "signup">("login");
  const [menuOpen, setMenuOpen] = useState(false);
  const [prediction, setPrediction] = useState<PredictionBucket | null>(null);
  const [predictionError, setPredictionError] = useState("");
  const [predictionBusy, setPredictionBusy] = useState(false);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [chatText, setChatText] = useState("");
  const [chatError, setChatError] = useState("");
  const [chatBusy, setChatBusy] = useState(false);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState("");
  const [answerBusy, setAnswerBusy] = useState(false);
  const [answerError, setAnswerError] = useState("");
  const [voiceListening, setVoiceListening] = useState(false);
  const [pushEnabled, setPushEnabled] = useState(false);
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState("");
  const [inningsSummary, setInningsSummary] = useState<IncomingSummary | null>(null);
  const [copied, setCopied] = useState(false);
  const lastSeqRef = useRef(cached.balls.at(-1)?.seq ?? cached.match.seq);
  const voiceRef = useRef<SpeechRecognitionLike | null>(null);

  const requireSignIn = useCallback((): boolean => {
    if (auth.token && auth.user) return true;
    setAuthOpen(true);
    setAuthError("Sign in to join the match conversation and predictions.");
    return false;
  }, [auth.token, auth.user]);

  const appendBall = useCallback((ball: BallEvent): void => {
    if (ball.seq <= lastSeqRef.current) return;
    lastSeqRef.current = ball.seq;
    setBalls((current) => [...current.filter((item) => item.seq !== ball.seq), ball].slice(-120));
    setMatch((current) => updateMatchFromBall(current, ball));
    if (ball.wicket && "Notification" in window && Notification.permission === "granted") {
      new Notification("Wicket! · Krikbuzz Live", {
        body: `${ball.batter} is out — ${ball.score.runs}/${ball.score.wickets}`,
        icon: "/icon.svg"
      });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const loadMatch = async (): Promise<void> => {
      try {
        const [liveMatch, liveBalls, history] = await Promise.all([
          api<Match>(`/api/matches/${encodeURIComponent(MATCH_ID)}`),
          api<{ balls: BallEvent[] }>(`/api/matches/${encodeURIComponent(MATCH_ID)}/balls?since=${Math.max(0, lastSeqRef.current - 120)}`),
          api<{ messages: ChatMessage[] }>(`/api/matches/${encodeURIComponent(MATCH_ID)}/chat`)
        ]);
        if (controller.signal.aborted) return;
        const restoredBalls = liveBalls.balls.slice(-120);
        const latestBall = restoredBalls.at(-1);
        const loadedSequence = Math.max(latestBall?.seq ?? 0, liveMatch.seq);
        const loadedMatch = latestBall && latestBall.seq > liveMatch.seq
          ? updateMatchFromBall(liveMatch, latestBall)
          : liveMatch;
        setMatch((current) => current.seq > loadedSequence ? current : loadedMatch);
        setBalls((current) => {
          const bySequence = new Map<number, BallEvent>();
          for (const ball of restoredBalls) bySequence.set(ball.seq, ball);
          for (const ball of current) bySequence.set(ball.seq, ball);
          return [...bySequence.values()].sort((first, second) => first.seq - second.seq).slice(-120);
        });
        setChat((current) => {
          const byId = new Map<string, ChatMessage>();
          for (const message of history.messages) byId.set(message.id, message);
          for (const message of current) byId.set(message.id, message);
          return [...byId.values()].sort((first, second) => first.createdAt.localeCompare(second.createdAt)).slice(-50);
        });
        lastSeqRef.current = Math.max(lastSeqRef.current, loadedSequence);
        setConnection("live");
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error("Could not fetch the latest match data; using the saved scorecard:", error);
        setConnection(navigator.onLine ? "connecting" : "offline");
      }
    };
    void loadMatch();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    let active = true;
    let socket: WebSocket | null = null;
    let reconnectTimer: number | undefined;
    let attempts = 0;
    const connect = (): void => {
      if (!active) return;
      socket = new WebSocket(getWebSocketUrl(MATCH_ID, lastSeqRef.current));
      socket.onopen = () => {
        if (!active) {
          socket?.close();
          return;
        }
        attempts = 0;
        setConnection("live");
      };
      socket.onmessage = (message) => {
        if (!active) return;
        try {
          const event = JSON.parse(String(message.data)) as IncomingMessage;
          if (event.matchId !== MATCH_ID) return;
          switch (event.type) {
            case "ball":
              appendBall(event);
              break;
            case "commentary":
              setBalls((current) => current.map((ball) => ball.seq === event.seq ? { ...ball, commentary: event.commentary } : ball));
              break;
            case "chat":
              setChat((current) => current.some((item) => item.id === event.message.id) ? current : [...current, event.message].slice(-50));
              break;
            case "leaderboard":
              setLeaderboard(event.leaderboard);
              break;
            case "innings-summary":
              setInningsSummary(event);
              break;
          }
        } catch (error) {
          console.error("Received an invalid live-feed message:", error);
        }
      };
      socket.onerror = () => {
        if (active) setConnection(navigator.onLine ? "connecting" : "offline");
      };
      socket.onclose = () => {
        if (!active) return;
        setConnection(navigator.onLine ? "connecting" : "offline");
        const delay = Math.min(30_000, 900 * 2 ** Math.min(attempts, 5));
        attempts += 1;
        reconnectTimer = window.setTimeout(connect, delay);
      };
    };
    connect();
    return () => {
      active = false;
      if (reconnectTimer !== undefined) window.clearTimeout(reconnectTimer);
      if (socket?.readyState === WebSocket.CONNECTING) {
        const closingSocket = socket;
        closingSocket.addEventListener("open", () => closingSocket.close(), { once: true });
      } else if (socket?.readyState === WebSocket.OPEN) {
        socket.close();
      }
    };
  }, [appendBall]);

  useEffect(() => {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ match, balls: balls.slice(-120) }));
    } catch (error) {
      console.error("Could not save an offline scorecard:", error);
    }
  }, [match, balls]);

  useEffect(() => {
    const updateOnline = (): void => setOnline(navigator.onLine);
    window.addEventListener("online", updateOnline);
    window.addEventListener("offline", updateOnline);
    return () => {
      window.removeEventListener("online", updateOnline);
      window.removeEventListener("offline", updateOnline);
    };
  }, []);

  useEffect(() => {
    if (!auth.token) return;
    void api<{ user: Fan }>("/api/auth/me", { token: auth.token })
      .then(({ user }) => setAuth((current) => ({ ...current, user })))
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) {
          clearSession();
          setAuth({ token: null, user: null });
        } else {
          console.error("Could not verify the saved sign-in session:", error);
        }
      });
  }, [auth.token]);

  useEffect(() => {
    if (!auth.token) {
      setPrediction(null);
      return;
    }
    void api<{ prediction: { bucket: PredictionBucket } | null }>(
      `/api/matches/${encodeURIComponent(MATCH_ID)}/predictions?innings=${match.innings}&over=${predictionOver(match.legalBalls)}`,
      { token: auth.token }
    ).then((result) => setPrediction(result.prediction?.bucket ?? null))
      .catch((error: unknown) => console.error("Could not load your saved prediction:", error));
  }, [auth.token, match.innings, match.legalBalls]);

  useEffect(() => {
    let mounted = true;
    const loadPresence = async (): Promise<void> => {
      try {
        const result = await api<{ viewers: number }>(`/api/matches/${encodeURIComponent(MATCH_ID)}/presence`);
        if (mounted) setViewerCount(result.viewers);
      } catch (error) {
        console.error("Could not load live room presence:", error);
      }
    };
    void loadPresence();
    const presenceInterval = window.setInterval(() => void loadPresence(), 15_000);
    return () => {
      mounted = false;
      window.clearInterval(presenceInterval);
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    const loadLeaderboard = async (): Promise<void> => {
      try {
        const result = await api<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${encodeURIComponent(MATCH_ID)}/leaderboard`);
        if (mounted) setLeaderboard(result.leaderboard);
      } catch (error) {
        console.error("Could not load the prediction leaderboard:", error);
      }
    };
    void loadLeaderboard();
    const interval = window.setInterval(() => void loadLeaderboard(), 20_000);
    return () => {
      mounted = false;
      window.clearInterval(interval);
    };
  }, []);

  const currentOver = predictionOver(match.legalBalls);
  const currentOverBalls = useMemo(
    () => balls.filter((ball) => ball.innings === match.innings && ball.over === Math.max(0, Math.floor(Math.max(0, match.legalBalls - 1) / 6))).slice(-6),
    [balls, match.innings, match.legalBalls]
  );
  const recentBalls = useMemo(() => [...balls].reverse().slice(0, 5), [balls]);
  const oversText = match.overs || `${Math.floor(match.legalBalls / 6)}.${match.legalBalls % 6}`;

  const handleAuth = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setAuthError("");
    setAuthBusy(true);
    const form = new FormData(event.currentTarget);
    const body = {
      ...(authMode === "signup" ? { name: String(form.get("name") ?? "") } : {}),
      email: String(form.get("email") ?? ""),
      password: String(form.get("password") ?? "")
    };
    try {
      const result = await api<{ token: string; user: Fan }>(`/api/auth/${authMode}`, { method: "POST", body });
      saveSession(result.token, result.user);
      setAuth({ token: result.token, user: result.user });
      setAuthOpen(false);
      setAuthError("");
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Could not sign in.");
    } finally {
      setAuthBusy(false);
    }
  };

  const submitPrediction = async (): Promise<void> => {
    if (!requireSignIn() || !prediction) return;
    setPredictionError("");
    setPredictionBusy(true);
    try {
      const result = await api<{ prediction: { bucket: PredictionBucket } }>(
        `/api/matches/${encodeURIComponent(MATCH_ID)}/predictions`,
        { method: "POST", token: auth.token, body: { innings: match.innings, over: currentOver, bucket: prediction } }
      );
      setPrediction(result.prediction.bucket);
      setPredictionError("Prediction saved. You can change it until the over begins.");
    } catch (error) {
      setPredictionError(error instanceof Error ? error.message : "Prediction could not be saved.");
    } finally {
      setPredictionBusy(false);
    }
  };

  const sendChat = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!requireSignIn() || !chatText.trim()) return;
    setChatError("");
    setChatBusy(true);
    try {
      const result = await api<{ message: ChatMessage }>(`/api/matches/${encodeURIComponent(MATCH_ID)}/chat`, {
        method: "POST",
        token: auth.token,
        body: { text: chatText.trim() }
      });
      setChat((current) => current.some((item) => item.id === result.message.id) ? current : [...current, result.message].slice(-50));
      setChatText("");
    } catch (error) {
      setChatError(error instanceof Error ? error.message : "Message was not sent.");
    } finally {
      setChatBusy(false);
    }
  };

  const askMatch = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (!requireSignIn() || question.trim().length < 3) return;
    setAnswer("");
    setAnswerError("");
    setAnswerBusy(true);
    try {
      const result = await api<{ answer: string }>(`/api/matches/${encodeURIComponent(MATCH_ID)}/ask`, {
        method: "POST",
        token: auth.token,
        body: { question: question.trim() }
      });
      setAnswer(result.answer);
    } catch (error) {
      setAnswerError(error instanceof Error ? error.message : "Could not ask about this match.");
    } finally {
      setAnswerBusy(false);
    }
  };

  const startVoiceQuestion = (): void => {
    const browser = window as BrowserWithSpeech;
    const Recognition = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
    if (!Recognition) {
      setAnswerError("Voice search is not supported in this browser. Type your question instead.");
      return;
    }
    const recognition = new Recognition();
    recognition.lang = "en-IN";
    recognition.interimResults = false;
    recognition.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript;
      if (transcript) setQuestion(transcript);
    };
    recognition.onend = () => setVoiceListening(false);
    recognition.start();
    voiceRef.current = recognition;
    setVoiceListening(true);
    setAnswerError("");
  };

  const enableWicketAlerts = async (): Promise<void> => {
    if (!requireSignIn()) return;
    if (!("Notification" in window) || !("serviceWorker" in navigator)) {
      setPushMessage("This browser does not support match notifications.");
      return;
    }
    setPushBusy(true);
    setPushMessage("");
    try {
      const permission = await Notification.requestPermission();
      if (permission !== "granted") throw new Error("Allow notifications in your browser to get wicket alerts.");
      const keyResponse = await api<{ publicKey: string }>("/api/push/key");
      const registration = await navigator.serviceWorker.ready;
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeVapidKey(keyResponse.publicKey)
      });
      await api("/api/push/subscribe", {
        method: "POST",
        token: auth.token,
        body: subscription.toJSON()
      });
      setPushEnabled(true);
      setPushMessage("Wicket alerts are on for this device.");
    } catch (error) {
      setPushMessage(error instanceof Error ? error.message : "Could not enable wicket alerts.");
    } finally {
      setPushBusy(false);
    }
  };

  const copyMatchLink = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch (error) {
      console.error("Could not copy the match link:", error);
    }
  };

  const signOut = (): void => {
    clearSession();
    setAuth({ token: null, user: null });
    setPrediction(null);
  };

  return (
    <div className="app-shell">
      {!online && (
        <div className="offline-strip">
          <WifiOff size={15} /> You're offline. Showing your last saved scorecard.
        </div>
      )}
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="#" aria-label="Krikbuzz Live home">
            <span className="brand-mark"><span /><span /><span /><span /></span>
            <span className="brand-word">krikbuzz<span>live</span></span>
          </a>
          <nav className={`main-nav ${menuOpen ? "is-open" : ""}`} aria-label="Main navigation">
            <a className="nav-link active" href="#match">Match centre</a>
            <a className="nav-link" href="#predictions">Predictions</a>
            <a className="nav-link" href="#fan-zone">Fan zone</a>
            <a className="nav-link" href="#ask">Ask the match</a>
          </nav>
          <div className="top-actions">
            <button className={`status-chip ${connection === "live" ? "status-live" : ""}`} aria-label={`Feed status: ${connection}`}>
              {connection === "live" ? <Radio size={14} /> : connection === "offline" ? <WifiOff size={14} /> : <Wifi size={14} />}
              <span>{connection === "live" ? "LIVE" : connection === "offline" ? "OFFLINE" : "CONNECTING"}</span>
            </button>
            <button className="icon-button notification-button" aria-label="Enable wicket notifications" onClick={() => void enableWicketAlerts()} disabled={pushBusy}>
              {pushEnabled ? <Check size={18} /> : <Bell size={18} />}
              {pushEnabled && <span className="notification-dot" />}
            </button>
            {auth.user ? (
              <button className="profile-pill" onClick={signOut} title="Sign out">
                <span className="avatar">{auth.user.name.charAt(0).toUpperCase()}</span>
                <span>{auth.user.name.split(" ")[0]}</span>
                <LogOut size={15} />
              </button>
            ) : (
              <button className="sign-in-button" onClick={() => { setAuthOpen(true); setAuthError(""); }}>Sign in <ArrowUpRight size={15} /></button>
            )}
            <button className="icon-button menu-button" aria-label="Toggle navigation" onClick={() => setMenuOpen((open) => !open)}>
              {menuOpen ? <X size={20} /> : <Menu size={20} />}
            </button>
          </div>
        </div>
      </header>

      <main className="page-wrap">
        <div className="page-heading">
          <div className="crumbs"><span>CRICKET</span><ChevronRight size={13} /><span>INTERNATIONAL</span><ChevronRight size={13} /><span className="crumb-active">MATCH CENTRE</span></div>
          <div className="heading-actions">
            <span className="live-viewers"><span className="viewer-pulse" /> <strong>{viewerCount}</strong> {viewerCount === 1 ? "fan" : "fans"} here now</span>
            <button className="share-link" onClick={() => void copyMatchLink()}>{copied ? <Check size={15} /> : <ArrowUpRight size={15} />}{copied ? "Copied" : "Share match"}</button>
          </div>
        </div>

        <div className="match-layout" id="match">
          <div className="main-column">
            <section className="score-hero panel">
              <div className="hero-topline">
                <div className="match-label"><span className="live-dot" /> LIVE MATCH <span className="label-divider">/</span> 2ND ODI · 2026</div>
                <div className="hero-actions"><span className="innings-chip">INNINGS {match.innings}</span><button className="hero-more" onClick={() => void copyMatchLink()} aria-label="Share match"><ArrowUpRight size={17} /></button></div>
              </div>
              <div className="teams-score">
                <div className="team-block team-home">
                  <div className="team-flag india-flag"><span /><span /><span /></div>
                  <div><div className="team-name">{match.homeTeam}</div><div className="team-code">{countryCode(match.homeTeam)} <span>HOME</span></div></div>
                </div>
                <div className="score-center">
                  <div className="score-numbers"><span>{match.runs}</span><b>/</b><span>{match.wickets}</span></div>
                  <div className="overs-label">OVERS <strong>{oversText}</strong></div>
                  {match.innings === 2 && match.target && <div className="target-line">TARGET <b>{match.target}</b></div>}
                </div>
                <div className="team-block team-away">
                  <div><div className="team-name">{match.awayTeam}</div><div className="team-code">{countryCode(match.awayTeam)} <span>AWAY</span></div></div>
                  <div className="team-flag pakistan-flag"><span /></div>
                </div>
              </div>
              <div className="match-context">
                <span><Activity size={15} /> {match.battingTeam} batting</span>
                <span className="context-divider" />
                <span><TrendingUp size={15} /> Run rate <b>{match.runRate.toFixed(2)}</b></span>
                <span className="context-divider" />
                <span><Clock3 size={15} /> {match.seq ? `Ball #${match.seq}` : "First ball awaits"}</span>
              </div>
              <div className="hero-bottom">
                <div className="match-status-text"><span className="live-dot" /> {match.status === "live" ? "Match in progress" : "Match complete"}</div>
                <div className="hero-bottom-right"><span>{online ? "Updates every ball" : "Saved for offline"}</span><span className="live-connection-icon"><Radio size={14} /></span></div>
              </div>
            </section>

            <section className="moment-strip">
              <div className="moment-label"><span className="moment-icon"><Flame size={17} /></span><div><b>THE MOMENT</b><span>RIGHT NOW</span></div></div>
              <p>{balls.at(-1)?.commentary || "The crowd is in. The next ball could change everything."}</p>
              <span className="moment-seq">{balls.at(-1) ? `#${balls.at(-1)?.seq}` : "—"}</span>
            </section>

            <div className="content-grid">
              <div className="left-stack">
                <section className="panel over-panel">
                  <div className="section-heading">
                    <div><span className="eyebrow">BALL BY BALL</span><h2>This over</h2></div>
                    <span className="over-counter">OVER {String(Math.floor(Math.max(0, match.legalBalls - 1) / 6) + 1).padStart(2, "0")}</span>
                  </div>
                  <div className="over-balls" aria-label="Deliveries in current over">
                    {currentOverBalls.length ? currentOverBalls.map((ball) => (
                      <div className="ball-item" key={ball.seq}>
                        <span className={`ball-chip ${ball.wicket ? "ball-wicket" : ball.total === 4 || ball.total === 6 ? "ball-boundary" : ""}`}>{labelBall(ball)}</span>
                        <span className="ball-number">{ball.over + 1}.{ball.ballInOver}</span>
                      </div>
                    )) : <span className="empty-over">Your first ball-by-ball moments will appear here.</span>}
                    {currentOverBalls.length > 0 && currentOverBalls.length < 6 && (
                      <span className="next-ball"><span className="next-ball-dot" /> NEXT</span>
                    )}
                  </div>
                  <div className="over-footer">
                    <span>{currentOverBalls.filter((ball) => ball.innings === match.innings).reduce((total, ball) => total + ball.total, 0)} runs this over</span>
                    <span className="over-footer-hint">Every ball, in order <ChevronRight size={14} /></span>
                  </div>
                </section>

                <section className="panel prediction-panel" id="predictions">
                  <div className="section-heading">
                    <div><span className="eyebrow">PLAY THE MOMENT</span><h2>Call the next over</h2></div>
                    <span className="points-badge"><Zap size={13} /> UP TO 10 PTS</span>
                  </div>
                  <p className="section-copy">How many runs will {match.battingTeam} score in over <b>{currentOver + 1}</b>? Your pick locks when it begins.</p>
                  <div className="prediction-options">
                    {BUCKETS.map((bucket) => (
                      <button key={bucket} className={`prediction-option ${prediction === bucket ? "selected" : ""}`} onClick={() => setPrediction(bucket)} aria-pressed={prediction === bucket}>
                        <span>{bucket === "11+" ? "11+" : bucket}</span>
                        <small>{bucket === "0-5" ? "A quiet one" : bucket === "6-10" ? "Steady runs" : "Boundary rush"}</small>
                      </button>
                    ))}
                  </div>
                  <div className="prediction-actions">
                    <button className="primary-button predict-button" disabled={!prediction || predictionBusy} onClick={() => void submitPrediction()}>
                      {predictionBusy ? "Locking in..." : "Lock my prediction"} <ArrowUpRight size={16} />
                    </button>
                    <span className="scoring-note"><Trophy size={14} /> 10 exact <span>·</span> 3 one bucket away</span>
                  </div>
                  {predictionError && <p className={`inline-message ${predictionError.startsWith("Prediction saved") ? "message-success" : "message-error"}`} role="status">{predictionError}</p>}
                </section>

                <section className="panel recent-panel">
                  <div className="section-heading">
                    <div><span className="eyebrow">THE PAPER TRAIL</span><h2>Latest deliveries</h2></div>
                    <span className="sequence-tag">SEQ {String(match.seq).padStart(4, "0")}</span>
                  </div>
                  {recentBalls.length ? (
                    <div className="delivery-list">
                      {recentBalls.map((ball) => (
                        <div className="delivery-row" key={ball.seq}>
                          <span className={`delivery-result ${ball.wicket ? "result-wicket" : ball.total >= 4 ? "result-boundary" : ""}`}>{labelBall(ball)}</span>
                          <div className="delivery-copy"><b>{ball.batter}</b><span>{ball.wicket ? `Wicket! ${ball.bowler} gets the breakthrough.` : `${ball.bowler} to ${ball.batter}${ball.extrasType ? ` · ${ball.extrasType}` : ""}`}</span></div>
                          <time>{formatTime(ball.createdAt)}</time>
                        </div>
                      ))}
                    </div>
                  ) : <div className="empty-state"><span className="empty-icon"><Radio size={19} /></span><b>Waiting for the first ball</b><span>The live simulator is warming up. It updates every 3 seconds.</span></div>}
                </section>

                {inningsSummary && (
                  <section className="panel summary-panel">
                    <div className="section-heading"><div><span className="eyebrow">INNINGS RECAP</span><h2>Three things to remember</h2></div><Sparkles size={20} className="summary-sparkle" /></div>
                    <ul>{inningsSummary.highlights.map((highlight) => <li key={highlight}>{highlight}</li>)}</ul>
                  </section>
                )}
              </div>

              <aside className="right-stack" id="fan-zone">
                <section className="panel ask-panel" id="ask">
                  <div className="section-heading ask-heading">
                    <div><span className="eyebrow"><Sparkles size={12} /> MATCH INTELLIGENCE</span><h2>Ask the match</h2></div>
                    <span className="ai-orb"><Sparkles size={16} /></span>
                  </div>
                  <p className="section-copy">A sharp answer, grounded in the scorecard. No made-up stats.</p>
                  <div className="question-chips">
                    {["Who's top scorer?", "What's the score?", "What happened last ball?"].map((suggestion) => (
                      <button key={suggestion} onClick={() => setQuestion(suggestion)}>{suggestion}</button>
                    ))}
                  </div>
                  <form className="ask-form" onSubmit={(event) => void askMatch(event)}>
                    <label className="sr-only" htmlFor="match-question">Ask a question about this match</label>
                    <input id="match-question" value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Ask anything about this match..." />
                    <button className={`voice-button ${voiceListening ? "voice-active" : ""}`} type="button" aria-label="Ask with your voice" onClick={startVoiceQuestion}><Mic size={17} /></button>
                    <button className="ask-submit" type="submit" disabled={answerBusy || question.trim().length < 3} aria-label="Submit question">{answerBusy ? <span className="loader" /> : <ArrowUpRight size={17} />}</button>
                  </form>
                  {answerError && <p className="inline-message message-error" role="alert">{answerError}</p>}
                  {answer && <div className="answer-card"><span className="answer-label"><Sparkles size={12} /> SCORECARD-VERIFIED</span><p>{answer}</p><small>Based on recorded match data only</small></div>}
                  <div className="ask-footnote"><Shield size={13} /> If the scorecard doesn't know, we won't guess.</div>
                </section>

                <section className="panel leaderboard-panel">
                  <div className="section-heading">
                    <div><span className="eyebrow">PREDICTION LEAGUE</span><h2>Top fans</h2></div>
                    <a className="text-link" href="#predictions">Full board <ArrowUpRight size={13} /></a>
                  </div>
                  {leaderboard.length ? (
                    <div className="leaderboard-list">
                      {leaderboard.slice(0, 5).map((player, index) => (
                        <div className="leader-row" key={`${player.name}-${index}`}>
                          <span className={`rank ${index === 0 ? "rank-first" : ""}`}>{String(index + 1).padStart(2, "0")}</span>
                          <span className={`leader-avatar leader-avatar-${index % 4}`}>{player.name.charAt(0).toUpperCase()}</span>
                          <span className="leader-name">{player.name}{index === 0 && <span className="crown-mark">✦</span>}</span>
                          <b className="leader-points">{player.points}<small> pts</small></b>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="leader-empty"><Trophy size={18} /><span>Make the first call.<br /><b>Your name could lead the board.</b></span></div>
                  )}
                  <div className="leaderboard-note"><Users size={14} /> {leaderboard.length ? `${leaderboard.length} fans on the board` : "Join in. Every over is a fresh chance."}</div>
                </section>

                <section className="panel chat-panel">
                  <div className="section-heading">
                    <div><span className="eyebrow">THE STANDS</span><h2>Fan chat</h2></div>
                    <span className="chat-live"><span className="live-dot" /> LIVE</span>
                  </div>
                  <div className="chat-stream" aria-live="polite">
                    {chat.length ? chat.slice(-6).map((message, index) => (
                      <div className="chat-message" key={message.id}>
                        <span className={`chat-avatar chat-avatar-${index % 4}`}>{message.name.charAt(0).toUpperCase()}</span>
                        <div><div className="chat-name">{message.name}<time>{formatTime(message.createdAt)}</time></div><p>{message.text}</p></div>
                      </div>
                    )) : <div className="chat-empty"><MessageCircle size={18} /><span>It's quiet in here. Start the chant.</span></div>}
                  </div>
                  {chatError && <p className="inline-message message-error" role="alert">{chatError}</p>}
                  <form className="chat-form" onSubmit={(event) => void sendChat(event)}>
                    <label className="sr-only" htmlFor="chat-text">Write a fan chat message</label>
                    <input id="chat-text" value={chatText} onChange={(event) => setChatText(event.target.value)} placeholder={auth.user ? "Say something to the stands..." : "Sign in to join the chat"} maxLength={280} />
                    <button type="submit" aria-label="Send message" disabled={chatBusy || !chatText.trim()}><Send size={16} /></button>
                  </form>
                  <div className="chat-guideline"><Shield size={12} /> Keep it kind. Five messages every 10 seconds.</div>
                </section>
              </aside>
            </div>
          </div>

          <aside className="match-sidebar">
            <section className="panel sidebar-match-card">
              <div className="sidebar-card-head"><span className="eyebrow">THE BIG FIXTURE</span><button className="tiny-more" onClick={() => setMenuOpen((open) => !open)} aria-label="More match details"><ChevronDown size={16} /></button></div>
              <div className="fixture-title">IND <span>vs</span> PAK</div>
              <div className="fixture-subtitle">One rivalry. A million stories.</div>
              <div className="fixture-meta"><span><Globe size={14} /> ODI · 2ND MATCH</span><span>DEC 21, 2026</span></div>
              <div className="fixture-divider" />
              <div className="sidebar-score-row"><span>INDIA</span><b>{match.homeTeam === match.battingTeam ? `${match.runs}/${match.wickets}` : "—"}</b></div>
              <div className="sidebar-score-row"><span>PAKISTAN</span><b>{match.awayTeam === match.battingTeam ? `${match.runs}/${match.wickets}` : "—"}</b></div>
              <div className="fixture-tag"><span className="live-dot" /> IN PLAY <span>·</span> {oversText} OVERS</div>
            </section>

            <section className="panel wicket-alert-card">
              <div className="wicket-art"><Bell size={19} /><span /></div>
              <div><b>Never miss the big moment</b><p>Get a little nudge when a wicket falls.</p></div>
              <button className="alert-toggle" onClick={() => void enableWicketAlerts()} disabled={pushBusy} aria-label="Turn wicket alerts on">{pushEnabled ? <Check size={16} /> : <ChevronRight size={17} />}</button>
              {pushMessage && <span className="push-message">{pushMessage}</span>}
            </section>

            <section className="panel live-pulse-card">
              <div className="sidebar-card-head"><span className="eyebrow">LIVE PULSE</span><span className="pulse-badge"><span /> NOW</span></div>
              <div className="pulse-graphic" aria-label="Live match activity visual">
                <div className="pulse-lines"><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /><span /></div>
                <div className="pulse-marker"><span /></div>
              </div>
              <div className="pulse-stats"><div><b>{match.runRate.toFixed(1)}</b><span>RUN RATE</span></div><div><b>{match.wickets}</b><span>WICKETS</span></div><div><b>{match.legalBalls}</b><span>LEGAL BALLS</span></div></div>
            </section>

            <section className="panel match-facts">
              <span className="eyebrow">GOOD TO KNOW</span>
              <div className="fact-row"><span className="fact-icon"><Target size={15} /></span><span>Prediction points<small>10 exact · 3 close</small></span><ChevronRight size={14} /></div>
              <div className="fact-row"><span className="fact-icon"><MessageCircle size={15} /></span><span>Fan chat<small>Be part of the noise</small></span><ChevronRight size={14} /></div>
              <div className="fact-row"><span className="fact-icon"><CircleHelp size={15} /></span><span>Ask the match<small>Answers from real data</small></span><ChevronRight size={14} /></div>
              <div className="fact-row"><span className="fact-icon"><Wifi size={15} /></span><span>Offline ready<small>Scorecard saved on device</small></span><ChevronRight size={14} /></div>
            </section>
          </aside>
        </div>

        <footer className="site-footer">
          <a className="brand footer-brand" href="#"><span className="brand-mark"><span /><span /><span /><span /></span><span className="brand-word">krikbuzz<span>live</span></span></a>
          <span>Made for the ones who never leave the crease.</span>
          <span className="footer-right">{connection === "live" ? <><span className="live-dot" /> LIVE DATA</> : <><WifiOff size={13} /> SAVED SCORECARD</>}</span>
        </footer>
      </main>

      {authOpen && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setAuthOpen(false); }}>
          <section className="auth-modal" role="dialog" aria-modal="true" aria-labelledby="auth-title">
            <button className="modal-close" aria-label="Close sign-in dialog" onClick={() => setAuthOpen(false)}><X size={19} /></button>
            <div className="auth-brand"><span className="brand-mark"><span /><span /><span /><span /></span></div>
            <span className="eyebrow">YOUR SEAT IN THE STANDS</span>
            <h2 id="auth-title">{authMode === "login" ? "Welcome to the match." : "Join the match."}</h2>
            <p>Pick an over, find your people, and make every ball count.</p>
            <form className="auth-form" onSubmit={(event) => void handleAuth(event)}>
              {authMode === "signup" && <label>Your name<input name="name" autoComplete="name" placeholder="How should fans know you?" required maxLength={40} /></label>}
              <label>Email address<input name="email" type="email" autoComplete="email" placeholder="you@example.com" required /></label>
              <label>Password<input name="password" type="password" autoComplete={authMode === "login" ? "current-password" : "new-password"} placeholder="At least 8 characters" minLength={8} required /></label>
              {authError && <p className="auth-error" role="alert">{authError}</p>}
              <button className="primary-button auth-submit" type="submit" disabled={authBusy}>{authBusy ? "One moment..." : authMode === "login" ? "Sign in to Krikbuzz" : "Create my account"} <ArrowUpRight size={16} /></button>
            </form>
            <div className="auth-switch">{authMode === "login" ? "New to the stands?" : "Already have a seat?"} <button onClick={() => { setAuthMode(authMode === "login" ? "signup" : "login"); setAuthError(""); }}>{authMode === "login" ? "Create an account" : "Sign in"}</button></div>
            <div className="auth-privacy"><Shield size={13} /> Your account stays yours. Passwords are securely hashed.</div>
          </section>
        </div>
      )}
    </div>
  );
}

function decodeVapidKey(key: string): ArrayBuffer {
  const padding = "=".repeat((4 - key.length % 4) % 4);
  const base64 = (key + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) bytes[index] = raw.charCodeAt(index);
  return bytes.buffer;
}

export default App;
