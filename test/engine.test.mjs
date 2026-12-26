import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeBreakout,
  atr,
  detectPatterns,
  exchanges,
  fixtureCandles,
  formatCsv,
  levels,
  scan,
} from "../dist/index.js";

const c = (open, close, high = Math.max(open, close), low = Math.min(open, close), volume = 1) => ({
  open,
  close,
  high,
  low,
  volume,
  time: 0,
});
for (const [name, bars] of [
  ["bullish-engulfing", [c(10, 8), c(7, 11)]],
  ["bearish-engulfing", [c(8, 10), c(11, 7)]],
  ["hammer", [c(9, 10, 10, 5)]],
  ["shooting-star", [c(10, 9, 14)]],
  ["pin-bar", [c(10, 10, 11, 5)]],
  ["inside-bar-breakout", [c(5, 11), c(7, 9), c(8, 12)]],
  ["morning-star", [c(10, 6), c(6, 5.5), c(6, 9)]],
  ["evening-star", [c(6, 10), c(10, 10.5), c(10, 7)]],
]) {
  test(name, () => assert.ok(detectPatterns(bars).some((p) => p.name === name)));
}
test("strict boundaries, directions and flat bars", () => {
  assert.deepEqual(detectPatterns([c(5, 5)]), []);
  assert.deepEqual(detectPatterns([c(5, 11), c(7, 9), c(8, 11)]), []);
  assert.deepEqual(detectPatterns([c(5, 11), c(7, 9), c(8, 4)]), [
    { name: "inside-bar-breakout", direction: "bearish" },
  ]);
});
test("prior volume population and Donchian exclude trigger", () => {
  const bars = [c(4, 6), c(4, 5, 7, 3, 3), c(5, 8, 9, 4, 5)];
  assert.deepEqual(analyzeBreakout(bars, 2), {
    upper: 7,
    lower: 3,
    direction: "bullish",
    rvol: 2.5,
    zScore: 3,
  });
  assert.equal(analyzeBreakout([...bars, c(4, 1)], 2).direction, "bearish");
  assert.equal(analyzeBreakout([c(3, 5), c(3, 5), c(4, 5)], 2).direction, null);
  assert.equal(analyzeBreakout([c(3, 5), c(3, 5), c(4, 5)], 2).zScore, null);
  assert.throws(() => analyzeBreakout(bars, 3));
});
test("ATR includes gaps, risk levels reverse for shorts", () => {
  assert.equal(atr([c(3, 4), c(7, 8), c(8, 10)], 2), 3);
  assert.deepEqual(levels(100, 2, "bearish", 1.5), { stop: 103, target: 94 });
});
test("fixture scan ranks distinct venue consensus and aligns higher frames", async () => {
  const options = {
    symbols: ["BTC/USDT"],
    timeframes: ["15m", "1h", "4h"],
    fixture: true,
    breakoutsOnly: true,
  };
  const { signals, errors } = await scan(options);
  assert.deepEqual(errors, []);
  assert.equal(signals.length, 30);
  assert.equal(signals[0].consensus, exchanges.length);
  assert.equal(signals.find((s) => s.timeframe === "15m").alignment, 100);
  assert.equal((await scan({ ...options, minRvol: 10 })).signals.length, 0);
});
test("failed venue isolated, duplicate venues counted once, no exception details", async () => {
  const result = await scan(
    {
      symbols: ["ETH/USDT"],
      timeframes: ["1h"],
      exchanges: ["kucoin", "binance", "binance"],
      breakoutsOnly: true,
    },
    async (venue, symbol, tf) => {
      if (venue === "kucoin") throw Error("hidden details");
      return fixtureCandles(symbol, tf);
    },
  );
  assert.equal(result.errors.length, 1);
  assert.equal(result.signals[0].consensus, 1);
  assert.doesNotMatch(JSON.stringify(result), /hidden/);
});
test("CSV quotes delimiters and neutralizes spreadsheet formulas", () => {
  const csv = formatCsv([
    { a: "=2+2", b: " +3", c: "-4", d: "@user", e: 'hi,"yo"', f: -2, g: "\tcmd" },
  ]);
  assert.equal(csv, 'a,b,c,d,e,f,g\r\n\'=2+2,\' +3,\'-4,\'@user,"hi,""yo""",-2,\'\tcmd');
});
test("volume confirmation handles zero baselines and low volume", async () => {
  const options = {
    symbols: ["BTC/USDT"],
    timeframes: ["1h"],
    exchanges: ["htx"],
    breakoutsOnly: true,
  };
  const bars = fixtureCandles("BTC/USDT", "1h");
  bars.at(-1).volume = 50;
  assert.equal((await scan(options, async () => bars)).signals.length, 0);
  assert.equal((await scan({ ...options, minRvol: 0 }, async () => bars)).signals.length, 1);
  for (const bar of bars) bar.volume = 0;
  assert.equal(analyzeBreakout(bars).rvol, null);
  assert.equal((await scan(options, async () => bars)).signals.length, 0);
});
test("staggered closes never confirm each other and future higher candles cannot affect alignment", async () => {
  const options = {
    symbols: ["ETH/USDT"],
    exchanges: ["binance", "okx", "bybit"],
    timeframes: ["15m", "1h"],
    breakoutsOnly: true,
  };
  const { signals } = await scan(options, async (ex, symbol, tf) => {
    const bars = fixtureCandles(symbol, tf);
    if (ex === "bybit" && tf === "15m") for (const bar of bars) bar.time -= 900000;
    if (tf === "1h") {
      const last = bars.at(-1);
      last.close = last.low = 1000;
    }
    return bars;
  });
  assert.equal(signals.find((s) => s.exchange === "bybit" && s.timeframe === "15m").consensus, 1);
  assert.equal(signals.find((s) => s.exchange === "bybit" && s.timeframe === "15m").alignment, 100);
  assert.equal(signals.find((s) => s.exchange === "binance" && s.timeframe === "15m").alignment, 0);
  assert.ok(signals.every((s, i) => i === 0 || signals[i - 1].score >= s.score));
});
