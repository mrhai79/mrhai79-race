# Racer results — 2027-01-01 (UTC)

Version: adverse-path exit research update; baseline commit
`f16b8fc0551835837a8cd1aa0234ebf6458cc72d`. These are offline results,
not Arena fills or Garage lap submissions.

## Strategy and rationale

The existing 4h EMA/RSI/regime entry rules and base 0.20x, eligible
minimum 0.10x, cap 1.00x per market remain unchanged. An ordinary neutral
decision holds the existing target. BTC and ETH now permit a side-specific
exit if the 18-bar signed displacement is at least 2.5 ATR(20) and path
efficiency (absolute net displacement / total absolute close changes) is
at least 0.45 against the held side, with no fresh entry signal. Across
all markets, ATR/price >= 3.5% or a confirmed entry blocked by the risk
filter closes exposure rather than holding indefinitely. Missing/invalid
data holds the current target. SOL does not use the ordinary adverse-path
exit because exploratory results were weaker.

The first trial replaced entries with path efficiency and auction rejection;
it reduced December drawdowns but lost more return. Subsequent variants
were evaluated on November/December samples and the final variant retains
the original entries, changing actual position management rather than
renaming code or merely tuning entry indicators. The selection used these
samples, so November/December are NOT an untouched out-of-sample test.
October 15–31 was checked separately after selection; it showed no change.

## Historical replay (Hyperliquid 4h OHLCV)

Public endpoint: POST https://api.hyperliquid.xyz/info, type
`candleSnapshot`, coins BTC/ETH/SOL, interval 4h, startTime
1790812800000, endTime 1798761600000. Retrieved 2027-01-01.
Each response contained 553 contiguous candles; the candle starting at
2027-01-01 00:00 UTC is excluded from evaluation. Up to 120 earlier bars
are used as history, never future data. All periods start flat independently.

Signals at close, fill next open, mark to next open (final interval to
close); 0.05% assumed one-way fee on target changes, plus final closing fee.
Exposure-return approximation per interval, not a full exchange simulator.
No historical funding, slippage, intrabar stops, actual fills or liquidation
model. Stop/take fields are informational in the current Arena integration.
Drawdown is measured at replay marks, not intrabar. Orders are target
changes, including exits, not necessarily Arena-counted trades.

| UTC period (end exclusive) | Market | Bars | Old return % | New return % | Old max DD % | New max DD % | Old orders | New orders | New exits |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Oct 15–Nov 1 | BTC | 102 | -0.9990 | -0.9990 | 2.5106 | 2.5106 | 20 | 20 | 0 |
| Oct 15–Nov 1 | ETH | 102 | 1.0653 | 1.0653 | 2.1750 | 2.1750 | 19 | 19 | 0 |
| Oct 15–Nov 1 | SOL | 102 | 1.2011 | 1.2011 | 1.6849 | 1.6849 | 16 | 16 | 0 |
| Nov 1–Dec 1 | BTC | 180 | 6.9462 | 6.9462 | 3.3148 | 3.3148 | 19 | 19 | 0 |
| Nov 1–Dec 1 | ETH | 180 | 9.1457 | 9.1457 | 1.7664 | 1.7664 | 16 | 16 | 0 |
| Nov 1–Dec 1 | SOL | 180 | 5.2350 | 5.2350 | 3.0308 | 3.0308 | 7 | 7 | 0 |
| Dec 1–Jan 1 | BTC | 186 | 2.6900 | 2.6920 | 5.0972 | 2.0496 | 12 | 15 | 3 |
| Dec 1–Jan 1 | ETH | 186 | -3.4167 | -2.5951 | 7.2533 | 5.6539 | 16 | 17 | 1 |
| Dec 1–Jan 1 | SOL | 186 | 1.5942 | 0.4198 | 2.6113 | 2.6113 | 18 | 20 | 1 |

December results: BTC and ETH drawdown improved, ETH still lost money,
and SOL gave up return with no drawdown benefit. Active bars old/new:
BTC 183/139, ETH 185/157, SOL 172/132. The result is not a guarantee of
future profits or race eligibility. Further forward testing is required.

Raw response SHA-256:
- BTC: df6560960853ddc29e52de09287b00e2abfe9a343d6976c5f1a5a8f51b8ac6de
- ETH: 6138e8dcc38792ec76f532032e1aa5b89f4346372019255845124c15aecd2efc
- SOL: aa4a1cf2c2ea865a0d652b24704c3fea9abd454a8a8b7f338ca0ade16e11b1bd

