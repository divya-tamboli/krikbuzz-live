import type { PredictionBucket } from "./models.js";

export interface DeliveryInput {
  runs: number;
  extras?: number;
  extrasType?: string;
  wicket?: boolean;
}

export interface ScoreState {
  runs: number;
  wickets: number;
  legalBalls: number;
}

export interface InningsSummaryInput {
  team: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  topBatter?: { name: string; runs: number };
  biggestBall: { batter: string; total: number; wicket: boolean };
}

export function createInningsHighlights(input: InningsSummaryInput): string[] {
  return [
    `${input.team} finished on ${input.runs}/${input.wickets} in ${formatOvers(input.legalBalls)} overs.`,
    input.topBatter
      ? `${input.topBatter.name} led the scoring with ${input.topBatter.runs} runs.`
      : "No batter added recorded runs in this innings.",
    `Biggest ball: ${input.biggestBall.batter} added ${input.biggestBall.total}${input.biggestBall.wicket ? " and a wicket fell" : ""}.`
  ];
}

export function isLegalDelivery(extrasType?: string): boolean {
  return !["wide", "no-ball", "noball"].includes(extrasType?.toLowerCase() ?? "");
}

export function applyDelivery(score: ScoreState, delivery: DeliveryInput): ScoreState {
  const extras = delivery.extras ?? 0;
  if (!Number.isInteger(delivery.runs) || delivery.runs < 0 || !Number.isInteger(extras) || extras < 0) {
    throw new RangeError("Runs and extras must be non-negative integers.");
  }
  return {
    runs: score.runs + delivery.runs + extras,
    wickets: score.wickets + (delivery.wicket ? 1 : 0),
    legalBalls: score.legalBalls + (isLegalDelivery(delivery.extrasType) ? 1 : 0)
  };
}

export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

export function scorePrediction(prediction: PredictionBucket, runs: number): number {
  const actual = bucketForRuns(runs);
  if (prediction === actual) return 10;
  const buckets: PredictionBucket[] = ["0-5", "6-10", "11+"];
  return Math.abs(buckets.indexOf(prediction) - buckets.indexOf(actual)) === 1 ? 3 : 0;
}

export function nextPredictionOver(legalBalls: number): number {
  if (legalBalls === 0) return 0;
  const completedOvers = Math.floor(legalBalls / 6);
  return legalBalls % 6 === 0 ? completedOvers : completedOvers + 1;
}

export function ballLabel(ball: Pick<{
  over: number;
  ballInOver: number;
  total: number;
  wicket: boolean;
  extrasType?: string;
}, "over" | "ballInOver" | "total" | "wicket" | "extrasType">): string {
  if (ball.wicket) return "W";
  if (ball.extrasType === "wide") return "Wd";
  if (ball.extrasType === "no-ball" || ball.extrasType === "noball") return "Nb";
  return String(ball.total);
}
