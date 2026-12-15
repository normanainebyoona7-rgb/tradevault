// src/lib/models/config.ts
import mongoose, { Schema, Document, models } from "mongoose";

export type SniperMode = "scoring" | "strict";

export interface IActiveSetupRecord {
  pair: string;
  setupId: string;
  direction: "long" | "short";
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  takeProfit4: number;
  zoneTop: number;
  zoneBottom: number;
  zoneType: "demand" | "supply";
  createdAt: Date;
  status: "active" | "closed";
  closeReason: "tp1_hit" | "sl_hit" | "zone_invalidated" | "manual" | "";
  closedAt: Date | null;
  originalNotes?: string[];
  originalInstitutional?: any;
  originalConfidence?: "HIGH" | "MEDIUM";
  originalScore?: number;
}

export interface IGlobalConfig extends Document {
  key: string;
  aiEnabled: boolean;
  aiDisabledMessage: string;
  sniperMode: SniperMode;
  activeSetups: IActiveSetupRecord[];
  updatedBy?: string;
  updatedAt: Date;
}

const ActiveSetupSchema = new Schema<IActiveSetupRecord>(
  {
    pair: { type: String, required: true },
    setupId: { type: String, required: true },
    direction: { type: String, enum: ["long", "short"], required: true },
    entry: { type: Number, required: true },
    stopLoss: { type: Number, required: true },
    takeProfit1: { type: Number, required: true },
    takeProfit2: { type: Number, required: true },
    takeProfit3: { type: Number, required: true },
    takeProfit4: { type: Number, required: true },
    zoneTop: { type: Number, required: true },
    zoneBottom: { type: Number, required: true },
    zoneType: { type: String, enum: ["demand", "supply"], required: true },
    createdAt: { type: Date, default: () => new Date() },
    status: { type: String, enum: ["active", "closed"], default: "active" },
    closeReason: {
      type: String,
      enum: ["tp1_hit", "sl_hit", "zone_invalidated", "manual", ""],
      default: "",
    },
    closedAt: { type: Date, default: null },
    originalNotes: { type: [String], default: [] },
    originalInstitutional: { type: Schema.Types.Mixed, default: {} },
    originalConfidence: { type: String, enum: ["HIGH", "MEDIUM"], default: "MEDIUM" },
    originalScore: { type: Number, default: 75 },
  },
  { _id: false },
);

const GlobalConfigSchema = new Schema<IGlobalConfig>(
  {
    key: { type: String, required: true, unique: true, default: "global" },
    aiEnabled: { type: Boolean, default: true },
    aiDisabledMessage: {
      type: String,
      default: "AI analysis is temporarily disabled by the administrator.",
    },
    sniperMode: {
      type: String,
      enum: ["scoring", "strict"],
      default: "scoring",
    },
    activeSetups: { type: [ActiveSetupSchema], default: [] },
    updatedBy: { type: String, default: "" },
  },
  { timestamps: true },
);

const GlobalConfig =
  models.GlobalConfig ||
  mongoose.model<IGlobalConfig>("GlobalConfig", GlobalConfigSchema);

export async function getGlobalConfig(): Promise<IGlobalConfig> {
  let cfg = await GlobalConfig.findOne({ key: "global" });
  if (!cfg) {
    cfg = await GlobalConfig.create({ key: "global" });
  }
  return cfg;
}

export default GlobalConfig;