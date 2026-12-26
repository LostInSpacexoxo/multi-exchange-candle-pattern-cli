# Candle scanner v0.1.0

## Goal
Deliver a keyless TypeScript CLI and typed ESM library for closed-candle signals on ten venues, with guarded, opt-in order submission.

## Decisions
- Use the published SDK clients for candles and trading. Normalize base/quote symbols, timestamps, intervals and OHLCV. Isolate failed venue requests and provide deterministic fixtures.
- Use explicit pattern rules, prior-window volume and channel statistics, ATR levels, higher-timeframe trend agreement and distinct venue counts for ranking.
- Plan limit entries with protective exit templates. Submit only the entry on explicit live consent and credentials. Track ownership and reserve hard budgets on disk before sending. Fail closed on ambiguous outcomes. Never enable live fixture orders.
- Cap each order at USD 100, a rolling hour at USD 250, a UTC day at USD 500 and unresolved entries at three per local journal. Asynchronous cancellation acknowledgements retain their slot. Add an explicit reconcile-order action for journal IDs so a signed terminal status can release a slot without manual edits.
- Preserve SDK attribution and disclose Hyperliquid referral and builder fees. Ship only compiled modules, declarations, README and license.

## Acceptance and tests
- Exercise all CLI commands, library calculations, injection-safe CSV, error isolation, dry runs, budget enforcement, ownership, reconciliation, SDK candle mapping and signed request attribution for all ten venues offline.
- Run typecheck, build, lint, offline tests and clean tarball installation with CLI, ESM and declaration checks.
- Verify the live public test rejects a missing gate. Do not contact production or place real orders during development.
