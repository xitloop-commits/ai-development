/**
 * Broker Service — Type Definitions & Adapter Interface
 *
 * This file defines the unified contract that all broker adapters must implement.
 * The interface is designed to be broker-agnostic: Dhan, Mock, and future brokers
 * (Zerodha, Angel One, Upstox) all implement the same BrokerAdapter interface.
 */

// ─── Enums & Constants ──────────────────────────────────────────

export type OrderType = "LIMIT" | "MARKET" | "SL" | "SL-M";
export type ProductType = "INTRADAY" | "CNC" | "MARGIN";
export type TransactionType = "BUY" | "SELL";
export type ExchangeSegment = "IDX_I" | "NSE_EQ" | "NSE_FNO" | "BSE_FNO" | "MCX_COMM";
export type OptionType = "CE" | "PE" | "FUT";

export type OrderStatus =
  | "PENDING"
  | "OPEN"
  | "FILLED"
  | "PARTIALLY_FILLED"
  | "CANCELLED"
  | "REJECTED"
  | "EXPIRED";

export type PositionStatus = "OPEN" | "CLOSED";

export type TokenStatus = "valid" | "expired" | "unknown";
export type ConnectionStatus = "connected" | "disconnected" | "error";

// ─── Order Types ────────────────────────────────────────────────

export interface OrderParams {
  instrument: string; // e.g. "NIFTY_50"
  exchange: ExchangeSegment;
  transactionType: TransactionType;
  optionType: OptionType;
  strike: number;
  expiry: string; // ISO date string
  quantity: number;
  price: number; // limit price
  orderType: OrderType;
  productType: ProductType;
  triggerPrice?: number; // for SL orders
  stopLoss?: number; // bracket SL
  target?: number; // bracket TP
  /** Super Order stop-leg trailing step in ₹ (Dhan `trailingJump`); 0 / absent = fixed. */
  trailingJump?: number;
  tag?: string; // user tag for identification
}

export interface ModifyParams {
  price?: number;
  quantity?: number;
  triggerPrice?: number;
  orderType?: OrderType;
}

export interface OrderResult {
  orderId: string;
  status: OrderStatus;
  message?: string;
  timestamp: number; // UTC ms
}

export interface Order {
  orderId: string;
  instrument: string;
  exchange: ExchangeSegment;
  transactionType: TransactionType;
  optionType: OptionType;
  strike: number;
  expiry: string;
  quantity: number;
  filledQuantity: number;
  price: number;
  averagePrice: number;
  triggerPrice?: number;
  orderType: OrderType;
  productType: ProductType;
  status: OrderStatus;
  tag?: string;
  /** Broker reject/cancel reason text (Dhan omsErrorDescription) — populated
   *  for REJECTED/CANCELLED order-book entries; carried into reconciliation. */
  reason?: string;
  createdAt: number; // UTC ms
  updatedAt: number; // UTC ms
}

export interface Trade {
  tradeId: string;
  orderId: string;
  instrument: string;
  exchange: ExchangeSegment;
  transactionType: TransactionType;
  optionType: OptionType;
  strike: number;
  expiry: string;
  quantity: number;
  price: number;
  timestamp: number; // UTC ms
  /** Broker's contract id + product (T200 "My orders" ledger). Optional: mock omits. */
  securityId?: string;
  productType?: string;
}

// ─── Position Types ─────────────────────────────────────────────

export interface Position {
  positionId: string;
  instrument: string;
  /** Broker's numeric securityId for the contract. Carried so a close/exit can
   *  go straight to the broker without re-resolving the symbol through the
   *  scrip master (which can be stale/unloaded). Optional: paper/mock omit it. */
  securityId?: string;
  exchange: ExchangeSegment;
  transactionType: TransactionType;
  optionType: OptionType;
  strike: number;
  expiry: string;
  quantity: number;
  averagePrice: number;
  ltp: number;
  pnl: number;
  pnlPercent: number;
  status: PositionStatus;
  createdAt: number; // UTC ms
  updatedAt: number; // UTC ms
  /** Overnight buy carried in from an earlier day: quantity + average price (Dhan only; T201). */
  carryBuyQty?: number;
  carryBuyAvg?: number;
  productType?: string;
}

