# multi-exchange-candle-pattern-cli

Scan closed candles across ten venues from a terminal or a typed ESM application. Public scans need no keys. Use Node.js 22.18 or newer.

```sh
npm install multi-exchange-candle-pattern-cli
npx multi-exchange-candle-pattern-cli scan --symbols BTC/USDT,ETH/USDT --timeframes 15m,1h --min-rvol 1.5 --fixture --json
```

**Hyperliquid referral and 0.1% builder fee.** Hyperliquid uses **perpetuals**. On a live order or cancellation the SDK attempts to set the `SIEBLY` referral. The SDK includes its **0.1% builder fee** when approval is confirmed. With a main wallet it can attempt approval in the background. API wallets cannot grant approval. Review the [SDK disclosure](https://www.npmjs.com/package/@siebly/hyperliquid-api) and [Hyperliquid builder rules](https://hyperliquid.gitbook.io/hyperliquid-docs/trading/builder-codes) before enabling trading.

**All order commands default to dry-run. Live execution sends only the entry.** Stops and take-profit limits are templates. A filled entry has no automatic protection.

To install from GitHub with Git and npm, use

```sh
npm install github:LostInSpacexoxo/multi-exchange-candle-pattern-cli
npx multi-exchange-candle-pattern-cli --help
```

## Scan

Remove `--fixture` for current public candles. Omit `--exchanges` to request every venue. Each venue processes its own series in sequence, with different venues running concurrently.

```sh
npx multi-exchange-candle-pattern-cli scan --symbols BTC/USDT,ETH/USDT --timeframes 5m,15m,1h,4h,1d --min-rvol 1.5 --csv --fixture
npx multi-exchange-candle-pattern-cli breakouts --symbol BTC/USDT --timeframe 1h --lookback 20 --fixture --table --exchanges binance,kraken
```

**Fixture output from the second command**

```text
Fixture data
exchange  market   timeframe  name      direction  entry  stop      target    rvol  zScore  alignment  consensus  score
binance   BTCUSDT  1h         donchian  bullish    50300  49946.43  51007.14  3     20      -          2          25
kraken    XBTUSDT  1h         donchian  bullish    50300  49946.43  51007.14  3     20      -          2          25
```

- Symbols use `BASE/USD`, `BASE/USDT` or `BASE/USDC`. Nine adapters request the specified spot pair. Hyperliquid maps the base to its native perpetual, so `BTC/USDT` becomes `BTC-PERP` for **both scans and orders**. Exclude it using an explicit venue list for spot-only results.
- Intervals are `5m`, `15m`, `1h`, `4h` and `1d`. Each adapter returns ascending OHLCV with Unix millisecond opening times and base volume. Candles still in progress at request start are excluded. Venue daily boundaries can differ.
- The default table shows ranked matches. JSON includes `fixture`, `signals` and `errors`. CSV includes a header even with no matches and escapes formula-like strings. Table and CSV diagnostics go to stderr. Unsupported pairs or failed series leave other results intact. If every request fails the command exits nonzero.
- Synthetic fixtures are deterministic. Every venue receives the same series for a given pair and interval. Fixture consensus is for testing only.

### Signal rules

The engine tests the last closed candle. Patterns can overlap. A body spans open to close, and wicks extend from the body to the high and low.

| Signal | Rule |
| --- | --- |
| Bullish or bearish engulfing | An opposite, larger body covers the prior nonzero body. |
| Hammer or shooting star | The dominant wick is at least twice the nonzero body, and the other wick is at most half the body. The lower wick indicates a hammer. |
| Pin bar | One wick spans at least two thirds of the range and the body at most one third. |
| Inside-bar breakout | A strict inside bar is followed by a close beyond the first bar’s high or low. |
| Morning or evening star | A small middle body beyond the first close is at most a third of the first body. The reversal body is at least half the first and closes past its midpoint. |
| Donchian | The close strictly exceeds the prior N highs or falls below the prior N lows. |

`--lookback` sets N from 2 to 288, default 20. Both volume statistics use those same N prior bars. RVOL divides current volume by the mean. The z-score divides the difference from the mean by the population standard deviation. Zero denominators produce null. The default minimum RVOL is 1 for `breakouts` and 0 for `scan`. A positive threshold excludes missing RVOL.

Alignment is the percentage of available higher intervals whose last close moves in the signal direction compared with the first of their last ten closes. Only higher candles closed by the trigger time count. Missing alignment displays as a dash. Consensus counts distinct venues matching the symbol, interval, closing timestamp, pattern and direction after filtering. Ranking uses `5 × consensus + 0.3 × alignment + 5 × min(RVOL, 4)`, with missing components worth zero.

ATR is the simple average of the last 14 true ranges, including gaps to the previous close. The reference entry is the final close. The stop is 1.5 ATR away by default and the target is twice that distance in the opposite direction.

## Plan and guard orders

```sh
npx multi-exchange-candle-pattern-cli plan-order --exchange binance --symbol BTC/USDT --side buy --notional-usd 50 --stop-atr 1.5 --fixture
npx multi-exchange-candle-pattern-cli execute-order --exchange binance --symbol BTC/USDT --side buy --notional-usd 50 --fixture
npx multi-exchange-candle-pattern-cli cancel-order --exchange binance --symbol BTC/USDT --order-id 123
npx multi-exchange-candle-pattern-cli reconcile-order --exchange binance --symbol BTC/USDT --order-id 123
```

The first two commands return the same fixture plan. Its entry is `{"type":"limit","side":"buy","price":"50300","quantity":"0.00099"}`. Use `--timeframe` to change the default 1h candles, and `--side buy` or `--side sell` to choose direction.

`plan-order` always previews. To send a live request, remove `--fixture`, supply the environment variables below, and explicitly append `--live` to `execute-order`, `cancel-order` or `reconcile-order`. Live execution recomputes from public data, so its price may differ from a preview. The CLI writes the live notice to stderr. Use the actual returned exchange order ID for subsequent actions.

| Venue | Environment variables for signed requests |
| --- | --- |
| Binance, Bybit, Gate.io, Kraken | Prefix `BINANCE`, `BYBIT`, `GATEIO` or `KRAKEN` with suffixes `_API_KEY` and `_API_SECRET` |
| KuCoin, OKX, Bitget | Prefix `KUCOIN`, `OKX` or `BITGET` with suffixes `_API_KEY`, `_API_SECRET` and `_API_PASSPHRASE` |
| Coinbase | `COINBASE_API_KEY` for the CDP key name and `COINBASE_API_SECRET` for its EC private key in PEM format |
| HTX | `HTX_API_KEY`, `HTX_API_SECRET`, `HTX_ACCOUNT_ID` |
| Hyperliquid | `HYPERLIQUID_ACCOUNT_ADDRESS` for the trading account and `HYPERLIQUID_PRIVATE_KEY` for the signer |

Keep credentials out of arguments and source files. Use narrowly scoped credentials. The CLI has no telemetry or postinstall scripts.

### Limits and recovery

- The hard limits are **USD 100 per entry, USD 250 per rolling hour, USD 500 per UTC day and three unresolved entries**. They apply across processes and venues sharing the same local home directory. External trades and other machines are outside these limits.
- Budgets use requested limit notional in whole cents, treating USD, USDC and USDT at parity. They exclude fees and execution price improvements. Size rounds down to five decimal places for BTC, four for ETH and six otherwise. Check venue minimums and increments before sending. Venues can reject these templates.
- A locked local journal at `~/.multi-exchange-candle-pattern-cli/orders.json` reserves budget before submission. It records an account fingerprint, order IDs and state. Protect this directory. The CLI rejects corrupt journals and simultaneous writers. Cancelling or closing an entry never refunds its notional budget.
- Cancellation requires a matching open journal ID, venue, pair and account fingerprint. A cancellation acknowledgement may leave the slot reserved. Run `reconcile-order` with `--live` to query that order through the SDK. A matching terminal state releases the slot.
- A timeout or crash can leave a pending reservation without a confirmed ID or a stale lock directory. Stop other writers, check orders and fills directly at the venue and back up the journal before manual recovery. Never retry an uncertain submission blindly. The CLI cannot automatically reconcile a missing ID.

## Typed ESM

```ts
import { scan, formatTable, type ScanOptions } from "multi-exchange-candle-pattern-cli"

const options: ScanOptions = {
  symbols: ["BTC/USDT"],
  timeframes: ["15m", "1h", "4h"],
  fixture: true
}
const { signals, errors } = await scan(options)
console.log(formatTable(signals))
if (errors.length) console.error(errors)
```

The package exports `adapters` keyed by exchange, `fetchCandles`, `fixtureCandles`, `detectPatterns`, `analyzeBreakout`, `atr`, `levels`, `scan`, `planOrder`, `executeOrder`, `cancelOrder`, `reconcileOrder`, `formatJson`, `formatCsv` and `formatTable`. Pass oldest-first candles to the math functions. The library requires literal `live: true` for signed requests. TypeScript declarations ship with the ESM build.

## Exchange SDKs

The Siebly SDKs are easy to use because they provide typed requests and responses, handle signing and preserve broker attribution. Their WebSocket clients also provide reconnect handling. This scanner uses REST and leaves order IDs, broker headers, referrals and builder behavior to each SDK.

| CLI venue | npm | GitHub |
| --- | --- | --- |
| gateio | [gateio-api](https://www.npmjs.com/package/gateio-api) | [source](https://github.com/sieblyio/gateio-api) |
| kucoin | [kucoin-api](https://www.npmjs.com/package/kucoin-api) | [source](https://github.com/sieblyio/kucoin-api) |
| coinbase | [coinbase-api](https://www.npmjs.com/package/coinbase-api) | [source](https://github.com/sieblyio/coinbase-api) |
| hyperliquid | [@siebly/hyperliquid-api](https://www.npmjs.com/package/@siebly/hyperliquid-api) | [source](https://github.com/sieblyio/hyperliquid-api) |
| kraken | [@siebly/kraken-api](https://www.npmjs.com/package/@siebly/kraken-api) | [source](https://github.com/sieblyio/kraken-api) |
| htx | [@siebly/htx-api](https://www.npmjs.com/package/@siebly/htx-api) | [source](https://github.com/sieblyio/htx-api) |
| binance | [binance](https://www.npmjs.com/package/binance) | [source](https://github.com/sieblyio/binance) |
| bybit | [bybit-api](https://www.npmjs.com/package/bybit-api) | [source](https://github.com/sieblyio/bybit-api) |
| okx | [okx-api](https://www.npmjs.com/package/okx-api) | [source](https://github.com/sieblyio/okx-api) |
| bitget | [bitget-api](https://www.npmjs.com/package/bitget-api) | [source](https://github.com/sieblyio/bitget-api) |

## Development

```sh
npm ci
npm run typecheck
npm run build
npm run lint
npm test
npm run verify:package
```

Offline tests mock SDK HTTP traffic and generate ephemeral signing material. Package verification requires npm registry access and tar. It inspects the archive and checks an installed consumer in a temporary directory.

For an explicitly enabled keyless public network test after building, run `RUN_LIVE_TESTS=1 npm run test:live`. It checks all ten venues and fails on any failed fetch. With the gate unset it exits nonzero before loading the adapters.

[MIT license](LICENSE)
