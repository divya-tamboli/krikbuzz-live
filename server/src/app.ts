import express, { type ErrorRequestHandler, type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import rateLimit from "express-rate-limit";
import webpush from "web-push";
import { z } from "zod";
import { authenticate, login, requireAdmin, signup } from "./auth.js";
import { answerMatchQuestion, fallbackCommentary, moderateChatWithAI, generateCommentary } from "./ai.js";
import { applyDelivery, createInningsHighlights, formatOvers, isLegalDelivery, nextPredictionOver, scorePrediction } from "./cricket.js";
import { Ball, ChatMessage, InningsSummary, Match, Prediction, PushSubscription, type IMatch } from "./models.js";
import { LiveHub, createBallEvent } from "./live.js";

const app = express();
const allowedOrigins = (process.env.CLIENT_ORIGIN ?? "http://localhost:5173")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

app.disable("x-powered-by");
app.use(helmet({ crossOriginEmbedderPolicy: false }));
app.use(cors({ origin: allowedOrigins, credentials: false }));
app.use(express.json({ limit: "64kb" }));

const asyncRoute = (
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>
) => (req: Request, res: Response, next: NextFunction): void => {
  void handler(req, res, next).catch(next);
};

const idParam = z.string().trim().min(1).max(64);
const predictionBody = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(0).max(20),
  bucket: z.enum(["0-5", "6-10", "11+"])
});
const chatBody = z.object({ text: z.string().trim().min(1).max(280) });
const questionBody = z.object({ question: z.string().trim().min(3).max(500) });
const deliveryBody = z.object({
  runs: z.number().int().min(0).max(6).default(0),
  extras: z.number().int().min(0).max(5).default(0),
  extrasType: z.enum(["wide", "no-ball", "bye", "leg-bye"]).optional(),
  wicket: z.boolean().default(false),
  batter: z.string().trim().min(1).max(40).optional(),
  bowler: z.string().trim().min(1).max(40).optional()
});
const pushBody = z.object({
  endpoint: z.string().url(),
  keys: z.object({ p256dh: z.string().min(16), auth: z.string().min(8) })
});

export function attachLiveHub(hub: LiveHub): void {
  liveHub = hub;
}

let liveHub: LiveHub | undefined;
let deliveryQueue: Promise<void> = Promise.resolve();
const chatLimiter = rateLimit({
  windowMs: 10_000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip ?? "unknown"
});
const authAttemptLimiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.ip ?? "unknown"
});
const askLimiter = rateLimit({
  windowMs: 60_000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? req.ip ?? "unknown"
});

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));
app.post("/api/auth/signup", authAttemptLimiter, asyncRoute(async (req, res) => {
  res.status(201).json(await signup(req.body));
}));
app.post("/api/auth/login", authAttemptLimiter, asyncRoute(async (req, res) => {
  res.json(await login(req.body));
}));
app.get("/api/auth/me", authenticate, (req, res) => res.json({ user: req.user }));

app.get("/api/matches", asyncRoute(async (_req, res) => {
  const matches = await Match.find().sort({ updatedAt: -1 }).lean();
  res.json({ matches: matches.map(toMatchResponse) });
}));

app.get("/api/matches/:id", asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const match = await Match.findOne({ matchId }).lean();
  if (!match) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  res.json(toMatchResponse(match));
}));

app.get("/api/matches/:id/presence", (req, res) => {
  const matchId = idParam.parse(req.params.id);
  res.json({ viewers: liveHub?.viewerCount(matchId) ?? 0 });
});

