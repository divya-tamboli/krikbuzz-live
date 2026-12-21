import assert from "node:assert/strict";
import test from "node:test";
import { applyDelivery, bucketForRuns, createInningsHighlights, formatOvers, isLegalDelivery, nextPredictionOver, scorePrediction, type ScoreState } from "./cricket.js";
import { answerMatchQuestion, fallbackCommentary, moderateChat } from "./ai.js";
import type { IBall, IMatch } from "./models.js";

test("legal balls increment overs correctly and wides do not", () => {
  const score = { runs: 0, wickets: 0, legalBalls: 0 };
  const withWide = applyDelivery(score, { runs: 0, extras: 1, extrasType: "wide" });
  assert.deepEqual(withWide, { runs: 1, wickets: 0, legalBalls: 0 });
  const afterSixBalls = Array.from({ length: 6 }).reduce<ScoreState>(
    (current) => applyDelivery(current, { runs: 1 }),
    withWide
  );
  assert.deepEqual(afterSixBalls, { runs: 7, wickets: 0, legalBalls: 6 });
  assert.equal(formatOvers(afterSixBalls.legalBalls), "1.0");
  assert.equal(isLegalDelivery("no-ball"), false);
});

test("prediction buckets and adjacent-bucket scoring match the rules", () => {
  assert.equal(bucketForRuns(5), "0-5");
  assert.equal(bucketForRuns(6), "6-10");
  assert.equal(bucketForRuns(11), "11+");
  assert.equal(scorePrediction("6-10", 8), 10);
  assert.equal(scorePrediction("0-5", 8), 3);
  assert.equal(scorePrediction("0-5", 15), 0);
});

test("predictions target the over that has not started yet", () => {
  assert.equal(nextPredictionOver(0), 0);
  assert.equal(nextPredictionOver(1), 1);
  assert.equal(nextPredictionOver(5), 1);
  assert.equal(nextPredictionOver(6), 1);
  assert.equal(nextPredictionOver(7), 2);
});

test("chat blocks abusive content and accepts ordinary fan messages", () => {
  assert.equal(moderateChat("What a great over!").allowed, true);
  assert.equal(moderateChat("you idiot").allowed, false);
  assert.equal(moderateChat(" ").allowed, false);
});

test("Ask the Match answers top-scorer questions from stored ball data", async () => {
  const match = {
    matchId: "demo",
    status: "live",
    homeTeam: "India",
    awayTeam: "Pakistan",
    battingTeam: "India",
    innings: 1,
    runs: 15,
    wickets: 1,
    legalBalls: 6,
    seq: 6
  } satisfies IMatch;
  const balls = [
    { batter: "A. Batter", runs: 4, seq: 1, total: 4, wicket: false },
    { batter: "B. Batter", runs: 10, seq: 2, total: 10, wicket: false }
  ] as IBall[];
  const answer = await answerMatchQuestion("Who is the top scorer?", match, balls);
  assert.equal(answer, "Top run-scorer in recorded ball data: B. Batter (10 runs).");
});

test("ball commentary stays grounded in the saved score", () => {
  const ball = { batter: "A. Batter", bowler: "B. Bowler", runs: 4, total: 4, wicket: false } as IBall;
  const match = { battingTeam: "India", runs: 50, wickets: 2 } as IMatch;
  assert.equal(fallbackCommentary(ball, match), "FOUR! A. Batter finds the boundary. India are 50/2.");
});

test("innings recaps contain three complete, readable highlights", () => {
  const highlights = createInningsHighlights({
    team: "India",
    runs: 120,
    wickets: 4,
    legalBalls: 90,
    topBatter: { name: "A. Batter", runs: 55 },
    biggestBall: { batter: "A. Batter", total: 6, wicket: false }
  });
  assert.equal(highlights.length, 3);
  assert.match(highlights[1] ?? "", /A\. Batter led the scoring/);
  assert.ok(highlights.every((highlight) => highlight.length > 10));
});
