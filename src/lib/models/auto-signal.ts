// src/lib/models/auto-signal.ts
import mongoose, { Schema, Document, models } from "mongoose";

export type AutoSignalStatus =
  | "active"
  | "hit_tp1"
  | "hit_tp2"
  | "hit_tp3"
  | "hit_tp4"
  | "hit_sl"
  | "invalidated"
  | "expired";

export interface IAutoSignal extends Document {
  pair: string;
  timeframe: string;
  direction: "long" | "short";
  orderType: "limit" | "market";
  signalLabel: string;

  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  takeProfit4: number;

  riskPips: number;
  rewardPips: number[];
  riskReward: string[];
  confidence: "HIGH" | "MEDIUM";
  score: number;

  zone?: {
    top: number;
    bottom: number;
    type: "supply" | "demand";
    formedAt: number;
    index?: number;
  } | null;

  fibonacci?: any;
  institutional?: any;
  notes: string[];

  status: AutoSignalStatus;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date;
  hitAt?: Date | null;
  hitPrice?: number | null;

  signalKey: string;
  source: "auto-scanner" | "live-candle";
}

const AutoSignalSchema = new Schema<IAutoSignal>(
  {
    pair: { type: String, required: true },
    timeframe: { type: String, required: true },
    direction: { type: String, enum: ["long", "short"], required: true },
    orderType: { type: String, enum: ["limit", "market"], default: "limit" },
    signalLabel: { type: String, default: "" },

    entry: { type: Number, required: true },
    stopLoss: { type: Number, required: true },
    takeProfit1: { type: Number, required: true },
    takeProfit2: { type: Number, default: 0 },
    takeProfit3: { type: Number, default: 0 },
    takeProfit4: { type: Number, default: 0 },

    riskPips: { type: Number, default: 0 },
    rewardPips: { type: [Number], default: [] },
    riskReward: { type: [String], default: [] },
    confidence: { type: String, enum: ["HIGH", "MEDIUM"], default: "MEDIUM" },
    score: { type: Number, default: 0 },

    zone: {
      top: Number,
      bottom: Number,
      type: { type: String, enum: ["supply", "demand"] },
      formedAt: Number,
      index: Number,
    },

    fibonacci: { type: Schema.Types.Mixed, default: null },
    institutional: { type: Schema.Types.Mixed, default: null },
    notes: { type: [String], default: [] },

    status: {
      type: String,
      enum: [
        "active",
        "hit_tp1",
        "hit_tp2",
        "hit_tp3",
        "hit_tp4",
        "hit_sl",
        "invalidated",
        "expired",
      ],
      default: "active",
    },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 24 * 60 * 60 * 1000),
    },
    hitAt: { type: Date, default: null },
    hitPrice: { type: Number, default: null },

    signalKey: { type: String, unique: true, sparse: true },
    source: {
      type: String,
      enum: ["auto-scanner", "live-candle"],
      default: "auto-scanner",
    },
  },
  { timestamps: true },
);

AutoSignalSchema.index({ pair: 1, timeframe: 1, status: 1 });
AutoSignalSchema.index({ expiresAt: 1 });

const AutoSignal =
  models.AutoSignal ||
  mongoose.model<IAutoSignal>("AutoSignal", AutoSignalSchema);

export default AutoSignal;