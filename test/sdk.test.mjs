import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import nock from "nock";
import {
  adapters,
  cancelOrder,
  exchanges,
  executeOrder,
  fixtureCandles,
  reconcileOrder,
} from "../dist/index.js";

assert.ok(nock.isActive(), "Offline HTTP interception required");
nock.disableNetConnect();
test.afterEach(() => nock.cleanAll());
const temp = mkdtempSync(join(tmpdir(), "candle-sdk-"));
after(() => {
  nock.cleanAll();
  rmSync(temp, { recursive: true, force: true });
});

const hour = 3600000;
const now = Math.floor(Date.now() / hour) * hour;
const rows = fixtureCandles("BTC/USDT", "1h", 26).map((c, i) => ({
  ...c,
  time: now - (25 - i) * hour,
}));
const standard = rows.map(({ time, open, high, low, close, volume }) =>
  [time, open, high, low, close, volume].map(String),
);
const responses = {
  gateio: standard.map(([t, o, h, l, c, v]) => [t / 1000, "99", c, h, l, o, v, "true"]).reverse(),
  kucoin: {
    code: "200000",
    data: standard.map(([t, o, h, l, c, v]) => [t / 1000, o, c, h, l, v, "99"]).reverse(),
  },
  coinbase: { candles: rows.map((c) => ({ ...c, start: String(c.time / 1000) })) },
  hyperliquid: rows.map((c) => ({
    t: c.time,
    o: c.open,
    h: c.high,
    l: c.low,
    c: c.close,
    v: c.volume,
  })),
  kraken: {
    error: [],
    result: {
      XBTUSDT: standard.map(([t, o, h, l, c, v]) => [t / 1000, o, h, l, c, "99", v, 1]),
      last: now / 1000,
    },
  },
  htx: {
    status: "ok",
    data: rows.map((c) => ({ ...c, id: c.time / 1000, amount: c.volume, vol: 99 })),
  },
  binance: standard,
  bybit: { retCode: 0, result: { list: [...standard].reverse() } },
  okx: { code: "0", msg: "", data: standard.map((r) => [...r, "99", "99", "1"]) },
  bitget: { code: "00000", data: standard },
};
const symbol = "BTC/USDT";
const mock = () => nock(/^https:\/\/.+/);
const intervals = {
  gateio: ["interval", "5m", "15m", "1h", "4h", "1d"],
  kucoin: ["type", "5min", "15min", "1hour", "4hour", "1day"],
  coinbase: ["granularity", "FIVE_MINUTE", "FIFTEEN_MINUTE", "ONE_HOUR", "FOUR_HOUR", "ONE_DAY"],
  hyperliquid: ["interval", "5m", "15m", "1h", "4h", "1d"],
  kraken: ["interval", "5", "15", "60", "240", "1440"],
  htx: ["period", "5min", "15min", "60min", "4hour", "1day"],
  binance: ["interval", "5m", "15m", "1h", "4h", "1d"],
  bybit: ["interval", "5", "15", "60", "240", "D"],
  okx: ["bar", "5m", "15m", "1H", "4H", "1Dutc"],
  bitget: ["granularity", "5min", "15min", "1h", "4h", "1Dutc"],
};
function mockCandles(ex, inspect = () => {}) {
  const isHyper = ex === "hyperliquid";
  if (isHyper) {
    for (const [type, body] of Object.entries({
      allPerpMetas: [{ universe: [{ name: "BTC", szDecimals: 5 }] }],
      spotMeta: { tokens: [], universe: [] },
      perpDexs: [null],
    })) {
      mock()
        .persist()
        .post(/\/info/, { type })
        .reply(200, body);
    }
  }
  const path = isHyper
    ? /\/info/
    : ex === "coinbase"
      ? /\/market\/products\/BTC-USDT\/candles/
      : /kline|candle|ohlc/i;
  return mock()
    .intercept(path, isHyper ? "POST" : "GET")
    .reply(function (url, body) {
      inspect(
        isHyper ? body.req : Object.fromEntries(new URL(url, "https://mock.invalid").searchParams),
      );
      assert.equal(this.req.headers.authorization, undefined);
      return [200, responses[ex]];
    });
}
for (const ex of exchanges)
  test(`${ex} public SDK candle shapes, sorting and closed bar filter`, async () => {
    const scope = mockCandles(ex);
    assert.deepEqual(await adapters[ex](symbol, "1h", 20), rows.slice(-21, -1));
    scope.done();
  });