// ─── Margin / Funds ─────────────────────────────────────────────

export interface MarginInfo {
  available: number;
  used: number;
  total: number;
}

/** Inputs for a per-order margin quote (leverage-aware). */
export interface OrderMarginParams {
  securityId: string;
  exchangeSegment: ExchangeSegment;
  transactionType: "BUY" | "SELL";
  quantity: number;
  productType: ProductType;
  price: number;
}

/** Required margin for a hypothetical order — `totalMargin` is what the broker
 *  blocks (intraday leverage baked in); `leverage` = value ÷ totalMargin. */
export interface OrderMarginResult {
  totalMargin: number;
  leverage?: number;
}

// ─── Market Data Types ──────────────────────────────────────────

export interface Instrument {
  securityId: string;
  tradingSymbol: string;
  underlying: string;
  exchange: string;
  segment: string;
  optionType?: string;
  strike?: number;
  expiry?: string;
  lotSize: number;
  tickSize: number;
}

export interface OptionChainRow {
  strike: number;
  callOI: number;
  callOIChange: number;
  callLTP: number;
  callVolume: number;
  callIV: number;
  callSecurityId?: string;
  /** Yesterday's closing premium (T199 — "price move" / "who is acting"). */
  callPrevClose?: number;
  putOI: number;
  putOIChange: number;
  putLTP: number;
  putVolume: number;
  putIV: number;
  putSecurityId?: string;
  putPrevClose?: number;
}

export interface OptionChainData {
  underlying: string;
  expiry: string;
  spotPrice: number;
  lotSize: number;   // lot size for this underlying (from scrip master)
  /** Money units per order quantity: 1 for NSE; MCX lot size (Natural Gas 1,250); 0 = MCX lot unknown. */
  unitsPerQty?: number;
  rows: OptionChainRow[];
  timestamp: number; // UTC ms
}

// ─── Candle / Chart Data Types ──────────────────────────────────

export type IntradayInterval = "1" | "5" | "15" | "25" | "60";

export type InstrumentType =
  | "EQUITY"
  | "INDEX"
  | "FUTIDX"
  | "FUTCOM"
  | "FUTSTK"
  | "OPTIDX"
  | "OPTSTK"
  | "OPTFUT";

export interface IntradayDataParams {
  securityId: string;
  exchangeSegment: string;
  instrument: InstrumentType;
  interval: IntradayInterval;
  fromDate: string; // "YYYY-MM-DD HH:mm:ss"
  toDate: string;   // "YYYY-MM-DD HH:mm:ss"
  oi?: boolean;     // include open interest (default false)
}

export interface HistoricalDataParams {
  securityId: string;
  exchangeSegment: string;
  instrument: InstrumentType;
  fromDate: string; // "YYYY-MM-DD"
  toDate: string;   // "YYYY-MM-DD" (non-inclusive)
  expiryCode?: number; // 0 = near, 1 = next, 2 = far (for derivatives)
  oi?: boolean;     // include open interest (default false)
}

export interface CandleData {
  open: number[];
  high: number[];
  low: number[];
  close: number[];
  volume: number[];
  timestamp: number[];     // epoch seconds
  openInterest?: number[]; // present when oi=true
}

/**
 * Convert columnar CandleData to a CSV string sorted ascending by time.
 *
 * Output format:
 *   time,open,high,low,close,volume[,openInterest]
 *   2026-04-04 09:15,22100,22150,22080,22130,120000
 *
 * @param data  Columnar candle data from the adapter
 * @param mode  "intraday" formats time as "YYYY-MM-DD HH:mm", "historical" as "YYYY-MM-DD"
 */