app.get("/api/matches/:id/balls", asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const since = z.coerce.number().int().min(0).safeParse(req.query.since ?? 0);
  if (!since.success) {
    res.status(400).json({ error: "since must be a non-negative sequence number." });
    return;
  }
  const balls = await Ball.find({ matchId, seq: { $gt: since.data } }).sort({ seq: 1 }).lean();
  res.json({ balls: balls.map((ball) => ({
    type: "ball",
    matchId: ball.matchId,
    seq: ball.seq,
    innings: ball.innings,
    over: ball.over,
    ballInOver: ball.ballInOver,
    runs: ball.runs,
    extras: ball.extras,
    extrasType: ball.extrasType,
    total: ball.total,
    wicket: ball.wicket,
    batter: ball.batter,
    bowler: ball.bowler,
    commentary: ball.commentary,
    score: {
      runs: ball.scoreRuns,
      wickets: ball.scoreWickets,
      overs: formatOvers(ball.scoreLegalBalls),
      legalBalls: ball.scoreLegalBalls,
      target: ball.scoreTarget
    },
    createdAt: ball.createdAt
  })) });
}));

app.get("/api/matches/:id/summaries", asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const summaries = await InningsSummary.find({ matchId }).sort({ innings: 1 }).lean();
  res.json({ summaries });
}));

app.get("/api/matches/:id/predictions", authenticate, asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const innings = z.coerce.number().int().min(1).max(2).parse(req.query.innings ?? 1);
  const over = z.coerce.number().int().min(0).max(20).parse(req.query.over ?? 0);
  const prediction = await Prediction.findOne({ matchId, innings, over, userId: req.user!.id }).lean();
  res.json({ prediction: prediction ? { bucket: prediction.bucket, points: prediction.points } : null });
}));

app.post("/api/matches/:id/predictions", authenticate, asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const input = predictionBody.parse(req.body);
  const match = await Match.findOne({ matchId });
  if (!match) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  const expectedOver = nextPredictionOver(match.legalBalls);
  if (input.innings !== match.innings || input.over !== expectedOver) {
    res.status(409).json({ error: "Predictions are only open for the next over before its first ball." });
    return;
  }
  const lockedPrediction = await Prediction.findOne({
    matchId,
    innings: input.innings,
    over: input.over,
    userId: req.user!.id,
    points: { $gt: 0 }
  }).lean();
  if (lockedPrediction) {
    res.status(409).json({ error: "That over's prediction is already locked and scored." });
    return;
  }
  const prediction = await Prediction.findOneAndUpdate(
    { matchId, innings: input.innings, over: input.over, userId: req.user!.id, points: 0 },
    { $set: { bucket: input.bucket } },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
  );
  res.status(200).json({ prediction: { bucket: prediction.bucket, over: prediction.over, innings: prediction.innings } });
}));

app.get("/api/matches/:id/leaderboard", asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const leaderboard = await Prediction.aggregate([
    { $match: { matchId } },
    { $group: { _id: "$userId", points: { $sum: "$points" }, correct: { $sum: { $cond: [{ $eq: ["$points", 10] }, 1, 0] } } } },
    { $sort: { points: -1, correct: -1 } },
    { $limit: 50 },
    { $lookup: { from: "users", localField: "_id", foreignField: "_id", as: "player" } },
    { $unwind: "$player" },
    { $project: { _id: 0, name: "$player.name", points: 1, correct: 1 } }
  ]);
  res.json({ leaderboard });
}));

app.get("/api/matches/:id/chat", asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const messages = await ChatMessage.find({ matchId }).sort({ createdAt: -1 }).limit(50).lean();
  res.json({ messages: messages.reverse().map((message) => ({
    id: message._id.toString(),
    name: message.name,
    text: message.text,
    createdAt: message.createdAt
  })) });
}));

app.post("/api/matches/:id/chat", authenticate, chatLimiter, asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const { text } = chatBody.parse(req.body);
  const moderation = await moderateChatWithAI(text);
  if (!moderation.allowed) {
    res.status(422).json({ error: moderation.reason });
    return;
  }
  const user = req.user!;
  const message = await ChatMessage.create({ matchId, userId: user.id, name: user.name, text });
  const payload = {
    type: "chat",
    matchId,
    message: { id: message.id, name: message.name, text: message.text, createdAt: message.createdAt }
  };
  await liveHub?.publishAuxiliary(matchId, payload);
  res.status(201).json({ message: payload.message });
}));