for (const ex of exchanges)
  test(`${ex} maps all supported intervals`, async () => {
    const [field, ...values] = intervals[ex];
    for (const [index, tf] of ["5m", "15m", "1h", "4h", "1d"].entries()) {
      let sent;
      mockCandles(ex, (params) => {
        sent = params[field];
      });
      await adapters[ex](symbol, tf, 1);
      assert.equal(sent, values[index]);
      nock.cleanAll();
    }
  });
const closedResponses = {
  gateio: { id: "123", status: "closed" },
  kucoin: { code: "200000", data: { id: "123", active: false } },
  coinbase: { order: { order_id: "123", status: "FILLED" } },
  hyperliquid: { status: "order", order: { order: { oid: 123 }, status: "filled" } },
  kraken: { error: [], result: { 123: { status: "closed" } } },
  htx: { status: "ok", data: { id: 123, state: "filled" } },
  binance: { orderId: 123, status: "FILLED" },
  bybit: { retCode: 0, result: { list: [{ orderId: "123", orderStatus: "Filled" }] } },
  okx: { code: "0", msg: "", data: [{ ordId: "123", state: "filled" }] },
  bitget: { code: "00000", data: [{ orderId: "123", status: "filled" }] },
};
const orderResponses = {
  gateio: { id: "123", status: "open" },
  kucoin: { code: "200000", data: { orderId: "123" } },
  coinbase: { success: true, success_response: { order_id: "123" } },
  hyperliquid: {
    status: "ok",
    response: { type: "order", data: { statuses: [{ resting: { oid: 123 } }] } },
  },
  kraken: { error: [], result: { txid: ["123"] } },
  htx: { status: "ok", data: "123" },
  binance: { orderId: 123, status: "NEW" },
  bybit: { retCode: 0, result: { orderId: "123" } },
  okx: { code: "0", msg: "", data: [{ sCode: "0", ordId: "123" }] },
  bitget: { code: "00000", data: { orderId: "123" } },
};
function setup(ex) {
  process.env.HOME = mkdtempSync(join(temp, ex));
  const prefix = ex.toUpperCase();
  for (const suffix of ["API_KEY", "API_SECRET", "API_PASSPHRASE"])
    process.env[`${prefix}_${suffix}`] = randomBytes(32).toString("base64");
  if (ex === "htx") process.env.HTX_ACCOUNT_ID = "42";
  if (ex === "coinbase")
    process.env.COINBASE_API_SECRET = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    }).privateKey.export({ format: "pem", type: "pkcs8" });
  if (ex === "hyperliquid") {
    process.env.HYPERLIQUID_PRIVATE_KEY = `0x${randomBytes(32).toString("hex")}`;
    process.env.HYPERLIQUID_ACCOUNT_ADDRESS = `0x${randomBytes(20).toString("hex")}`;
  }
}
function verify(ex, { headers: h, body: b, url }) {
  const params = new URL(url, "https://mock.invalid").searchParams;
  switch (ex) {
    case "binance":
      assert.ok(params.has("signature"));
      assert.match(params.get("newClientOrderId"), /^x-C5MUFJUJ/);
      break;
    case "bybit":
      assert.ok(h["x-bapi-sign"]);
      assert.equal(h["x-referer"], "bybitapinode");
      break;
    case "gateio":
      assert.ok(h.sign);
      assert.equal(h["x-gate-channel-id"], "gateapinode");
      break;
    case "bitget":
      assert.ok(h["access-sign"]);
      assert.equal(h["x-channel-api-code"], "hbnni");
      break;
    case "kucoin":
      assert.ok(h["kc-api-sign"]);
      assert.ok(h["kc-api-partner-sign"]);
      assert.equal(h["kc-api-partner"], "NODESDK");
      break;
    case "coinbase":
      assert.ok(h.authorization?.startsWith("Bearer "));
      assert.match(b.client_order_id, /^cbnode/);
      break;
    case "htx":
      assert.ok(params.has("Signature"));
      assert.match(b["client-order-id"], /^AA8568bd0c/);
      break;
    case "kraken":
      assert.ok(h["api-sign"]);
      assert.equal(b.broker, "AA56 N84G TOOP ELJQ");
      break;
    case "okx":
      assert.ok(h["ok-access-sign"]);
      assert.equal(b.tag, "159881cb7207BCDE");
      break;
    case "hyperliquid":
      assert.ok(b.signature.r);
      assert.deepEqual(b.action.builder, {
        b: "0x72f1ad41b790228c4bc4c08eb1e007bf6e4448c2",
        f: 100,
      });
      break;
  }
}
const options = { symbol, side: "buy", notionalUsd: 50, live: true };
for (const exchange of exchanges)
  test(`${exchange} signed entry preserves SDK attribution`, async () => {
    setup(exchange);
    mockCandles(exchange);
    let referral;
    if (exchange === "hyperliquid") {
      mock()
        .post(/\/info/, (b) => b.type === "maxBuilderFee")
        .reply(200, 100);
      mock()
        .post(/\/exchange/, (b) => b.action.type === "setReferrer")
        .reply((_url, b) => {
          referral = b;
          return [200, { status: "ok", response: { type: "default" } }];
        });
    }
    let request;
    mock()
      .post(/order|exchange/i)
      .reply(function (url, body) {
        request = { url, headers: this.req.headers, body };
        return [200, orderResponses[exchange]];
      });
    const result = await executeOrder({ ...options, exchange });
    assert.equal(result.orderId, "123");
    verify(exchange, request);
    if (exchange === "hyperliquid") {
      assert.equal(referral.action.code, "SIEBLY");
      assert.ok(referral.signature.r);
    }
    const journal = readFileSync(
      join(process.env.HOME, ".multi-exchange-candle-pattern-cli/orders.json"),
      "utf8",
    );
    assert.equal(JSON.parse(journal)[0].status, "open");
    for (const [key, value] of Object.entries(process.env)) {
      if (key.startsWith(`${exchange.toUpperCase()}_`) && value.length > 12)
        assert.ok(!journal.includes(value));
    }
    const method = ["hyperliquid", "kraken"].includes(exchange) ? "POST" : "GET";
    mock()
      .intercept(/order|info/i, method)
      .reply(200, closedResponses[exchange]);
    assert.equal(
      (await reconcileOrder({ exchange, symbol, orderId: "123", live: true })).status,
      "closed",
    );
  });

