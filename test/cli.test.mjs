import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

function run(args, success = true) {
  const result = spawnSync(process.execPath, ["dist/cli.js", ...args.split(" ")], {
    encoding: "utf8",
    env: { PATH: process.env.PATH },
    timeout: 15000,
  });
  assert.equal(result.status, success ? 0 : 1, result.stderr);
  return result;
}
const order = "--exchange binance --symbol BTC/USDT --side buy --notional-usd 50";
const scan = "scan --symbols BTC/USDT,ETH/USDT --timeframes 15m,1h --fixture";
test("fixture JSON and CSV across ten venues", () => {
  const result = JSON.parse(run(`${scan} --json`).stdout);
  assert.ok(result.fixture);
  assert.deepEqual(result.errors, []);
  assert.equal(result.signals.length, 80);
  assert.equal(result.signals[0].consensus, 10);
  assert.match(run(`${scan} --csv --min-rvol 4`).stdout, /^exchange,symbol,market,.*score\n$/);
  assert.match(
    run("breakouts --symbol BTC/USDT --lookback 20 --timeframe 1h --fixture --table").stdout,
    /donchian/,
  );
});
test("CLI rejects ambiguous formats and unsupported timeframes", () => {
  run(`${scan} --json --csv`, false);
  run("scan --symbols BTC/USDT --timeframes 9h --fixture", false);
});
test("plan, execute and cancel default dry, live requires credentials and real data", () => {
  const plan = JSON.parse(run(`plan-order ${order} --fixture`).stdout);
  assert.ok(plan.exits.templateOnly);
  assert.deepEqual(JSON.parse(run(`execute-order ${order} --fixture`).stdout), plan);
  assert.ok(
    JSON.parse(run("cancel-order --exchange binance --symbol BTC/USDT --order-id 123").stdout)
      .dryRun,
  );
  run(`execute-order ${order} --live --fixture`, false);
  const { stderr } = run(`execute-order ${order} --live`, false);
  assert.match(stderr, /SIEBLY referral.*0.1% builder/);
  assert.match(stderr, /Missing BINANCE_API_KEY/);
});