export function transformCandleData(
  data: CandleData,
  mode: "intraday" | "historical" = "intraday"
): string {
  const hasOI = !!(data.openInterest && data.openInterest.length > 0);

  // Build rows as tuples: [time, open, high, low, close, volume, oi?]
  const rows: string[][] = [];

  for (let i = 0; i < data.timestamp.length; i++) {
    // Dhan returns epoch seconds; convert to IST (UTC+5:30)
    const date = new Date(data.timestamp[i] * 1000);
    const istOffset = 5.5 * 60 * 60 * 1000;
    const ist = new Date(date.getTime() + istOffset);

    const yyyy = ist.getUTCFullYear();
    const mm = String(ist.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(ist.getUTCDate()).padStart(2, "0");

    let time: string;
    if (mode === "intraday") {
      const hh = String(ist.getUTCHours()).padStart(2, "0");
      const min = String(ist.getUTCMinutes()).padStart(2, "0");
      time = `${yyyy}-${mm}-${dd} ${hh}:${min}`;
    } else {
      time = `${yyyy}-${mm}-${dd}`;
    }

    const row = [
      time,
      String(data.open[i]),
      String(data.high[i]),
      String(data.low[i]),
      String(data.close[i]),
      String(data.volume[i]),
    ];

    if (hasOI) {
      row.push(String(data.openInterest![i]));
    }

    rows.push(row);
  }

  // Sort ascending by time
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));

  // Build CSV
  const header = hasOI
    ? "time,open,high,low,close,volume,openInterest"
    : "time,open,high,low,close,volume";

  return header + "\n" + rows.map((r) => r.join(",")).join("\n");
}

// ─── Real-time Types ────────────────────────────────────────────

export type FeedMode = "ticker" | "quote" | "full";

export interface SubscribeParams {
  securityId: string;
  exchange: ExchangeSegment;
  mode?: FeedMode; // default "full"
}

export interface MarketDepthLevel {
  bidQty: number;
  askQty: number;
  bidOrders: number;
  askOrders: number;
  bidPrice: number;
  askPrice: number;
}

export interface TickData {
  securityId: string;
  exchange: ExchangeSegment;
  ltp: number;
  ltq: number; // last traded quantity
  ltt: number; // last trade time (epoch seconds)
  atp: number; // average trade price
  volume: number;
  totalSellQty: number;
  totalBuyQty: number;
  oi: number;
  highOI: number; // highest OI for the day (NSE_FNO)
  lowOI: number; // lowest OI for the day (NSE_FNO)
  dayOpen: number;
  dayClose: number; // only post-market
  dayHigh: number;
  dayLow: number;
  prevClose: number;
  prevOI: number;
  depth: MarketDepthLevel[]; // 5 levels
  bidPrice: number; // best bid (depth[0].bidPrice shortcut)
  askPrice: number; // best ask (depth[0].askPrice shortcut)
  timestamp: number; // UTC ms (local receive time)
}

export type TickCallback = (data: TickData) => void;