app.post("/api/matches/:id/ask", authenticate, askLimiter, asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const { question } = questionBody.parse(req.body);
  const match = await Match.findOne({ matchId }).lean();
  if (!match) {
    res.status(404).json({ error: "Match not found." });
    return;
  }
  const balls = await Ball.find({ matchId, innings: match.innings }).sort({ seq: 1 }).limit(500).lean();
  const answer = await answerMatchQuestion(question, match, balls);
  res.json({ answer, sources: balls.length ? [`innings ${match.innings} ball-by-ball data`] : [] });
}));

app.get("/api/push/key", (_req, res) => {
  const publicKey = process.env.VAPID_PUBLIC_KEY;
  if (!publicKey || !process.env.VAPID_PRIVATE_KEY) {
    res.status(503).json({ error: "Web Push is not configured on this server yet." });
    return;
  }
  res.json({ publicKey });
});

app.post("/api/push/subscribe", authenticate, asyncRoute(async (req, res) => {
  const subscription = pushBody.parse(req.body);
  await PushSubscription.findOneAndUpdate(
    { endpoint: subscription.endpoint },
    { userId: req.user!.id, endpoint: subscription.endpoint, subscription },
    { upsert: true, new: true, runValidators: true }
  );
  res.status(201).json({ status: "subscribed" });
}));

app.post("/api/matches/:id/simulate", authenticate, requireAdmin, asyncRoute(async (req, res) => {
  const matchId = idParam.parse(req.params.id);
  const parsed = deliveryBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid delivery." });
    return;
  }
  const ball = await deliverBall(matchId, parsed.data);
  res.status(201).json({ ball });
}));

const errorHandler: ErrorRequestHandler = (error: unknown, _req, res, _next) => {
  if (typeof error === "object" && error !== null && "name" in error && error.name === "ZodError") {
    const zodError = error as z.ZodError;
    res.status(400).json({ error: zodError.issues[0]?.message ?? "Invalid request." });
    return;
  }
  if (typeof error === "object" && error !== null && "code" in error && error.code === 11000) {
    res.status(409).json({ error: "That resource already exists." });
    return;
  }
  const status = typeof error === "object" && error !== null && "status" in error && typeof error.status === "number"
    ? error.status
    : 500;
  if (status >= 500) console.error("Request failed:", error);
  res.status(status).json({ error: error instanceof Error ? error.message : "The request could not be completed." });
};
app.use(errorHandler);

function toMatchResponse(match: IMatch & { _id?: unknown }): Record<string, unknown> {
  const runRate = match.legalBalls ? Number((match.runs / (match.legalBalls / 6)).toFixed(2)) : 0;
  return {
    matchId: match.matchId,
    status: match.status,
    homeTeam: match.homeTeam,
    awayTeam: match.awayTeam,
    battingTeam: match.battingTeam,
    innings: match.innings,
    runs: match.runs,
    wickets: match.wickets,
    legalBalls: match.legalBalls,
    overs: formatOvers(match.legalBalls),
    runRate,
    seq: match.seq,
    target: match.target
  };
}

function randomBatter(match: IMatch): string {
  const players = match.battingTeam === "India" ? ["R. Sharma", "S. Gill", "V. Kohli", "S. Iyer", "H. Pandya"] : ["B. Azam", "M. Rizwan", "F. Zaman", "S. Khan", "I. Wasim"];
  return players[Math.floor(Math.random() * players.length)] ?? "Opener";
}

function randomBowler(match: IMatch): string {
  const players = match.battingTeam === "India" ? ["S. Bumrah", "M. Siraj", "K. Yadav", "H. Pandya"] : ["S. Afridi", "N. Shah", "H. Rauf", "S. Khan"];
  return players[Math.floor(Math.random() * players.length)] ?? "Bowler";
}

