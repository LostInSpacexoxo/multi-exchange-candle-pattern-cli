#!/usr/bin/env node
import { Command, Option } from "commander";
import { type Exchange, exchanges, minutes, type Timeframe } from "./candles.js";
import { formatCsv, formatJson, formatTable } from "./format.js";
import {
  cancelOrder,
  executeOrder,
  hyperliquidNotice,
  type OrderOptions,
  planOrder,
  reconcileOrder,
} from "./orders.js";
import { type Signal, scan } from "./scan.js";

const cli = new Command()
  .name("multi-exchange-candle-pattern-cli")
  .description(
    "Scan closed candles and plan guarded limit entries. Order commands default to dry-run.",
  )
  .version("0.1.0")
  .addHelpText(
    "after",
    `\nExchanges: ${exchanges.join(", ")}\nTimeframes: ${Object.keys(minutes).join(", ")}\n${hyperliquidNotice}`,
  );
const list = (s: string) => s.split(",").map((v) => v.trim());
const symbol = (s: string) => s.trim().toUpperCase();
const fixture = () => new Option("--fixture", "use deterministic offline candles");
const timeframe = () =>
  new Option("--timeframe <interval>", "candle interval")
    .choices(Object.keys(minutes))
    .default("1h");
const live = () =>
  new Option("--live", "send the action with credentials from the environment").conflicts(
    "fixture",
  );
function warn() {
  console.error(
    `LIVE. Only the requested action will be submitted. Protective exits remain templates.\n${hyperliquidNotice}`,
  );
}
const columns: (keyof Signal)[] = [
  "exchange",
  "symbol",
  "market",
  "timeframe",
  "time",
  "name",
  "direction",
  "entry",
  "atr",
  "stop",
  "target",
  "upper",
  "lower",
  "rvol",
  "zScore",
  "alignment",
  "consensus",
  "score",
];
interface ScanArgs {
  symbols?: string[];
  symbol?: string;
  timeframes?: Timeframe[];
  timeframe?: Timeframe;
  exchanges?: Exchange[];
  minRvol?: number;
  lookback: number;
  fixture?: boolean;
  csv?: boolean;
  json?: boolean;
}
for (const breakoutsOnly of [false, true]) {
  const cmd = breakoutsOnly
    ? cli
        .command("breakouts")
        .description("Scan for volume-confirmed Donchian breakouts")
        .requiredOption("--symbol <pair>", "e.g. BTC/USDT", symbol)
        .addOption(timeframe())
    : cli
        .command("scan")
        .description("Rank patterns and breakouts across timeframes")
        .requiredOption("--symbols <list>", "comma-separated pairs", list)
        .requiredOption("--timeframes <list>", "comma-separated intervals", list);
  cmd
    .option("--exchanges <list>", "comma-separated venues (default all)", list)
    .option("--lookback <n>", "prior candles for range and volume", Number, 20)
    .option("--min-rvol <n>", "minimum relative volume", Number, breakoutsOnly ? 1 : 0)
    .addOption(fixture())
    .addOption(new Option("--json", "emit signals and errors as JSON").conflicts(["csv", "table"]))
    .addOption(new Option("--csv", "emit CSV").conflicts("table"))
    .option("--table", "show ranked table (default)")
    .action(async (args: ScanArgs) => {
      const symbols = (args.symbols ?? [args.symbol ?? ""]).map(symbol);
      const timeframes = args.timeframes ?? [args.timeframe ?? "1h"];
      const result = await scan({ ...args, symbols, timeframes, breakoutsOnly });
      if (args.json) console.log(formatJson(result));
      else {
        if (args.fixture) console.error("Fixture data");
        console.log(args.csv ? formatCsv(result.signals, columns) : formatTable(result.signals));
        for (const err of result.errors)
          console.error(`${err.exchange} ${err.symbol} ${err.timeframe} — ${err.message}`);
      }
      const count =
        new Set(symbols).size *
        new Set(timeframes).size *
        new Set(args.exchanges ?? exchanges).size;
      if (result.errors.length === count) process.exitCode = 1;
    });
}
function orderCommand(name: string) {
  return cli
    .command(name)
    .addOption(new Option("--exchange <venue>").choices(exchanges).makeOptionMandatory())
    .requiredOption("--symbol <pair>", "e.g. BTC/USDT", symbol);
}
for (const execute of [false, true]) {
  const cmd = orderCommand(execute ? "execute-order" : "plan-order")
    .description(
      execute
        ? "Preview or submit a limit entry. Exits remain templates."
        : "Build a dry-run entry and protective exit templates",
    )
    .requiredOption("--side <side>", "buy or sell")
    .requiredOption("--notional-usd <amount>", "requested USD notional", Number)
    .option("--stop-atr <n>", "stop distance in ATRs", Number, 1.5)
    .addOption(timeframe())
    .addOption(fixture());
  if (execute) cmd.addOption(live());
  cmd.action(async (opts: OrderOptions & { live?: boolean }) => {
    if (opts.live) warn();
    console.log(formatJson(await (execute ? executeOrder(opts) : planOrder(opts))));
  });
}
for (const [name, handler, description] of [
  ["cancel-order", cancelOrder, "request cancellation of"],
  ["reconcile-order", reconcileOrder, "verify terminal status of"],
] as const) {
  orderCommand(name)
    .description(`Preview or ${description} one journal-owned entry`)
    .requiredOption("--order-id <id>", "venue order ID")
    .addOption(live())
    .action(async (opts) => {
      if (opts.live) warn();
      console.log(formatJson(await handler(opts)));
    });
}
try {
  await cli.parseAsync();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Command failed");
  process.exitCode = 1;
}
