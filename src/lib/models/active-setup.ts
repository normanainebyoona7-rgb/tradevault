// src/lib/models/active-setup.ts
import mongoose, { Schema, Document, models } from "mongoose";

export interface IActiveSetup extends Document {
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
  originalConfidence?: "HIGH" | "MEDIUM";
  originalScore?: number;
  originalNotes?: string[];
  originalInstitutional?: any;
  status: "active" | "closed";
  closeReason: "tp1_hit" | "sl_hit" | "zone_invalidated" | "manual" | "";
  closedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const ActiveSetupSchema = new Schema<IActiveSetup>(
  {
    pair: { type: String, required: true, index: true },
    setupId: { type: String, required: true, index: true },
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
    originalConfidence: { type: String, enum: ["HIGH", "MEDIUM"], default: "MEDIUM" },
    originalScore: { type: Number, default: 75 },
    originalNotes: { type: [String], default: [] },
    originalInstitutional: { type: Schema.Types.Mixed, default: {} },
    status: { type: String, enum: ["active", "closed"], default: "active", index: true },
    closeReason: {
      type: String,
      enum: ["tp1_hit", "sl_hit", "zone_invalidated", "manual", ""],
      default: "",
    },
    closedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

const ActiveSetup =
  models.ActiveSetup ||
  mongoose.model<IActiveSetup>("ActiveSetup", ActiveSetupSchema);

export default ActiveSetup;