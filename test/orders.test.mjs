import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { cancelOrder, executeOrder, planOrder } from "../dist/index.js";
import { reserve, withJournal } from "../dist/journal.js";

const opts = {
  side: "buy",
  exchange: "binance",
  symbol: "BTC/USDT",
  notionalUsd: 50,
  fixture: true,
};
test("plan and execute default to dry-run and size down", async () => {
  const plan = await planOrder(opts);
  assert.equal(plan.dryRun, true);
  assert.deepEqual(await executeOrder(opts), plan);
  assert.ok(+plan.entry.quantity * +plan.entry.price <= 50);
  assert.ok(plan.exits.stopLoss < +plan.entry.price);
  assert.ok((await planOrder({ ...opts, side: "sell" })).exits.stopLoss > +plan.entry.price);
  assert.ok((await cancelOrder({ ...opts, orderId: "123" })).dryRun);
  assert.ok((await executeOrder({ ...opts, live: "false" })).dryRun);
});
test("reject live fixture, absent credentials and unsafe inputs before network", async () => {
  delete process.env.BINANCE_API_KEY;
  await assert.rejects(executeOrder({ ...opts, live: true }), /fixture/);
  await assert.rejects(
    executeOrder({ ...opts, live: true, fixture: false }),
    /Missing BINANCE_API_KEY/,
  );
  for (const notionalUsd of [-1, 0, Infinity, NaN, 1.001, 100.01])
    await assert.rejects(planOrder({ ...opts, notionalUsd }));
  for (const stopAtr of [-1, 0, Infinity, NaN, 1e9])
    await assert.rejects(planOrder({ ...opts, stopAtr }));
  await assert.rejects(planOrder({ ...opts, symbol: "BTC/EUR" }));
  await assert.rejects(planOrder({ ...opts, side: "hold" }));
});
test("rolling session and UTC daily budgets include cancelled or filled orders", () => {
  const at = Date.UTC(2026, 1, 1, 14);
  const row = { cents: 10000, status: "filled", at };
  const rows = [];
  reserve(rows, row);
  reserve(rows, { ...row, status: "cancelled" });
  assert.throws(() => reserve(rows, row), /session/);
  const later = { ...row, at: at + 7200000 };
  reserve(rows, later);
  reserve(rows, later);
  const last = { ...later, at: at + 14400000 };
  reserve(rows, last);
  assert.throws(() => reserve(rows, last), /daily/);
  reserve(rows, { ...row, at: at + 86400000 });
});
test("journal rejects concurrent access and corruption", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "journal-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.HOME = dir;
  await withJournal(async () => {
    await assert.rejects(
      withJournal(async () => {}),
      /locked/,
    );
  });
  writeFileSync(join(dir, ".multi-exchange-candle-pattern-cli/orders.json"), "[{}]");
  await assert.rejects(withJournal(async () => {}));
});