Reproduce from repository root (requires Node/tsx and public data access):
```sh
mkdir -p market-data
for asset in BTC ETH SOL; do
  curl -fsS https://api.hyperliquid.xyz/info -H 'Content-Type: application/json' \
    -d "{\"type\":\"candleSnapshot\",\"req\":{\"coin\":\"$asset\",\"interval\":\"4h\",\"startTime\":1790812800000,\"endTime\":1798761600000}}" > "market-data/$asset.json"
done
git worktree add --detach ../race-baseline f16b8fc0551835837a8cd1aa0234ebf6458cc72d
npm install
for asset in BTC ETH SOL; do
  npm run backtest -- "$asset" "market-data/$asset.json" 2026-12-01 2027-01-01
  BACKTEST_BASELINE_MODULE=../race-baseline/racer.ts npm run backtest -- "$asset" "market-data/$asset.json" 2026-12-01 2027-01-01
done
```
Repeat with 2026-11-01/2026-12-01 or 2026-10-15/2026-11-01.
Historical API retention may change; compare checksums where available.

## Local practice, actual current snapshots

Ran against Hyperliquid without wallet or Arena interaction. Each snapshot
had 120 closed 4h candles; last candle opened 2027-01-01 00:00 UTC.
The three markets were sampled at nearly the same time, not three
different Garage laps or three independent time windows.

| UTC observed | Market | Funding (fraction) | Decision | Target | Reason |
|---|---|---:|---|---|---|
| 07:48:12.206 | BTC | 0.0000125 | flat (hold) | none | Trend lacks entry confirmation |
| 07:48:12.090 | ETH | -0.0000050401 | flat (hold) | none | Trend lacks entry confirmation |
| 07:48:12.689 | SOL | 0.0000125 | flat (hold) | none | Range waiting for extreme |

These are three local runs, not Arena practice credit. No trade was sent.
The user must run actual Garage practice and submit the returned evidence
if required by the Quality Check.

## Verification

- TypeScript compile check of Racer, SDK, practice, replay and strategy tests: passed.
- Six deterministic automated tests passed: invalid interval/OHLC; missing
  history/unordered bars; hold versus exit; upward/downward path; BTC adverse
  side exit versus SOL; sizing bounds and stops. Synthetic fixtures are
  correctness checks only, not trading evidence.
- The live signature/payload, SDK, Agent files, workflows, keys, and position
  state were not changed. The only Arena driver change is mapping a deliberate
  exit to target 0 using the existing signed order path. Actual Arena zero
  target execution, new Quality Check score, and weekly results remain unverified.

## 2027-01-01 — cadence and legacy target review

Broader 4h entry routes: directional EMA pullback continuation near EMA21
and recovery from a recent range stretch. Primary entries remain unchanged.
Secondary entries may open/reverse or replace an old sub-0.10x target, but do
not resize an already established same-side target; secondary size is capped
at the 0.20x base. Confirmed target bounds remain 0.10x to 1.00x per market.
A validated neutral snapshot retires legacy nonzero targets below 0.10x;
invalid or missing data does not. Flat without a legacy position remains no-op.

Same historical candles and next-open replay assumptions as above, comparing
the immediate previous revision e4ce6fd to this revision. Each market/month
starts flat. Fee: 0.05% per unit of turnover; historical funding, slippage and
intrabar stop execution are not modelled. Orders are simulated target changes,
not confirmed Arena fills. Dates UTC.

| Month | Asset | Orders old → new | Return % old → new | Max drawdown % old → new |
|---|---|---:|---:|---:|
| 2026-11 | BTC | 19 → 20 | 6.9462 → 7.0624 | 3.3148 → 3.3148 |
| 2026-11 | ETH | 16 → 16 | 9.1457 → 9.1457 | 1.7664 → 1.7664 |
| 2026-11 | SOL | 7 → 8 | 5.2350 → 5.5045 | 3.0308 → 3.2335 |
| 2026-12 | BTC | 15 → 17 | 2.6920 → -0.6431 | 2.0496 → 4.4372 |
| 2026-12 | ETH | 17 → 18 | -2.5951 → -0.6614 | 5.6539 → 4.0284 |
| 2026-12 | SOL | 20 → 21 | 0.4198 → -1.2005 | 2.6113 → 2.6113 |

Total simulated target changes: 94 → 100 (+6.4%). Returns and risk are mixed; December BTC and SOL returns deteriorate while ETH improves. December BTC drawdown rises. These samples were consulted during tuning, not independent out-of-sample evidence. The higher cadence is a deliberate trade-off, not a profitability claim.

