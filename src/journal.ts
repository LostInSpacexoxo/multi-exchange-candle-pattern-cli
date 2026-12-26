import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Exchange, market } from "./candles.js";
import { validId } from "./trading.js";

export const caps = Object.freeze({
  perOrderUsd: 100,
  sessionUsd: 250,
  dailyUsd: 500,
  openOrders: 3,
});
export interface RecordEntry {
  owner: string;
  exchange: Exchange;
  symbol: string;
  at: number;
  cents: number;
  status: "pending" | "open" | "filled" | "closed" | "cancelled" | "cancel-requested";
  id?: string;
}
function load(path: string): RecordEntry[] {
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  let rows: RecordEntry[];
  try {
    rows = JSON.parse(raw);
  } catch {
    throw Error("Invalid order journal");
  }
  if (!Array.isArray(rows)) throw Error("Invalid journal");
  for (const r of rows) {
    market(r.exchange, r.symbol);
    if (
      typeof r.owner !== "string" ||
      !/^[a-f0-9]{64}$/.test(r.owner) ||
      !Number.isSafeInteger(r.at) ||
      r.at <= 0 ||
      r.at > Date.now() ||
      !Number.isSafeInteger(r.cents) ||
      r.cents < 1 ||
      r.cents > caps.perOrderUsd * 100 ||
      (r.status === "pending"
        ? r.id !== undefined
        : !validId(r.id) ||
          !["open", "filled", "closed", "cancelled", "cancel-requested"].includes(r.status))
    )
      throw Error("Invalid journal");
  }
  return rows;
}

// Hold a process-independent lock across reservation, SDK call and acknowledgement.
export async function withJournal<T>(run: (rows: RecordEntry[], save: () => void) => Promise<T>) {
  const dir = join(homedir(), ".multi-exchange-candle-pattern-cli");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const lock = join(dir, "lock"),
    path = join(dir, "orders.json");
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch {
    throw Error("Journal locked or unavailable. Check outstanding orders before recovery.");
  }
  try {
    const rows = load(path);
    function save() {
      const temp = join(dir, randomUUID());
      writeFileSync(temp, JSON.stringify(rows), { mode: 0o600, flag: "wx", flush: true });
      renameSync(temp, path);
    }
    return await run(rows, save);
  } finally {
    rmdirSync(lock);
  }
}

export function reserve(rows: RecordEntry[], order: RecordEntry) {
  const totalSince = (since: number) =>
    rows.reduce((sum, r) => sum + (r.at >= since ? r.cents : 0), order.cents);
  if (totalSince(order.at - 3_600_000) > caps.sessionUsd * 100)
    throw Error("Rolling session cap exceeded");
  if (totalSince(Math.floor(order.at / 86_400_000) * 86_400_000) > caps.dailyUsd * 100)
    throw Error("UTC daily cap exceeded");
  if (
    rows.filter((r) => ["pending", "open", "cancel-requested"].includes(r.status)).length >=
    caps.openOrders
  )
    throw Error("Open order cap exceeded");
  rows.push(order);
}
