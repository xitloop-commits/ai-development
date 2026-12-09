/**
 * Saved "this sell closed these lines" records (T200 "My orders").
 * Written by the trade engine's line-exit path right after Dhan accepts the
 * sell; read by the ledger so a refresh / restart keeps the pairing.
 */
import mongoose, { Schema } from "mongoose";
import type { SellLink } from "../../shared/orderLedger";

export interface SellLinkDoc extends SellLink {
  /** IST trading day, YYYY-MM-DD. */
  day: string;
  createdAt?: Date;
}

const sellLinkSchema = new Schema<SellLinkDoc>(
  {
    sellOrderId: { type: String, required: true, unique: true },
    day: { type: String, required: true, index: true },
    lines: [{ _id: false, lineId: { type: String, required: true }, qty: { type: Number, required: true } }],
  },
  { timestamps: true, collection: "order_sell_links" },
);

export const SellLinkModel =
  (mongoose.models.SellLink as mongoose.Model<SellLinkDoc>) ?? mongoose.model<SellLinkDoc>("SellLink", sellLinkSchema);

export async function saveSellLink(link: SellLinkDoc): Promise<void> {
  await SellLinkModel.updateOne({ sellOrderId: link.sellOrderId }, { $set: link }, { upsert: true });
}

export async function sellLinksForDay(day: string): Promise<SellLink[]> {
  const docs = await SellLinkModel.find({ day }).lean();
  return docs.map((d) => ({ sellOrderId: d.sellOrderId, lines: d.lines.map((l) => ({ lineId: l.lineId, qty: l.qty })) }));
}
