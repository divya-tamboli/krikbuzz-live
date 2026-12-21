export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface Match {
  matchId: string;
  status: "live" | "completed";
  homeTeam: string;
  awayTeam: string;
  battingTeam: string;
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  seq: number;
  target?: number;
}

export interface BallEvent {
  type: "ball";
  matchId: string;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  runs: number;
  extras: number;
  extrasType?: string;
  total: number;
  wicket: boolean;
  batter: string;
  bowler: string;
  commentary: string;
  score: { runs: number; wickets: number; overs: string; legalBalls: number; target?: number };
  createdAt: string;
}

export interface Fan {
  id: string;
  name: string;
  email: string;
  role: "fan" | "admin";
}

export interface ChatMessage {
  id: string;
  name: string;
  text: string;
  createdAt: string;
}

export interface LeaderboardEntry {
  name: string;
  points: number;
  correct: number;
}
