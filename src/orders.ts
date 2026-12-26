import { Decimal } from "decimal.js";
import {
  duration,
  type Exchange,
  fetchCandles,
  fixtureCandles,
  market,
  minutes,
  type Timeframe,
} from "./candles.js";
import { atr, levels } from "./engine.js";
import { caps, type RecordEntry, reserve, withJournal } from "./journal.js";
import { type Entry, trader, validId } from "./trading.js";

export type { Entry };
export { caps };

export const hyperliquidNotice =
  "Hyperliquid trades perpetuals. The SDK attempts SIEBLY referral, applies a 0.1% builder fee when approved and may request approval with a main wallet.";
interface OrderMarket {
  exchange: Exchange;
  symbol: string;
}
export interface OrderOptions extends OrderMarket {
  side: Entry["side"];
  notionalUsd: number;
  stopAtr?: number;
  timeframe?: Timeframe;
  fixture?: boolean;
}
function check(options: OrderOptions) {
  const { exchange, symbol, side, notionalUsd, stopAtr = 1.5, timeframe = "1h" } = options;
  market(exchange, symbol);
  if (side !== "buy" && side !== "sell") throw Error("Expected buy or sell");
  if (!Object.hasOwn(minutes, timeframe) || !Number.isFinite(stopAtr) || stopAtr <= 0)
    throw Error("Invalid timeframe or stop ATR");
  if (
    !Number.isFinite(notionalUsd) ||
    notionalUsd < 0.01 ||
    notionalUsd > caps.perOrderUsd ||
    new Decimal(notionalUsd).decimalPlaces() > 2
  )
    throw Error(`Notional must be USD 0.01–${caps.perOrderUsd} in whole cents`);
}

export async function planOrder(options: OrderOptions) {
  const {
    exchange,
    symbol,
    side,
    notionalUsd,
    timeframe = "1h",
    fixture = false,
    stopAtr = 1.5,
  } = options;
  check(options);
  const bars = fixture
    ? fixtureCandles(symbol, timeframe)
    : await fetchCandles(exchange, symbol, timeframe);
  const last = bars[bars.length - 1];
  if (!fixture && Date.now() - last.time >= 2 * duration(timeframe))
    throw Error("Stale market data");
  const price = new Decimal(last.close);
  const decimals = symbol.startsWith("BTC/") ? 5 : symbol.startsWith("ETH/") ? 4 : 6;
  const size = new Decimal(notionalUsd).div(price).toDecimalPlaces(decimals, Decimal.ROUND_DOWN);
  if (size.lte(0) || size.times(price).gt(notionalUsd)) throw Error("Unrepresentable order size");
  const volatility = atr(bars);
  const { stop, target } = levels(
    last.close,
    volatility,
    side === "buy" ? "bullish" : "bearish",
    stopAtr,
  );
  if (![stop, target].every((p) => Number.isFinite(p) && p > 0 && p !== last.close))
    throw Error("Unsafe exit levels");
  const entry: Entry = { type: "limit", side, price: price.toFixed(), quantity: size.toFixed() };
  const exitSide: Entry["side"] = side === "buy" ? "sell" : "buy";
  return {
    dryRun: true as const,
    fixture,
    exchange,
    symbol,
    market:
      exchange === "hyperliquid" ? `${market(exchange, symbol)}-PERP` : market(exchange, symbol),
    timeframe,
    notionalUsd,
    atr: volatility,
    entry,
    exits: {
      templateOnly: true as const,
      side: exitSide,
      quantity: entry.quantity,
      stopLoss: stop,
      takeProfitLimit: target,
    },
    caps,
  };
}

function connect(exchange: Exchange, symbol: string) {
  try {
    return trader(exchange, symbol);
  } catch (error) {
    if (error instanceof Error && /^Missing [A-Z_]+$/.test(error.message)) throw error;
    throw Error("Unable to initialize signed client");
  }
}
export async function executeOrder(options: OrderOptions & { live?: boolean }) {
  // Snapshot inputs before any asynchronous work. Never accept a caller-provided price or plan.
  const request = { ...options };
  if (request.live !== true) return planOrder(request);
  if (request.fixture) throw Error("Live orders forbid fixtures");
  check(request);
  const { exchange, symbol, notionalUsd } = request;
  const client = connect(exchange, symbol);
  return withJournal(async (rows, save) => {
    const plan = await planOrder(request);
    const row: RecordEntry = {
      exchange,
      symbol,
      owner: client.owner,
      at: Date.now(),
      cents: Math.round(notionalUsd * 100),
      status: "pending",
    };
    reserve(rows, row);
    save();
    try {
      const result = await client.submit(plan.entry);
      row.id = result.id;
      row.status = result.filled ? "filled" : "open";
      save();
      return { ...plan, dryRun: false as const, orderId: row.id, status: row.status };
    } catch {
      throw Error(
        "Submission unconfirmed. Reservation retained. Reconcile with venue before retrying.",
      );
    }
  });
}

export interface CancelOptions extends OrderMarket {
  orderId: string;
  live?: boolean;
}
export const cancelOrder = (options: CancelOptions) => ownedAction(options, "cancel");
export const reconcileOrder = (options: CancelOptions) => ownedAction(options, "reconcile");
async function ownedAction(
  { exchange, symbol, orderId, live }: CancelOptions,
  action: "cancel" | "reconcile",
) {
  market(exchange, symbol);
  if (!validId(orderId)) throw Error("Invalid order ID");
  const result = { exchange, symbol, orderId, action };
  if (live !== true) return { ...result, dryRun: true };
  const client = connect(exchange, symbol);
  return withJournal(async (rows, save) => {
    const row = rows.find(
      (r) =>
        r.owner === client.owner &&
        r.exchange === exchange &&
        r.symbol === symbol &&
        r.id === orderId &&
        (r.status === "open" || (action === "reconcile" && r.status === "cancel-requested")),
    );
    if (!row) throw Error("No matching owned open order");
    if (action === "reconcile") {
      const closed = await client.closed(orderId).catch(() => false);
      if (!closed) throw Error("Terminal status unconfirmed. Reservation retained.");
      row.status = "closed";
      save();
      return { ...result, dryRun: false, status: row.status };
    }
    try {
      if (!(await client.cancel(orderId))) throw Error();
      // An asynchronous acknowledgement cannot release an open-order slot.
      row.status = ["binance", "gateio", "kraken", "hyperliquid"].includes(exchange)
        ? "cancelled"
        : "cancel-requested";
      save();
      return { ...result, dryRun: false, status: row.status };
    } catch {
      throw Error("Cancellation unconfirmed. Check order at venue.");
    }
  });
}
