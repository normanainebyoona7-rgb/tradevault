import mongoose, { Schema, Document } from "mongoose";

export interface IPushSubscription extends Document {
  userEmail: string;
  subscription: any;
  createdAt: Date;
}

const PushSubscriptionSchema = new Schema({
  userEmail: { type: String, required: true, index: true },
  subscription: { type: Object, required: true },
  createdAt: { type: Date, default: Date.now },
});

export default mongoose.models.PushSubscription ||
  mongoose.model<IPushSubscription>("PushSubscription", PushSubscriptionSchema);