export interface OrderUpdate {
  /** Identity of the broker that emitted this update ("dhan-primary-ac",
   *  "dhan-secondary-ac", "mock"). Stamped by `wireTickBus` from the source
   *  adapter; consumers pair it with `orderId` to disambiguate events
   *  when multiple adapters are wired. (B11-followup 2/3) */
  brokerId: string;
  orderId: string;
  status: OrderStatus;
  filledQuantity: number;
  averagePrice: number;
  timestamp: number; // UTC ms
  /** Super Order leg number (1=Entry, 2=Stop-Loss, 3=Target). Present on Dhan
   *  Super Order updates; undefined for plain orders. Lets reconciliation tell
   *  an SL/TP leg fill from an entry fill. */
  legNo?: number;
  /** The Super Order's entry/anchor order id (Dhan AlgoOrdNo) that links a
   *  leg update back to its parent order — matched against trade.superOrderId. */
  entryOrderId?: string;
  /** Broker's reject/cancel reason text (Dhan ReasonDescription), e.g.
   *  "Invalid IP" / "Insufficient funds". Surfaced on the REJECTED badge. */
  reason?: string;
  // ── Security context (for adopting externally-placed orders) ──────────────
  securityId?: string;
  symbol?: string;
  transactionType?: "BUY" | "SELL";
  productType?: string; // INTRADAY | CNC | MTF | MARGIN
  assetKind?: "equity" | "option";
  /** Broker order tag echoed back on the update. App-placed orders carry the
   *  "TEA-<executionId>" correlationId set at placement; externally-placed
   *  (Dhan app / other) orders carry "NA". Lets the reconciler tell an app
   *  order's fill (must wait for its trade) from a genuine external one. */
  correlationId?: string;
}

export type OrderUpdateCallback = (update: OrderUpdate) => void;

/** Result of placing a Dhan Super Order (entry + target + stop-loss legs). */
export interface SuperOrderResult {
  orderId: string; // entry/anchor id
  status: OrderResult["status"];
  message?: string;
  timestamp: number;
  /** Leg order ids if the broker returns them at placement (else learned via WS). */
  legOrderIds?: { entry?: string; stopLoss?: string; target?: string };
}

/** Which leg of a Super Order a modify/cancel targets. */
export type SuperOrderLeg = "ENTRY_LEG" | "TARGET_LEG" | "STOP_LOSS_LEG";

/** One Super Order from the broker's book: the entry + its exit legs' live status. */
export interface SuperOrderBookEntry {
  orderId: string;
  securityId: string;
  /** Entry status, e.g. TRADED / PENDING / CANCELLED. */
  status: string;
  quantity: number;
  legs: Array<{ leg: SuperOrderLeg; status: string; remainingQuantity: number; price: number }>;
}

// ─── Subscription Manager Types ────────────────────────────────

export interface SubscriptionState {
  totalSubscriptions: number;
  maxSubscriptions: number;
  instruments: Map<string, { exchange: ExchangeSegment; mode: FeedMode }>;
  wsConnected: boolean;
}

// ─── Broker Config (MongoDB document shape) ─────────────────────

export interface BrokerCredentials {
  accessToken: string;
  clientId: string;
  updatedAt: number; // UTC ms
  expiresIn: number; // ms (default 86400000 = 24h)
  status: TokenStatus;
}

/** How a new trade is sized: a fixed number of lots, a % of available capital,
 *  or a fixed ₹ amount to spend (lots calculated from it). */
export type SizingMode = "lots" | "percent" | "amount";
export interface InstrumentSizing {
  mode: SizingMode;
  value: number; // lots when "lots"; % of capital when "percent"; ₹ to spend when "amount"
}

