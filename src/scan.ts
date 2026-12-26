import {
  duration,
  type Exchange,
  exchanges,
  fetchCandles,
  fixtureCandles,
  market,
  minutes,
  type Timeframe,
  validateBars,
} from "./candles.js";
import {
  analyzeBreakout,
  atr,
  type Candle,
  detectPatterns,
  levels,
  type Pattern,
} from "./engine.js";

export interface ScanOptions {
  symbols: readonly string[];
  timeframes: readonly Timeframe[];
  exchanges?: readonly Exchange[];
  minRvol?: number;
  lookback?: number;
  breakoutsOnly?: boolean;
  fixture?: boolean;
}
interface Series {
  exchange: Exchange;
  symbol: string;
  timeframe: Timeframe;
}
export interface Signal extends Series, Pattern {
  market: string;
  time: string;
  entry: number;
  atr: number;
  stop: number;
  target: number;
  rvol: number | null;
  zScore: number | null;
  upper: number;
  lower: number;
  alignment: number | null;
  consensus: number;
  score: number;
}
export interface ScanResult {
  fixture: boolean;
  signals: Signal[];
  errors: (Series & { message: string })[];
}
export type CandleSource = (
  exchange: Exchange,
  symbol: string,
  timeframe: Timeframe,
  count: number,
) => Promise<Candle[]>;

export async function scan(
  options: ScanOptions,
  source: CandleSource = fetchCandles,
): Promise<ScanResult> {
  const { lookback = 20, minRvol = options.breakoutsOnly ? 1 : 0, fixture = false } = options;
  const symbols = [...new Set(options.symbols)],
    frames = [...new Set(options.timeframes)],
    venues = [...new Set(options.exchanges ?? exchanges)];
  if (
    !symbols.length ||
    !frames.length ||
    !venues.length ||
    frames.some((tf) => !Object.hasOwn(minutes, tf))
  )
    throw Error("Select symbols, venues and supported timeframes");
  if (
    !Number.isInteger(lookback) ||
    lookback < 2 ||
    lookback > 288 ||
    !Number.isFinite(minRvol) ||
    minRvol < 0
  )
    throw Error("Expected lookback 2–288 and nonnegative minimum RVOL");
  for (const ex of venues) for (const symbol of symbols) market(ex, symbol);
  const count = Math.max(60, lookback + 1);
  // One in-flight request per venue. Keep failures local to each series.
  const results = await Promise.all(
    venues.map(async (exchange) => {
      const signals: Signal[] = [],
        errors: ScanResult["errors"] = [];
      for (const symbol of symbols) {
        const series = new Map<Timeframe, Candle[]>();
        for (const timeframe of frames) {
          try {
            const bars = fixture
              ? fixtureCandles(symbol, timeframe, count)
              : await source(exchange, symbol, timeframe, count);
            validateBars(bars);
            if (bars.length <= Math.max(14, lookback)) throw Error();
            series.set(timeframe, bars);
          } catch {
            errors.push({
              exchange,
              symbol,
              timeframe,
              message: "Unavailable, invalid or insufficient closed candles",
            });
          }
        }
        for (const [timeframe, bars] of series) {
          const { direction, ...volume } = analyzeBreakout(bars, lookback);
          if (minRvol > 0 && (volume.rvol ?? 0) < minRvol) continue;
          const patterns = options.breakoutsOnly ? [] : detectPatterns(bars);
          if (direction) patterns.push({ name: "donchian", direction });
          const last = bars[bars.length - 1],
            entry = last.close,
            volatility = atr(bars);
          const end = last.time + duration(timeframe);
          const trends = [];
          for (const [higher, history] of series) {
            if (duration(higher) <= duration(timeframe)) continue;
            const known = history.filter((c) => c.time + duration(higher) <= end);
            if (known.length >= 10)
              trends.push(
                Math.sign(known[known.length - 1].close - known[known.length - 10].close),
              );
          }
          for (const pattern of patterns) {
            const aligned = trends.filter(
              (t) => t === (pattern.direction === "bullish" ? 1 : -1),
            ).length;
            const alignment = trends.length ? Math.round((aligned * 100) / trends.length) : null;
            signals.push({
              exchange,
              symbol,
              market:
                exchange === "hyperliquid"
                  ? `${market(exchange, symbol)}-PERP`
                  : market(exchange, symbol),
              timeframe,
              time: new Date(end).toISOString(),
              ...pattern,
              entry,
              atr: volatility,
              ...levels(entry, volatility, pattern.direction),
              ...volume,
              alignment,
              consensus: 0,
              score: 0,
            });
          }
        }
      }
      return { signals, errors };
    }),
  );
  const signals = results.flatMap((r) => r.signals);
  const groups = new Map<string, Set<Exchange>>();
  const key = (s: Signal) => [s.symbol, s.timeframe, s.time, s.name, s.direction].join("|");
  for (const s of signals) {
    const group = groups.get(key(s)) ?? new Set();
    group.add(s.exchange);
    groups.set(key(s), group);
  }
  for (const s of signals) {
    s.consensus = groups.get(key(s))?.size ?? 1;
    s.score = Number(
      (s.consensus * 5 + (s.alignment ?? 0) * 0.3 + Math.min(s.rvol ?? 0, 4) * 5).toFixed(2),
    );
  }
  signals.sort((a, b) => b.score - a.score);
  return { fixture, signals, errors: results.flatMap((r) => r.errors) };
}
