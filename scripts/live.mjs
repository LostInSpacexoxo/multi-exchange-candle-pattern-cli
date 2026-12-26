if (process.env.RUN_LIVE_TESTS !== "1") {
  console.error("Set RUN_LIVE_TESTS=1 to enable public network requests.");
  process.exit(1);
}
const { exchanges, fetchCandles } = await import("../dist/candles.js");
const results = await Promise.all(
  exchanges.map(async (exchange) => {
    const pair =
      exchange === "coinbase" || exchange === "kraken" || exchange === "hyperliquid"
        ? "BTC/USD"
        : "BTC/USDT";
    try {
      const bars = await fetchCandles(exchange, pair, "1h", 30);
      if (bars.length < 21 || Date.now() - bars.at(-1).time >= 7200000) throw Error();
      return `PASS ${exchange} ${pair} ${bars.length} closed candles`;
    } catch {
      process.exitCode = 1;
      return `FAIL ${exchange} ${pair} missing, stale or invalid 1h candles`;
    }
  }),
);
console.log(results.join("\n"));
console.log(
  `${results.filter((r) => r.startsWith("PASS")).length}/${exchanges.length} public adapters passed`,
);
