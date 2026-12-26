export interface Candle {
  /** Opening timestamp in Unix milliseconds */
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}
export type Direction = "bullish" | "bearish";
export type PatternName =
  | "bullish-engulfing"
  | "bearish-engulfing"
  | "hammer"
  | "shooting-star"
  | "pin-bar"
  | "inside-bar-breakout"
  | "morning-star"
  | "evening-star"
  | "donchian";
export interface Pattern {
  name: PatternName;
  direction: Direction;
}
const body = (c: Candle) => Math.abs(c.close - c.open);

export function detectPatterns(bars: readonly Candle[]): Pattern[] {
  const [a, b, c] = [bars.at(-3), bars.at(-2), bars.at(-1)];
  if (!c) return [];
  const found: Pattern[] = [];
  const add = (name: PatternName, direction: Direction) => found.push({ name, direction });
  const size = body(c),
    range = c.high - c.low;
  const upper = c.high - Math.max(c.open, c.close),
    lower = Math.min(c.open, c.close) - c.low;
  if (size > 0 && lower >= 2 * size && upper <= size / 2) add("hammer", "bullish");
  if (size > 0 && upper >= 2 * size && lower <= size / 2) add("shooting-star", "bearish");
  if (range > 0 && Math.max(upper, lower) >= (range * 2) / 3 && size <= range / 3)
    add("pin-bar", lower > upper ? "bullish" : "bearish");
  if (!b) return found;
  if (b.close < b.open && c.open <= b.close && c.close >= b.open && size > body(b))
    add("bullish-engulfing", "bullish");
  if (b.close > b.open && c.open >= b.close && c.close <= b.open && size > body(b))
    add("bearish-engulfing", "bearish");
  if (!a) return found;
  if (b.high < a.high && b.low > a.low) {
    if (c.close > a.high) add("inside-bar-breakout", "bullish");
    if (c.close < a.low) add("inside-bar-breakout", "bearish");
  }
  const middle = (a.open + a.close) / 2;
  if (body(b) <= body(a) / 3 && size >= body(a) / 2) {
    if (
      a.open > a.close &&
      Math.max(b.open, b.close) <= a.close &&
      c.close > c.open &&
      c.close > middle
    )
      add("morning-star", "bullish");
    if (
      a.open < a.close &&
      Math.min(b.open, b.close) >= a.close &&
      c.close < c.open &&
      c.close < middle
    )
      add("evening-star", "bearish");
  }
  return found;
}

function checkWindow(bars: readonly Candle[], period: number) {
  if (!Number.isInteger(period) || period < 1 || bars.length <= period)
    throw Error("Invalid window or insufficient closed candles");
}

export function analyzeBreakout(bars: readonly Candle[], lookback = 20) {
  checkWindow(bars, lookback);
  const prior = bars.slice(-1 - lookback, -1),
    current = bars[bars.length - 1];
  const upper = Math.max(...prior.map((c) => c.high)),
    lower = Math.min(...prior.map((c) => c.low));
  const mean = prior.reduce((sum, c) => sum + c.volume, 0) / lookback;
  const sd = Math.sqrt(prior.reduce((sum, c) => sum + (c.volume - mean) ** 2, 0) / lookback);
  const direction: Direction | null =
    current.close > upper ? "bullish" : current.close < lower ? "bearish" : null;
  return {
    upper,
    lower,
    direction,
    rvol: mean ? current.volume / mean : null,
    zScore: sd ? (current.volume - mean) / sd : null,
  };
}

export function atr(bars: readonly Candle[], period = 14) {
  checkWindow(bars, period);
  let sum = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const c = bars[i],
      prev = bars[i - 1].close;
    sum += Math.max(c.high, prev) - Math.min(c.low, prev);
  }
  return sum / period;
}

export function levels(entry: number, volatility: number, direction: Direction, stopAtr = 1.5) {
  const risk = volatility * stopAtr * (direction === "bullish" ? 1 : -1);
  return { stop: entry - risk, target: entry + 2 * risk };
}