export async function deliverBall(
  matchId: string,
  input: z.infer<typeof deliveryBody>
): Promise<Record<string, unknown>> {
  const runDelivery = async (): Promise<Record<string, unknown>> => {
    const match = await Match.findOne({ matchId });
    if (!match) throw Object.assign(new Error("Match not found."), { status: 404 });
    const delivery = {
      ...input,
      batter: input.batter ?? randomBatter(match),
      bowler: input.bowler ?? randomBowler(match)
    };
    const state = applyDelivery(match, delivery);
    const legal = isLegalDelivery(delivery.extrasType);
    const seq = match.seq + 1;
    const over = Math.floor(match.legalBalls / 6);
    const ballInOver = (match.legalBalls % 6) + 1;
    const snapshot = {
      ...match.toObject(),
      runs: state.runs,
      wickets: state.wickets,
      legalBalls: state.legalBalls,
      seq
    };
    const ballFields = {
      matchId,
      seq,
      innings: match.innings,
      over,
      ballInOver,
      runs: delivery.runs,
      extras: delivery.extras,
      extrasType: delivery.extrasType,
      total: delivery.runs + delivery.extras,
      wicket: delivery.wicket,
      batter: delivery.batter,
      bowler: delivery.bowler,
      commentary: "",
      scoreRuns: state.runs,
      scoreWickets: state.wickets,
      scoreLegalBalls: state.legalBalls,
      scoreTarget: match.target
    };
    const commentary = fallbackCommentary(ballFields, snapshot);
    const ball = await Ball.create({ ...ballFields, commentary });
    try {
      const update = await Match.updateOne(
        { matchId, seq: match.seq },
        { $set: { runs: state.runs, wickets: state.wickets, legalBalls: state.legalBalls, seq } }
      );
      if (update.modifiedCount !== 1) {
        await Ball.deleteOne({ matchId, seq });
        throw Object.assign(new Error("Another delivery was recorded first. Please retry."), { status: 409 });
      }
    } catch (error) {
      if (typeof error === "object" && error !== null && "status" in error && error.status === 409) throw error;
      try {
        await Ball.deleteOne({ matchId, seq });
      } catch (cleanupError) {
        console.error("Could not remove a delivery after its score update failed:", cleanupError);
      }
      throw error;
    }
    match.runs = state.runs;
    match.wickets = state.wickets;
    match.legalBalls = state.legalBalls;
    match.seq = seq;
    ball.commentary = commentary;
    const event = createBallEvent(ball, { ...state, target: match.target });
    await liveHub?.publish(event);
    void generateCommentary(ball, match).then(async (generated) => {
      if (generated === commentary) return;
      ball.commentary = generated;
      await ball.save();
      await liveHub?.publishAuxiliary(match.matchId, { type: "commentary", matchId: match.matchId, seq, commentary: generated });
    }).catch((error: unknown) => console.error("Could not save AI commentary:", error));

    if (legal && state.legalBalls % 6 === 0) {
      const overBalls = await Ball.find({ matchId, innings: match.innings, over }).lean();
      const overRuns = overBalls.reduce((total, delivery) => total + delivery.total, 0);
      const predictions = await Prediction.find({
        matchId,
        innings: match.innings,
        over,
        points: 0
      });
      for (const prediction of predictions) {
        prediction.points = scorePrediction(prediction.bucket, overRuns);
        await prediction.save();
      }
      const leaderboard = await Prediction.aggregate([
        { $match: { matchId } },
        { $group: { _id: "$userId", points: { $sum: "$points" } } },
        { $sort: { points: -1 } },
        { $limit: 50 },
        { $lookup: { from: "users", localField: "_id", foreignField: "_id", as: "player" } },
        { $unwind: "$player" },
        { $project: { _id: 0, name: "$player.name", points: 1 } }
      ]);
      await liveHub?.publishAuxiliary(matchId, { type: "leaderboard", matchId, leaderboard });
    }

    if (state.legalBalls >= 120 || state.wickets >= 10) {
      const inningsBalls = await Ball.find({ matchId, innings: match.innings }).sort({ seq: 1 }).lean();
      const batterRuns = new Map<string, number>();
      for (const delivery of inningsBalls) {
        batterRuns.set(delivery.batter, (batterRuns.get(delivery.batter) ?? 0) + delivery.runs);
      }
      const topBatter = [...batterRuns.entries()].sort((a, b) => b[1] - a[1])[0];
      const biggestHit = inningsBalls.reduce((best, delivery) => delivery.total > best.total ? delivery : best, inningsBalls[0]!);
      const summary = createInningsHighlights({
        team: match.battingTeam,
        runs: state.runs,
        wickets: state.wickets,
        legalBalls: state.legalBalls,
        topBatter: topBatter ? { name: topBatter[0], runs: topBatter[1] } : undefined,
        biggestBall: biggestHit
      });
      await InningsSummary.findOneAndUpdate(
        { matchId, innings: match.innings },
        { matchId, innings: match.innings, highlights: summary },
        { upsert: true, returnDocument: "after" }
      );
      await liveHub?.publishAuxiliary(matchId, { type: "innings-summary", matchId, innings: match.innings, highlights: summary });
      match.target = match.innings === 1 ? state.runs + 1 : undefined;
      match.innings = match.innings === 1 ? 2 : 1;
      match.battingTeam = match.innings === 1 ? match.homeTeam : match.awayTeam;
      match.runs = 0;
      match.wickets = 0;
      match.legalBalls = 0;
      const inningsUpdate = {
        innings: match.innings,
        battingTeam: match.battingTeam,
        runs: match.runs,
        wickets: match.wickets,
        legalBalls: match.legalBalls
      };
      if (match.target === undefined) {
        await match.updateOne({
          $set: inningsUpdate,
          $unset: { target: 1 }
        });
      } else {
        await match.updateOne({
          $set: {
            ...inningsUpdate,
            target: match.target
          }
        });
      }
    }

    if (delivery.wicket) void notifyWicket(match, ball).catch((error: unknown) => console.error("Wicket push notification failed:", error));
    return { ...event, commentary };
  };
  const operation = deliveryQueue.then(runDelivery, runDelivery);
  deliveryQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

async function notifyWicket(match: IMatch, ball: { batter: string; seq: number }): Promise<void> {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT ?? "mailto:admin@example.com", process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
  const subscriptions = await PushSubscription.find().lean();
  await Promise.all(subscriptions.map(async ({ endpoint, subscription }) => {
    try {
      const validatedSubscription = pushBody.pick({ endpoint: true, keys: true }).parse(subscription);
      await webpush.sendNotification(
        validatedSubscription,
        JSON.stringify({ title: "WICKET! · Krikbuzz Live", body: `${ball.batter} is out — ${match.battingTeam} ${match.runs}/${match.wickets}.`, url: `/?match=${encodeURIComponent(match.matchId)}`, seq: ball.seq })
      );
    } catch (error) {
      if (typeof error === "object" && error !== null && "statusCode" in error && (error.statusCode === 404 || error.statusCode === 410)) {
        await PushSubscription.deleteOne({ endpoint });
      } else {
        console.error("Push notification delivery failed:", error);
      }
    }
  }));
}

export async function seedDemoMatch(): Promise<void> {
  await Match.updateOne(
    { matchId: "demo" },
    { $setOnInsert: {
      matchId: "demo",
      status: "live",
      homeTeam: "India",
      awayTeam: "Pakistan",
      battingTeam: "India",
      innings: 1,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      seq: 0
    } },
    { upsert: true }
  );
  await Match.updateOne(
    { matchId: "demo", innings: 1, target: { $exists: true } },
    { $unset: { target: 1 } }
  );
}

export function createApp(): express.Express {
  return app;
}

export async function simulateDelivery(matchId = "demo"): Promise<void> {
  const extras = Math.random() < 0.04 ? 1 : 0;
  const extrasType = extras ? "wide" : undefined;
  const runs = extras ? 0 : [0, 0, 1, 1, 2, 4, 6][Math.floor(Math.random() * 7)] ?? 0;
  await deliverBall(matchId, {
    runs,
    extras,
    extrasType,
    wicket: Math.random() < 0.035,
  });
}
