/**
 * Saved orders per trading day (T200 day tabs, Partha 2026-12-10).
 *
 * Dhan's trade book only holds TODAY, so every order the "My orders" ledger
 * learns about (live order messages + trade book) is kept here under its IST
 * date — one document per order, at its cumulative quantity / average price.
 * The contract (label, strike, expiry, lot) is stored with it so an old day
 * still reads correctly after the contract has expired from the scrip master.
 */
import mongoose, { Schema } from "mongoose";
import type { LedgerContract, LedgerFill } from "../../shared/orderLedger";

export interface OrderFillDoc extends LedgerFill {
  day: string;
  contract: LedgerContract;
}

const orderFillSchema = new Schema<OrderFillDoc>(
  {
    day: { type: String, required: true, index: true },
    orderId: { type: String, required: true, unique: true },
    securityId: { type: String, required: true },
    side: { type: String, required: true, enum: ["BUY", "SELL"] },
    qty: { type: Number, required: true },
    price: { type: Number, required: true },
    time: { type: Number, required: true },
    exchange: { type: String, default: "NSE_FNO" },
    productType: { type: String, default: "INTRADAY" },
    /** Nifty 50 when the order happened (T201); unset for orders first seen via the trade book. */
    nifty: { type: Number },
    /** Overnight position carried in (made-up start-of-day BUY at Dhan's buy average). */
    carried: { type: Boolean },
    contract: {
      label: String,
      underlying: String,
      strike: Number,
      optionType: String,
      expiry: String,
      lotSize: Number,
    },
  },
  { timestamps: true, collection: "order_fills" },
);

export const OrderFillModel =
  (mongoose.models.OrderFill as mongoose.Model<OrderFillDoc>) ?? mongoose.model<OrderFillDoc>("OrderFill", orderFillSchema);

/** Upsert one order; a smaller (older) quantity never overwrites a bigger one. */
export async function saveOrderFill(doc: OrderFillDoc): Promise<void> {
  const had = await OrderFillModel.findOne({ orderId: doc.orderId }, { qty: 1 }).lean();
  if (had && had.qty > doc.qty) return;
  // Never wipe a Nifty price we already saved (a later trade-book read doesn't know it).
  const { nifty, ...rest } = doc;
  const set: Record<string, unknown> = { ...rest };
  if (nifty && nifty > 0) set.nifty = nifty;
  await OrderFillModel.updateOne({ orderId: doc.orderId }, { $set: set }, { upsert: true });
}

export async function fillsForDay(day: string): Promise<OrderFillDoc[]> {
  const docs = await OrderFillModel.find({ day }).sort({ time: 1 }).lean();
  return docs.map(({ _id, __v, createdAt, updatedAt, ...d }: any) => d as OrderFillDoc);
}

/** Days that have saved orders, newest first. */
export async function daysWithFills(): Promise<string[]> {
  const days = (await OrderFillModel.distinct("day")) as string[];
  return days.sort().reverse();
}