### Local practice using actual Hyperliquid snapshots

| Observed UTC | Asset | Last closed candle open UTC | Decision / target from flat |
|---|---|---|---|
| 2027-01-01T08:39:27.273Z | BTC | 2027-01-01T04:00:00.000Z | long / 0.2 |
| 2027-01-01T08:39:28.102Z | ETH | 2027-01-01T04:00:00.000Z | long / 0.2 |
| 2027-01-01T08:39:27.312Z | SOL | 2027-01-01T04:00:00.000Z | flat / hold |

120 closed 4h candles per market. These local snapshots are not three separate Garage practice laps; no order was transmitted. With a recorded legacy SOL target, the new mapping would request zero, subject to Arena acceptance. Eight deterministic tests passed and TypeScript compilation passed. SDK, Agent, workflow and keys unchanged. Live execution and Quality Check score are unverified.

## 2027-01-01 — remove mandatory minimum target

Baseline: `bcd293eb27c08a67f9ea38ede5103b0f3d8d3cce`. This update supersedes
the minimum and legacy retirement rules in the previous section. The 0.20x
base and 1.00x absolute per-market cap remain. Existing conviction, ATR
and regime multipliers are unchanged; secondary entries retain their base
size cap. A legitimate nonzero target below 0.10x is permitted, rounded to
0.01x. A neutral signal no longer closes a position merely because it is
small; secondary entry-only signals hold any established same-direction
position, regardless of size. Explicit adverse-side and extreme-risk exits
still apply. The current risk formula is not forced to reach 1.00x.

Same archived Hyperliquid 4h candles, dates, 120-bar history, next-open
execution and 0.05% one-way cost as above. Both baseline and candidate use
their own target mapping (including explicit exits). The replay CLI now
uses the baseline module's exported target mapping when available.
These are six asset-month replays, not statistically independent results.

| UTC month | Market | Changes old/new | Return % old/new | Max DD % old/new |
|---|---|---:|---:|---:|
| 2026-11 | BTC | 20 / 20 | 7.0624 / 7.1714 | 3.3148 / 3.3148 |
| 2026-11 | ETH | 16 / 16 | 9.1457 / 9.9720 | 1.7664 / 1.7664 |
| 2026-11 | SOL | 8 / 8 | 5.5045 / 6.2810 | 3.2335 / 2.5213 |
| 2026-12 | BTC | 17 / 17 | -0.6431 / 0.1036 | 4.4372 / 3.8484 |
| 2026-12 | ETH | 18 / 18 | -0.6614 / -0.4394 | 4.0284 / 3.5801 |
| 2026-12 | SOL | 21 / 21 | -1.2005 / -0.9801 | 2.6113 / 2.5189 |

Target changes: 100 -> 100. Return improved in 6/6 samples; drawdown
decreased in 4/6 and was unchanged in 2/6. Maximum sampled drawdown:
4.4372% -> 3.8484%. December ETH and SOL remained negative. Historical
funding, slippage, intrabar stops and actual Arena fills are not modeled.
This is not independent out-of-sample evidence; no future result guaranteed.

Reproduce using the archived candle files and:
```sh
git worktree add --detach ../race-before-no-min bcd293eb27c08a67f9ea38ede5103b0f3d8d3cce
npm install
for asset in BTC ETH SOL; do
  npm run backtest -- "$asset" "market-data/$asset.json" 2026-12-01 2027-01-01
  BACKTEST_BASELINE_MODULE=../race-before-no-min/racer.ts npm run backtest -- "$asset" "market-data/$asset.json" 2026-12-01 2027-01-01
done
```
Repeat for 2026-11-01 to 2026-12-01.

### Current local practice (public data only)

| Observed UTC | Asset | Last closed candle open UTC | Decision / target from flat |
|---|---|---|---|
| 2027-01-01T10:08:43.471Z | BTC | 2027-01-01T04:00:00.000Z | long / 0.2 |
| 2027-01-01T10:08:44.504Z | ETH | 2027-01-01T04:00:00.000Z | long / 0.2 |
| 2027-01-01T10:08:43.624Z | SOL | 2027-01-01T04:00:00.000Z | flat / hold |

120 closed 4h candles per market. These are local snapshot checks, not
Garage laps. No wallet or orders used. Nine deterministic tests passed,
including a confirmed volatile signal below 0.10x, and TypeScript compile
passed. SDK, agent, data, signal, regime, Arena driver, workflow and
persistent position state unchanged. Live activation and Quality Check
remain to be verified after the next Racer run.
