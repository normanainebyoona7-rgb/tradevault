// src/lib/models/config.ts
import mongoose, { Schema, Document, models } from "mongoose";

export type SniperMode = "scoring" | "strict";

export interface IGlobalConfig extends Document {
  key: string;
  aiEnabled: boolean;
  aiDisabledMessage: string;
  sniperMode: SniperMode;
  updatedBy?: string;
  updatedAt: Date;
}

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