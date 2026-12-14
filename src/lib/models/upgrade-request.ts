// src/lib/models/upgrade-request.ts
import mongoose, { Schema, Document, models } from "mongoose";

export interface IUpgradeRequest extends Document {
  userId: string;
  userEmail: string;
  requestedTier: "vip" | "vvip";
  paymentProof: string;
  status: "pending" | "approved" | "rejected";
  reviewedBy: string;
  reviewedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const UpgradeRequestSchema = new Schema<IUpgradeRequest>(
  {
    userId: { type: String, required: true, index: true },
    userEmail: { type: String, required: true },
    requestedTier: { type: String, enum: ["vip", "vvip"], required: true },
    paymentProof: { type: String, default: "" },
    status: {
      type: String,
      enum: ["pending", "approved", "rejected"],
      default: "pending",
      index: true,
    },
    reviewedBy: { type: String, default: "" },
    reviewedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

const UpgradeRequest =
  models.UpgradeRequest ||
  mongoose.model<IUpgradeRequest>("UpgradeRequest", UpgradeRequestSchema);

export default UpgradeRequest;