test("only open orders owned by this credential, exchange and pair can be cancelled", async () => {
  setup("binance");
  const exchange = "binance";
  const cancel = { exchange, symbol, orderId: "123", live: true };
  mockCandles(exchange);
  mock().post(/order/).reply(200, orderResponses.binance);
  await executeOrder({ ...options, exchange });
  await assert.rejects(cancelOrder({ ...cancel, orderId: "777" }), /owned/);
  await assert.rejects(cancelOrder({ ...cancel, symbol: "ETH/USDT" }), /owned/);
  const key = process.env.BINANCE_API_KEY;
  process.env.BINANCE_API_KEY = randomBytes(16).toString("hex");
  await assert.rejects(cancelOrder(cancel), /owned/);
  process.env.BINANCE_API_KEY = key;
  mock().delete(/order/).reply(200, { orderId: 123, status: "NEW" });
  await assert.rejects(cancelOrder(cancel), /unconfirmed/);
  const scope = mock().delete(/order/).reply(200, { orderId: 123, status: "CANCELED" });
  assert.equal((await cancelOrder(cancel)).status, "cancelled");
  scope.done();
  await assert.rejects(cancelOrder(cancel), /owned/);
});
test("failed submissions keep reservations and cannot leak SDK errors", async () => {
  setup("binance");
  const exchange = "binance";
  for (let i = 0; i < 3; i++) {
    mockCandles(exchange);
    mock().post(/order/).reply(500, { message: "private details" });
    await assert.rejects(
      executeOrder({ ...options, exchange }),
      /^Error: Submission unconfirmed\. Reservation retained\. Reconcile with venue before retrying\.$/,
    );
  }
  mockCandles(exchange);
  await assert.rejects(executeOrder({ ...options, exchange }), /Open order cap/);
});
test("an asynchronous cancel retains its slot until matching terminal status", async () => {
  const exchange = "bybit";
  setup(exchange);
  for (let i = 1; i <= 3; i++) {
    mockCandles(exchange);
    mock()
      .post(/order/)
      .reply(200, { retCode: 0, result: { orderId: String(i) } });
    await executeOrder({ ...options, exchange });
  }
  const request = { exchange, symbol, orderId: "1", live: true };
  mock()
    .post(/cancel/)
    .reply(200, { retCode: 0, result: { orderId: "1" } });
  assert.equal((await cancelOrder(request)).status, "cancel-requested");
  mock().get(/order/).reply(200, closedResponses.bybit);
  await assert.rejects(reconcileOrder(request), /unconfirmed/);
  mockCandles(exchange);
  await assert.rejects(executeOrder({ ...options, exchange }), /Open order cap/);
  mock()
    .get(/order/)
    .reply(200, { retCode: 0, result: { list: [{ orderId: "1", orderStatus: "Cancelled" }] } });
  assert.equal((await reconcileOrder(request)).status, "closed");
  mockCandles(exchange);
  mock().post(/order/).reply(200, orderResponses.bybit);
  assert.equal((await executeOrder({ ...options, exchange })).status, "open");
});