export interface BrokerSettings {
  orderEntryOffset: number; // % below LTP for limit orders (default 1.0)
  defaultSL: number; // default stop loss % (default 2.0)
  defaultTP: number; // default target profit % (default 5.0)
  /** SL/TP source for AI-originated trades: "ai" = use the model's own SL/TP from
   *  the signal; "manual" = override with the configured defaultSL / trade-target %.
   *  Manual (UI) trades always use the configured %; this only affects AI trades.
   *  Global toggle. Default "ai" (model decides). */
  aiRiskMode: "ai" | "manual";
  orderType: OrderType; // default order type (default "LIMIT")
  productType: ProductType; // default product type (default "INTRADAY")
  dailyTargetPercent: number; // daily compounding target % (default 5.0)
  tradeTargetOptions: number; // per-trade target % for options (default 30)
  tradeTargetOther: number; // per-trade target % for equities/futures (default 2)
  /** Risk-value mode per block: "percent" (%-of-entry, default) or "fixed" (absolute ₹/points). */
  slMode: "percent" | "fixed";
  targetMode: "percent" | "fixed";
  slFixedOptions: number; // fixed SL distance, option premium ₹ (default 10)
  slFixedOther: number; // fixed SL distance, futures/others points (default 5)
  tradeTargetOptionsFixed: number; // fixed target distance, option premium ₹ (default 40)
  tradeTargetOtherFixed: number; // fixed target distance, futures/others points (default 5)
  trailingStopEnabled: boolean; // whether trailing stop is active (default false)
  trailingStopPercent: number; // trailing stop distance % from peak (default 2.0)
  /** Where the paper trailing distance comes from: "config" = fixed
   *  trailingStopPercent below the peak; "signal" = the trade's own initial
   *  (model) SL distance in rupees. Default "signal". */
  trailingDistanceSource: "config" | "signal";
  trailingActivationGatePercent: number; // % past breakeven before TSL arms (default 2.0)
  trailingActivationHoldSeconds: number; // seconds the gate must hold before TSL arms (default 10)
  /** When true, LIVE entries are placed as a Dhan Super Order (broker-enforced
   *  SL+TP+trailing) instead of a plain order. Default false (plain order) until
   *  validated live — Super Orders 404 on sandbox so there's no paper coverage. */
  useSuperOrderForLive?: boolean;
  defaultQty: number; // fallback quantity in lots (instruments not in instrumentSizing) (default 1)
  // Per-instrument default sizing for the instrument bar + quick order: fixed
  // lots or % of available capital. Keyed by instrumentLiveState key.
  instrumentSizing: {
    nifty50: InstrumentSizing;
    banknifty: InstrumentSizing;
    crudeoil: InstrumentSizing;
    naturalgas: InstrumentSizing;
  };
  // Per-instrument default STOP-LOSS override, keyed by instrumentLiveState key.
  // Interpreted in the global `slMode` (percent → %, fixed → ₹/points). 0 (or
  // absent) means "inherit the global default SL for this instrument".
  instrumentSl: {
    nifty50: number;
    banknifty: number;
    crudeoil: number;
    naturalgas: number;
  };
}

export interface BrokerConnection {
  apiStatus: ConnectionStatus;
  wsStatus: ConnectionStatus;
  lastApiCall: number | null; // UTC ms
  lastWsTick: number | null; // UTC ms
  latencyMs: number | null;
}

export interface BrokerCapabilities {
  bracketOrder: boolean;
  coverOrder: boolean;
  websocket: boolean;
  optionChain: boolean;
  gtt: boolean; // Good Till Triggered
  amo: boolean; // After Market Order
}

/**
 * Role describes which slice of the system an account services. Multiple
 * docs can share the same brokerType (e.g. two Dhan docs) but differ in role.
 *   - "trading"      → user's live trading + UI tick feed (dhan-primary-ac)
 *   - "data-and-ai"  → TFA data subscriptions + AI Live execution (dhan-secondary-ac)
 *   - "paper"        → mock adapters for paper-trading channels
 *   - "sandbox"      → Dhan sandbox token-validation only
 */
export type BrokerRole = "trading" | "data-and-ai" | "paper";

export interface BrokerConfigDoc {
  brokerId: string;
  displayName: string;
  isActive: boolean;
  isPaperBroker: boolean;
  /** Functional role. Optional for backward compat; defaults inferred from brokerId. */
  role?: BrokerRole;
  /** PAN of the account holder (audit trail for two-account setups). */
  ownerPAN?: string;
  credentials: BrokerCredentials;
  settings: BrokerSettings;
  connection: BrokerConnection;
  capabilities: BrokerCapabilities;
  // Auth sub-doc (clientId, pin, totpSecret) — written directly to MongoDB by
  // scripts/dhan-update-credentials.mjs, not declared in the schema.
  auth?: Record<string, unknown>;
}

// ─── Day OHLC snapshot ──────────────────────────────────────────

