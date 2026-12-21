import mongoose, { Schema } from "mongoose";

export type UserRole = "fan" | "admin";
export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface IUser {
  name: string;
  email: string;
  passwordHash: string;
  role: UserRole;
}

export interface IMatch {
  matchId: string;
  status: "live" | "completed";
  homeTeam: string;
  awayTeam: string;
  battingTeam: string;
  innings: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  seq: number;
  target?: number;
}

export interface IBall {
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
  scoreRuns: number;
  scoreWickets: number;
  scoreLegalBalls: number;
  scoreTarget?: number;
  createdAt: Date;
}

export interface IPrediction {
  matchId: string;
  userId: mongoose.Types.ObjectId;
  innings: number;
  over: number;
  bucket: PredictionBucket;
  points: number;
}

export interface IChatMessage {
  matchId: string;
  userId: mongoose.Types.ObjectId;
  name: string;
  text: string;
  createdAt: Date;
}

export interface IInningsSummary {
  matchId: string;
  innings: number;
  highlights: string[];
}

export interface IPushSubscription {
  userId: mongoose.Types.ObjectId;
  endpoint: string;
  subscription: Record<string, unknown>;
}

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true, maxlength: 40 },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: ["fan", "admin"], default: "fan" }
  },
  { timestamps: true }
);

const matchSchema = new Schema<IMatch>(
  {
    matchId: { type: String, required: true, unique: true, index: true },
    status: { type: String, enum: ["live", "completed"], default: "live" },
    homeTeam: { type: String, required: true },
    awayTeam: { type: String, required: true },
    battingTeam: { type: String, required: true },
    innings: { type: Number, default: 1 },
    runs: { type: Number, default: 0 },
    wickets: { type: Number, default: 0 },
    legalBalls: { type: Number, default: 0 },
    seq: { type: Number, default: 0 },
    target: Number
  },
  { timestamps: true }
);

const ballSchema = new Schema<IBall>({
  matchId: { type: String, required: true, index: true },
  seq: { type: Number, required: true },
  innings: { type: Number, required: true },
  over: { type: Number, required: true },
  ballInOver: { type: Number, required: true },
  runs: { type: Number, required: true },
  extras: { type: Number, default: 0 },
  extrasType: String,
  total: { type: Number, required: true },
  wicket: { type: Boolean, default: false },
  batter: { type: String, required: true },
  bowler: { type: String, required: true },
  commentary: { type: String, default: "" },
  scoreRuns: { type: Number, required: true },
  scoreWickets: { type: Number, required: true },
  scoreLegalBalls: { type: Number, required: true },
  scoreTarget: Number,
  createdAt: { type: Date, default: Date.now }
});
ballSchema.index({ matchId: 1, seq: 1 }, { unique: true });

const predictionSchema = new Schema<IPrediction>(
  {
    matchId: { type: String, required: true, index: true },
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    innings: { type: Number, required: true },
    over: { type: Number, required: true },
    bucket: { type: String, enum: ["0-5", "6-10", "11+"], required: true },
    points: { type: Number, default: 0 }
  },
  { timestamps: true }
);
predictionSchema.index({ matchId: 1, innings: 1, over: 1, userId: 1 }, { unique: true });

const chatMessageSchema = new Schema<IChatMessage>({
  matchId: { type: String, required: true, index: true },
  userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  name: { type: String, required: true },
  text: { type: String, required: true, maxlength: 280 },
  createdAt: { type: Date, default: Date.now }
});

const inningsSummarySchema = new Schema<IInningsSummary>(
  {
    matchId: { type: String, required: true, index: true },
    innings: { type: Number, required: true },
    highlights: { type: [String], required: true }
  },
  { timestamps: true }
);
inningsSummarySchema.index({ matchId: 1, innings: 1 }, { unique: true });

const pushSubscriptionSchema = new Schema<IPushSubscription>(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    endpoint: { type: String, required: true },
    subscription: { type: Schema.Types.Mixed, required: true }
  },
  { timestamps: true }
);
pushSubscriptionSchema.index({ endpoint: 1 }, { unique: true });

export const User: mongoose.Model<IUser> =
  (mongoose.models.User as mongoose.Model<IUser> | undefined) ?? mongoose.model<IUser>("User", userSchema);
export const Match: mongoose.Model<IMatch> =
  (mongoose.models.Match as mongoose.Model<IMatch> | undefined) ?? mongoose.model<IMatch>("Match", matchSchema);
export const Ball: mongoose.Model<IBall> =
  (mongoose.models.Ball as mongoose.Model<IBall> | undefined) ?? mongoose.model<IBall>("Ball", ballSchema);
export const Prediction =
  (mongoose.models.Prediction as mongoose.Model<IPrediction> | undefined) ?? mongoose.model<IPrediction>("Prediction", predictionSchema);
export const ChatMessage =
  (mongoose.models.ChatMessage as mongoose.Model<IChatMessage> | undefined) ?? mongoose.model<IChatMessage>("ChatMessage", chatMessageSchema);
export const InningsSummary =
  (mongoose.models.InningsSummary as mongoose.Model<IInningsSummary> | undefined) ?? mongoose.model<IInningsSummary>("InningsSummary", inningsSummarySchema);
export const PushSubscription =
  (mongoose.models.PushSubscription as mongoose.Model<IPushSubscription> | undefined) ?? mongoose.model<IPushSubscription>("PushSubscription", pushSubscriptionSchema);
