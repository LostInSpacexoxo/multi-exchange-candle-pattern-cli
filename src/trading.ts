import { createHash } from "node:crypto";
import { type Exchange, market } from "./candles.js";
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

export interface Entry {
  side: "buy" | "sell";
  price: string;
  quantity: string;
  type: "limit";
}
interface Receipt {
  id: string;
  filled: boolean;
}
interface Trader {
  owner: string;
  submit(entry: Entry): Promise<Receipt>;
  cancel(id: string): Promise<boolean>;
  closed(id: string): Promise<boolean>;
}
export function validId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}
function receipt(id: unknown, filled = false): Receipt {
  if (typeof id === "number" && Number.isSafeInteger(id)) id = String(id);
  if (!validId(id)) throw Error("Missing order ID");
  return { id, filled };
}

// Let each SDK generate its own client IDs, partner fields and signatures.
export function trader(exchange: Exchange, pair: string): Trader {
  const symbol = market(exchange, pair);
  function read(suffix: string) {
    const key = `${exchange.toUpperCase()}_${suffix}`;
    const value = process.env[key]?.trim();
    if (!value) throw Error(`Missing ${key}`);
    return value;
  }
  const apiKey = exchange === "hyperliquid" ? read("ACCOUNT_ADDRESS") : read("API_KEY");
  const apiSecret = (
    exchange === "hyperliquid" ? read("PRIVATE_KEY") : read("API_SECRET")
  ).replaceAll("\\n", "\n");
  const credentials = { apiKey, apiSecret };
  const account = exchange === "htx" ? read("ACCOUNT_ID") : "";
  const owner = createHash("sha256")
    .update(JSON.stringify([exchange, apiKey, account]))
    .digest("hex");
  const pass = () => read("API_PASSPHRASE");

  switch (exchange) {
    case "gateio": {
      const client = new Gate(credentials, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const r = await client.submitSpotOrder({
            currency_pair: symbol,
            account: "spot",
            type: "limit",
            side,
            price,
            amount: quantity,
          });
          return receipt(r.id, r.status === "closed");
        },
        async closed(id) {
          const r = await client.getSpotOrder({ order_id: id, currency_pair: symbol });
          return r.id === id && ["closed", "cancelled"].includes(r.status ?? "");
        },
        async cancel(id) {
          const r = await client.cancelSpotOrder({ currency_pair: symbol, order_id: id });
          return r.id === id && r.status === "cancelled";
        },
      };
    }
    case "kucoin": {
      const client = new Kucoin({ ...credentials, apiPassphrase: pass() }, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const r = await client.submitHFOrder({
            symbol,
            side,
            type: "limit",
            price,
            size: quantity,
          });
          return receipt(r.data.orderId);
        },
        async closed(id) {
          const { data } = await client.getHFOrderDetailsByOrderId({ orderId: id, symbol });
          return data.id === id && data.active === false;
        },
        async cancel(orderId) {
          return (await client.cancelHFOrder({ symbol, orderId })).data.orderId === orderId;
        },
      };
    }
    case "coinbase": {
      const client = new Coinbase({ cdpApiKey: { name: apiKey, privateKey: apiSecret } }, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const r = await client.submitOrder({
            product_id: symbol,
            side: side === "buy" ? "BUY" : "SELL",
            order_configuration: {
              limit_limit_gtc: { base_size: quantity, limit_price: price, post_only: false },
            },
          });
          return receipt(r.success && r.success_response?.order_id);
        },
        async closed(id) {
          const { order } = await client.getOrder({ order_id: id });
          return (
            order.order_id === id &&
            ["FILLED", "CANCELLED", "EXPIRED", "FAILED"].includes(order.status)
          );
        },
        async cancel(id) {
          const [r] = (await client.cancelOrders({ order_ids: [id] })).results;
          return r.success && r.order_id === id;
        },
      };
    }
    case "hyperliquid": {
      const client = new Hyperliquid({ privateKey: apiSecret, accountAddress: apiKey }, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const r = await client.submitOrder({
            orders: [
              {
                a: symbol,
                b: side === "buy",
                p: price,
                s: quantity,
                r: false,
                t: { limit: { tif: "Gtc" } },
              },
            ],
          });
          if (r.status !== "ok") throw Error();
          const status = r.response.data.statuses[0];
          return "filled" in status
            ? receipt(status.filled.oid, true)
            : receipt("resting" in status && status.resting.oid);
        },
        async closed(id) {
          const r = await client.getOrderStatus({ oid: id });
          return (
            r.status === "order" &&
            String(r.order.order.oid) === id &&
            ["filled", "canceled", "rejected"].includes(r.order.status)
          );
        },
        async cancel(id) {
          if (!Number.isSafeInteger(+id) || String(+id) !== id) return false;
          const r = await client.cancelOrders({ cancels: [{ a: symbol, o: +id }] });
          return r.status === "ok" && r.response.data.statuses[0] === "success";
        },
      };
    }
    case "kraken": {
      const client = new Kraken(credentials, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const r = await client.submitOrder({
            pair: symbol,
            type: side,
            ordertype: "limit",
            price,
            volume: quantity,
          });
          return receipt(r.result.txid?.[0]);
        },
        async closed(id) {
          const { result } = await client.getOrders({ txid: id });
          return ["closed", "canceled", "expired"].includes(result[id].status);
        },
        async cancel(txid) {
          const { result } = await client.cancelOrder({ txid });
          return result.count === 1 && !result.pending;
        },
      };
    }
    case "htx": {
      const client = new HTX(credentials, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const r = await client.submitOrder({
            "account-id": account,
            symbol,
            type: `${side}-limit`,
            price,
            amount: quantity,
          });
          return receipt(r.status === "ok" && r.data);
        },
        async closed(id) {
          const { data } = await client.getOrder({ orderId: id });
          return (
            String(data.id) === id &&
            ["filled", "canceled", "partial-canceled"].includes(data.state)
          );
        },
        async cancel(orderId) {
          const r = await client.cancelOrderById({ orderId });
          return r.status === "ok" && r.data === orderId;
        },
      };
    }
    case "binance": {
      const client = new Binance({ api_key: apiKey, api_secret: apiSecret }, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const r = await client.submitNewOrder({
            symbol,
            side: side === "buy" ? "BUY" : "SELL",
            type: "LIMIT",
            timeInForce: "GTC",
            price,
            quantity,
            newOrderRespType: "RESULT",
          });
          return receipt(r.orderId, r.status === "FILLED");
        },
        async closed(id) {
          const r = await client.getOrder({ symbol, orderId: id });
          return (
            String(r.orderId) === id &&
            ["FILLED", "CANCELED", "EXPIRED", "EXPIRED_IN_MATCH", "REJECTED"].includes(r.status)
          );
        },
        async cancel(orderId) {
          const r = await client.cancelOrder({ symbol, orderId });
          return String(r.orderId) === orderId && r.status === "CANCELED";
        },
      };
    }
    case "bybit": {
      const client = new Bybit({ key: apiKey, secret: apiSecret }, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const r = await client.submitOrder({
            category: "spot",
            symbol,
            side: side === "buy" ? "Buy" : "Sell",
            orderType: "Limit",
            price,
            qty: quantity,
          });
          return receipt(r.retCode === 0 && r.result.orderId);
        },
        async closed(id) {
          const r = await client.getHistoricOrders({ category: "spot", symbol, orderId: id });
          return (
            r.retCode === 0 &&
            r.result.list.some(
              (o) =>
                o.orderId === id &&
                ["Filled", "Cancelled", "PartiallyFilledCanceled", "Rejected"].includes(
                  o.orderStatus,
                ),
            )
          );
        },
        async cancel(orderId) {
          const r = await client.cancelOrder({ category: "spot", symbol, orderId });
          return r.retCode === 0 && r.result.orderId === orderId;
        },
      };
    }
    case "okx": {
      const client = new OKX({ ...credentials, apiPass: pass() }, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const [r] = await client.submitOrder({
            instId: symbol,
            tdMode: "cash",
            side,
            ordType: "limit",
            px: price,
            sz: quantity,
          });
          return receipt(r.sCode === "0" && r.ordId);
        },
        async closed(id) {
          const orders = await client.getOrderDetails({ instId: symbol, ordId: id });
          return orders.some((o) => o.ordId === id && ["filled", "canceled"].includes(o.state));
        },
        async cancel(ordId) {
          const [r] = await client.cancelOrder({ instId: symbol, ordId });
          return r.sCode === "0" && r.ordId === ordId;
        },
      };
    }
    case "bitget": {
      const client = new Bitget({ ...credentials, apiPass: pass() }, network);
      return {
        owner,
        async submit({ side, price, quantity }) {
          const r = await client.spotSubmitOrder({
            symbol,
            side,
            orderType: "limit",
            force: "gtc",
            price,
            size: quantity,
          });
          return receipt(r.code === "00000" && r.data.orderId);
        },
        async closed(id) {
          const r = await client.getSpotOrder({ orderId: id });
          return (
            r.code === "00000" &&
            r.data.some(
              (o) => o.orderId === id && ["filled", "cancelled", "canceled"].includes(o.status),
            )
          );
        },
        async cancel(orderId) {
          const r = await client.spotCancelOrder({ symbol, orderId });
          return r.code === "00000" && r.data.orderId === orderId;
        },
      };
    }
  }
}
