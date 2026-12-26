import {
  Binance,
  Bitget,
  Bybit,
  Coinbase,
  Gate,
  HTX,
  Hyperliquid,
  Kraken,
  Kucoin,
  network,
  OKX,
} from "./clients.js";
import type { Candle } from "./engine.js";
export const exchanges = Object.freeze([
  "gateio",
  "kucoin",
  "coinbase",
  "hyperliquid",
  "kraken",
  "htx",
  "binance",
  "bybit",
  "okx",
  "bitget",
] as const);
export type Exchange = (typeof exchanges)[number];
export const minutes = Object.freeze({
  "5m": 5,
  "15m": 15,
  "1h": 60,
  "4h": 240,
  "1d": 1440,
} as const);
export type Timeframe = keyof typeof minutes;
export const duration = (tf: Timeframe) => minutes[tf] * 60_000;

export function market(exchange: Exchange, symbol: string) {
  if (
    !exchanges.includes(exchange) ||
    typeof symbol !== "string" ||
    !/^[A-Z0-9]{1,20}\/(USD|USDC|USDT)$/.test(symbol)
  )
    throw Error("Expected a supported exchange and BASE/USD, BASE/USDT or BASE/USDC");
  switch (exchange) {
    case "hyperliquid":
      return symbol.split("/")[0];
    case "kraken":
      return symbol.replace(/^BTC\//, "XBT/").replace("/", "");
    case "gateio":
      return symbol.replace("/", "_");
    case "kucoin":
    case "okx":
    case "coinbase":
      return symbol.replace("/", "-");
    case "htx":
      return symbol.replace("/", "").toLowerCase();
    default:
      return symbol.replace("/", "");
  }
}

const kucoinIntervals = {
  "5m": "5min",
  "15m": "15min",
  "1h": "1hour",
  "4h": "4hour",
  "1d": "1day",
} as const;
const coinbaseIntervals = {
  "5m": "FIVE_MINUTE",
  "15m": "FIFTEEN_MINUTE",
  "1h": "ONE_HOUR",
  "4h": "FOUR_HOUR",
  "1d": "ONE_DAY",
} as const;
const bybitIntervals = { "5m": "5", "15m": "15", "1h": "60", "4h": "240", "1d": "D" } as const;
const bitgetIntervals = {
  "5m": "5min",
  "15m": "15min",
  "1h": "1h",
  "4h": "4h",
  "1d": "1Dutc",
} as const;
const okxIntervals = { "5m": "5m", "15m": "15m", "1h": "1H", "4h": "4H", "1d": "1Dutc" };
type Raw = string | number;
function bar(time: Raw, open: Raw, high: Raw, low: Raw, close: Raw, volume: Raw): Candle {
  const values = [time, open, high, low, close, volume];
  if (
    values.some(
      (v) =>
        !(typeof v === "number" || (typeof v === "string" && v.trim())) ||
        !Number.isFinite(Number(v)),
    )
  )
    throw Error("Invalid OHLCV");
  return { time: +time, open: +open, high: +high, low: +low, close: +close, volume: +volume };
}
const standard = ([t, o, h, l, c, v]: readonly Raw[]) => bar(t, o, h, l, c, v);
const seconds = (ms: number) => Math.floor(ms / 1000);
type Request = (
  symbol: string,
  tf: Timeframe,
  limit: number,
  start: number,
  end: number,
) => Promise<Candle[]>;
const requests: Record<Exchange, Request> = {
  gateio: async (currency_pair, interval, limit) =>
    (await new Gate({}, network).getSpotCandles({ currency_pair, interval, limit }))
      .filter((row) => String(row[7]) !== "false")
      .map(([t, , c, h, l, o, v]) => bar(+t * 1000, o, h, l, c, v)),
  kucoin: async (symbol, tf, _, start, end) =>
    (
      await new Kucoin({}, network).getKlines({
        symbol,
        type: kucoinIntervals[tf],
        startAt: seconds(start),
        endAt: seconds(end),
      })
    ).data.map(([t, o, c, h, l, v]) => bar(+t * 1000, o, h, l, c, v)),
  coinbase: async (product_id, tf, limit, start, end) =>
    (
      await new Coinbase({}, network).getPublicProductCandles({
        product_id,
        granularity: coinbaseIntervals[tf],
        start: String(seconds(start)),
        end: String(seconds(end)),
        limit,
      })
    ).candles.map((c) => bar(+c.start * 1000, c.open, c.high, c.low, c.close, c.volume)),
  hyperliquid: async (coin, interval, _, startTime, endTime) =>
    (await new Hyperliquid({}, network).getCandles({ coin, interval, startTime, endTime })).map(
      (c) => bar(c.t, c.o, c.h, c.l, c.c, c.v),
    ),
  kraken: async (pair, tf, _, start) => {
    const { result } = await new Kraken({}, network).getCandles({
      pair,
      interval: minutes[tf],
      since: seconds(start),
    });
    const rows = Object.values(result).find((v) => Array.isArray(v));
    if (!rows) throw Error("Missing Kraken candles");
    return rows.slice(0, -1).map(([t, o, h, l, c, , v]) => bar(t * 1000, o, h, l, c, v));
  },
  htx: async (symbol, tf, size) =>
    (
      await new HTX({}, network).getKlines({
        symbol,
        period: tf === "1h" ? "60min" : kucoinIntervals[tf],
        size,
      })
    ).data.map((c) => bar(c.id * 1000, c.open, c.high, c.low, c.close, c.amount)),
  binance: async (symbol, interval, limit) =>
    (await new Binance({}, network).getKlines({ symbol, interval, limit })).map(standard),
  bybit: async (symbol, tf, limit) =>
    (
      await new Bybit({}, network).getKline({
        category: "spot",
        symbol,
        interval: bybitIntervals[tf],
        limit,
      })
    ).result.list.map(standard),
  okx: async (instId, tf, n) =>
    (await new OKX({}, network).getCandles({ instId, bar: okxIntervals[tf], limit: String(n) }))
      .filter((r) => String(r[8]) === "1")
      .map(standard),
  bitget: async (symbol, tf, n) =>
    (
      await new Bitget({}, network).getSpotCandles({
        symbol,
        granularity: bitgetIntervals[tf],
        limit: String(n),
      })
    ).data.map(standard),
};

export function validateBars(bars: readonly Candle[]) {
  let previous = -1;
  for (const { time, open, high, low, close, volume } of bars) {
    if (
      !Number.isSafeInteger(time) ||
      time <= previous ||
      ![open, high, low, close, volume].every(Number.isFinite) ||
      low <= 0 ||
      low > Math.min(open, close) ||
      high < Math.max(open, close) ||
      volume < 0
    )
      throw Error("Invalid candle series");
    previous = time;
  }
}

export async function fetchCandles(
  exchange: Exchange,
  symbol: string,
  tf: Timeframe,
  limit = 60,
): Promise<Candle[]> {
  const id = market(exchange, symbol);
  if (!Object.hasOwn(minutes, tf) || !Number.isInteger(limit) || limit < 1 || limit > 290)
    throw Error("Invalid timeframe or limit (1–290)");
  const now = Date.now(),
    step = duration(tf),
    count = limit + 2;
  try {
    const raw = await requests[exchange](id, tf, count, now - count * step, now);
    const closed = new Map(raw.filter((c) => c.time + step <= now).map((c) => [c.time, c]));
    const bars = [...closed.values()].sort((a, b) => a.time - b.time).slice(-limit);
    validateBars(bars);
    if (!bars.length) throw Error();
    return bars;
  } catch {
    throw Error(`No valid closed candles for ${exchange} ${symbol} ${tf}`);
  }
}
export type CandleAdapter = (symbol: string, tf: Timeframe, limit?: number) => Promise<Candle[]>;
export const adapters = Object.freeze(
  Object.fromEntries(exchanges.map((ex) => [ex, fetchCandles.bind(null, ex)])) as Record<
    Exchange,
    CandleAdapter
  >,
);

export function fixtureCandles(symbol: string, tf: Timeframe, count = 60): Candle[] {
  const step = duration(tf);
  const unit = symbol.startsWith("BTC/") ? 100 : 10;
  return Array.from({ length: count }, (_, i) => {
    const time = Date.UTC(2026, 0, 1) - (count - i) * step;
    const open = (500 + i - count) * unit;
    if (i === count - 1)
      return {
        time,
        open: open - 2 * unit,
        high: open + 5 * unit,
        low: open - 2 * unit,
        close: open + 4 * unit,
        volume: 300,
      };
    return {
      time,
      open,
      high: open + unit,
      low: open - unit,
      close: open + (i === count - 2 ? -0.5 : 0.5) * unit,
      volume: i % 2 ? 110 : 90,
    };
  });
}