/** Current-day OHLC + last price for one instrument (Dhan /marketfeed/ohlc). */
export interface OhlcQuote {
  lastPrice: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

/** Batched OHLC result keyed by exchange segment → securityId → quote. */
export type OhlcQuoteResult = Record<string, Record<string, OhlcQuote>>;

// ─── Broker Adapter Interface ───────────────────────────────────

export interface BrokerAdapter {
  /** Unique broker identifier (e.g. "dhan-primary-ac", "mock") */
  readonly brokerId: string;

  /** Human-readable name (e.g. "Dhan", "Paper Trading") */
  readonly displayName: string;

  // ── Auth ──────────────────────────────────────────────────────
  /** Validate the stored access token. Returns validity and optional expiry. */
  validateToken(): Promise<{ valid: boolean; expiresAt?: number }>;

  /** Update the access token (and optionally client ID). */
  updateToken(token: string, clientId?: string): Promise<void>;

  // ── Orders ────────────────────────────────────────────────────
  /** Place a new order. Returns orderId and status. */
  placeOrder(params: OrderParams): Promise<OrderResult>;

  /** Modify a pending order. */
  modifyOrder(orderId: string, params: ModifyParams): Promise<OrderResult>;

  /** Cancel a pending order. */
  cancelOrder(orderId: string): Promise<OrderResult>;

  // ── Super Orders (optional — broker-enforced SL/TP/trailing) ──────────
  /** Place a Super Order: entry + target + stop-loss (optionally trailing).
   *  Optional — only brokers that support it (Dhan live) implement it; callers
   *  must feature-detect before use. */
  placeSuperOrder?(params: OrderParams): Promise<SuperOrderResult>;
  /** Modify one leg of an active Super Order (targetPrice / stopLossPrice /
   *  trailingJump). */
  modifySuperOrderLeg?(
    orderId: string,
    leg: SuperOrderLeg,
    params: { targetPrice?: number; stopLossPrice?: number; trailingJump?: number },
  ): Promise<OrderResult>;
  /** Cancel a Super Order (a specific leg, or the whole order if leg omitted). */
  cancelSuperOrder?(orderId: string, leg?: SuperOrderLeg): Promise<OrderResult>;
  /** Today's Super Order book with each leg's status (read-only). */
  listSuperOrders?(): Promise<SuperOrderBookEntry[]>;

  /** Exit all open positions and cancel all pending orders. */
  exitAll(): Promise<OrderResult[]>;

  /** Get all orders for the current session. */
  getOrderBook(): Promise<Order[]>;

  /** Get status of a specific order. */
  getOrderStatus(orderId: string): Promise<Order>;

  /** Get all executed trades for the current session. */
  getTradeBook(): Promise<Trade[]>;

  // ── Positions & Funds ─────────────────────────────────────────
  /** Get all current positions. */
  getPositions(): Promise<Position[]>;

  /** Get margin/fund information. */
  getMargin(): Promise<MarginInfo>;

  /** Required margin for a hypothetical order (leverage-aware). Optional — not
   *  every adapter supports it; callers fall back to full value when absent. */
  getOrderMargin?(params: OrderMarginParams): Promise<OrderMarginResult>;

  // ── Market Data ───────────────────────────────────────────────
  /** Get scrip master (instrument list) for an exchange. */
  getScripMaster(exchange: string): Promise<Instrument[]>;

  /** Get available expiry dates for an underlying. */
  getExpiryList(underlying: string, exchangeSegment?: string): Promise<string[]>;

  /** Get lot size for an underlying symbol (e.g., NIFTY, BANKNIFTY, CRUDEOIL). */
  getLotSize(symbol: string): Promise<number>;

  /** Get option chain data for an underlying + expiry. */
  getOptionChain(underlying: string, expiry: string, exchangeSegment?: string): Promise<OptionChainData>;

  /**
   * Get current-day OHLC snapshot for a batch of instruments, grouped by
   * exchange segment (e.g. `{ IDX_I: [13, 25], MCX_COMM: [12345] }`).
   * Optional — only adapters backed by a real quote API implement it.
   */
  getOhlcQuote?(request: Record<string, number[]>): Promise<OhlcQuoteResult>;

  /** Get intraday OHLCV candle data (1/5/15/25/60 min intervals, max 90 days per call). */
  getIntradayData(params: IntradayDataParams): Promise<CandleData>;

  /** Get daily historical OHLCV candle data (available back to inception). */
  getHistoricalData(params: HistoricalDataParams): Promise<CandleData>;

  // ── Scrip Master Helpers (optional — implemented by adapters with local cache) ──
  /** Get scrip master cache status. */
  getScripMasterStatus?(): ScripMasterStatusResult;

  /** Force refresh the scrip master cache. */
  refreshScripMaster?(): Promise<ScripMasterStatusResult>;

  /** Lookup a single security from the scrip master cache. */
  lookupSecurity?(params: SecurityLookupParams): SecurityLookupResult | null;

  /** Get expiry dates from the scrip master cache (not Dhan API). */
  getScripExpiryDates?(symbol: string, exchange?: string, instrumentName?: string): string[];

  /** Resolve nearest-month MCX FUTCOM security ID. */
  resolveMCXFutcom?(symbol: string): Promise<SecurityLookupResult | null> | SecurityLookupResult | null;

  // ── Real-time (WebSocket) ─────────────────────────────────────
  /** Subscribe to live tick data for instruments. Mode: ticker (LTP only), quote (OHLCV+OI), full (+ depth). */
  subscribeLTP(instruments: SubscribeParams[], callback: TickCallback): void;

  /** Unsubscribe from tick data updates. */
  unsubscribeLTP(instruments: SubscribeParams[]): void;

  /** Subscribe to real-time order status updates. */
  onOrderUpdate(callback: OrderUpdateCallback): void;

  /** Get current subscription state (count, instruments, ws status). */
  getSubscriptionState?(): SubscriptionState;

  /** Connect the WebSocket feed (called automatically by connect(), or manually for reconnect). */
  connectFeed?(): Promise<void>;

  /** Disconnect the WebSocket feed without disconnecting the adapter. */
  disconnectFeed?(): Promise<void>;

  // ── Lifecycle ─────────────────────────────────────────────────
  /** Initialize the adapter (validate token, connect WebSocket, etc.). */
  connect(): Promise<void>;

  /** Gracefully shut down the adapter. */
  disconnect(): Promise<void>;

  // ── Emergency ─────────────────────────────────────────────────
  /** Kill switch: cancel all orders, close all positions, block trading. */
  killSwitch(
    action: "ACTIVATE" | "DEACTIVATE"
  ): Promise<{ status: string; message?: string }>;
}

// ─── Scrip Master Helper Types ─────────────────────────────────

export interface ScripMasterStatusResult {
  isLoaded: boolean;
  recordCount: number;
  lastDownload: number; // UTC ms
  downloadTimeMs: number;
  derivativeCount?: number;
  exchanges?: string[];
  message?: string;
}

export interface SecurityLookupParams {
  symbol: string;
  expiry?: string;
  strike?: number;
  optionType?: string;
  exchange?: string;
  instrumentName?: string;
}

export interface SecurityLookupResult {
  securityId: string;
  tradingSymbol: string;
  customSymbol: string;
  lotSize: number;
  exchange: string;
  instrumentName: string;
  expiryDate: string;
  strikePrice: number;
  optionType: string;
}

// ─── Broker Service Status ──────────────────────────────────────

export interface BrokerServiceStatus {
  activeBrokerId: string | null;
  activeBrokerName: string | null;
  tokenStatus: TokenStatus;
  apiStatus: ConnectionStatus;
  wsStatus: ConnectionStatus;
  killSwitchActive: boolean;
  registeredAdapters: string[];
}
