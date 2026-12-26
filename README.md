# Solana Memecoin Desk

Read-only trading desk for the public burner wallet. The terminal shows the latest desk snapshot, the live on-chain SOL balance, public SOL/USD candles, and the rules the desk is running. Nothing on the page is a simulated trade, balance, or P&L.

Hosted at [iamgaurangdesai.github.io/soldashboard](https://iamgaurangdesai.github.io/soldashboard/).

## Enable GitHub Pages

The site is the repository root. There is no build step.

1. Push this repo to `iamgaurangdesai/soldashboard` on the `main` branch. The workflow only runs from `main`.
2. Open **Settings → Pages → Build and deployment**.
3. Set **Source** to **GitHub Actions**.
4. Push to `main`, or run the **Deploy GitHub Pages** workflow by hand. `.github/workflows/pages.yml` publishes the root, including `data/snapshot.json`.
5. When the job is green, the site is at `https://iamgaurangdesai.github.io/soldashboard/`.

On the free plan the repository needs to be public for that GitHub Pages URL. The page is read-only: it does not sign, and it does not hold a key.

## Preview locally

Serve the root over HTTP. Opening `index.html` as a file will not load the snapshot.

```bash
python3 -m http.server 4173
```

Then open `http://127.0.0.1:4173/`.

## What updates on its own

- `data/snapshot.json` loads on open, every 60 seconds, and when you press **Refresh**. The request uses `?t=` so the browser does not keep a stale copy.
- The wallet SOL balance is read with `getBalance` for `3BtuzxG9dAc4p45zUE9Zhh4nNu6JdcFGzno3kfRSp1r5`. The page tries the keyless public endpoint `https://solana-rpc.publicnode.com` first. `https://api.mainnet-beta.solana.com` refuses browser requests that send an `Origin` header (HTTP 403), so that URL is the second attempt, not the one used on a normal load.
- SOL/USD comes from the public Jupiter price API (`lite-api.jup.ag/price/v3`), then CoinGecko’s simple price if Jupiter does not answer.
- When the balance call succeeds, the balance reads **Live on-chain** and the USD value uses the live price when that call also succeeds. If a public call is rate-limited or blocked, that figure falls back to the snapshot and the label reads **Snapshot**.
- SOL/USD candles load from Binance public klines (`data-api.binance.vision`, then `api.binance.com`), then Kraken, then CoinGecko OHLC. The chart labels the source and the real bar interval. If every feed fails, the panel says so and draws no candles.

A snapshot push is still required for positions, checks, events, and the loop status. The balance and price do not wait for a deploy.

## Snapshot file

`data/snapshot.json` is the desk’s sanitized state. Keep RPC values as hostnames (`mainnet.helius-rpc.com`), never full authenticated URLs. Do not put keys, seeds, or `.env` values in this file.

| Field | Meaning |
| --- | --- |
| `updatedIst` | When the desk wrote the file, already formatted in IST. Shown in the header. |
| `loop` | `running`, `killSwitch`, `liveMode`, `autoBuy`, `autoSell`, `startedIst`, `endsIst`. The pill is **Kill Switch**, **Running**, or **Stopped**. |
| `wallet` | Public `address`, `sol`, `usd`, `solPriceUsd`, `ticketSol`, `feeReserveSol`, `ticketsAffordable`. Used when a live call fails. Tickets on screen are recomputed from a $25 ticket and a 0.03 SOL fee reserve when a price is available. |
| `pnl` | `realizedTodayUsd`, `unrealizedUsd`, `dailyLossCapUsd`, `dailyLossUsedUsd`. |
| `limits` | `maxOpen`, `maxEntriesPerDay`, `entriesToday`. |
| `openPositions` | Empty array shows “Flat — waiting for setups...”. |
| `closedTrades` | Section is omitted while this array is empty. Newest first. The table shows every row up to 80; longer lists keep the newest 80, note “Showing 80 of N”, and offer **Show more** to reveal the next older rows. The header count stays the full length. |
| `rpc` | `primary` hostname, `slot`, and `endpoints[]` with `host`, `role`, `cooling`, `latencyMs`. `latencyMs: -1` means not probed. Healthy means not cooling. |
| `checks` | Scanner rows. Newest first. `mode` is `live`, `paper`, or `check`. Filters are **All**, **Live**, and **Paper** (`check` stays under All). Filters run on the full array; the table then shows the newest 80 matches when more remain, with “Showing 80 of N” and **Show more**. Passed/scanned counts still use every check. Changing a filter returns the table to the newest 80 matches. |
| `events` | Newest first. The log count is the full merged line count. The tail paints the newest 80 lines when the log is longer, notes “Showing 80 of N”, and **Show more** reveals older lines. |
| `notice` | Banner when `text` is non-empty. `tone` is `warn`, `info`, or `bad`. Optional `lead`. |
| `scannerNote` | One line under the scanner title. |

Open position fields the table reads:

```json
{
  "symbol": "ADAM",
  "entry": 0.0000124,
  "current": 0.0000151,
  "pnlPct": 21.77,
  "pnlUsd": 5.44,
  "held": "26m",
  "nextExit": "Stop −30%"
}
```

`mint` is optional. When it is a Solana address, the symbol links to Solscan. `entryUsd`, `currentUsd`, `pnlPercent`, and `heldFor` are accepted as aliases.

Closed trade fields:

```json
{
  "symbol": "BEAT",
  "closedIst": "4:02 PM",
  "entry": 0.001,
  "exit": 0.0008,
  "pnlPct": -20,
  "pnlUsd": -5,
  "held": "2h 10m",
  "reason": "stop_loss"
}
```

Scanner check fields: `timeIst`, `mode`, `symbol`, `verdict`, `reason`, `liqUsd`, `ageMin`, `lpLockedPct`, `top10Pct`, `insiders`, `graphInsiders`. Use `-1` when a graph-insider count was not measured.

### Refreshing the snapshot

Write a new `data/snapshot.json` and push it to `main`. Pages redeploys, and open browsers pick the file up on the next poll or **Refresh**. The desk should overwrite this file with sanitized public fields only.

Numbers that move with the market (balance, price, tickets) update in the browser. Loop status, positions, checks, and events update only when the snapshot changes.

## Active rules

**Entry Gates**, **Exit Tripwires**, and **Risk & Execution** are the desk’s public parameters, compiled into `app.js`. They are not read from the snapshot. When those parameters change, update `app.js` and push. The header and the KPI strip still follow the snapshot and the live balance.

## Security

This repository must not contain private keys, seed phrases, API keys, `.env` files, or authenticated RPC URLs. The only wallet address in the page is the public burner above. Solscan links use that address, or a position `mint` when the snapshot includes one.

## Layout

```
index.html
styles.css
app.js
data/snapshot.json
.github/workflows/pages.yml
.nojekyll
```

The first screen is the desk terminal: balance, Grok Wheel (the ten door modules plus scanned tickers from `checks`), verdict and position, SOL/USD candles, and `tail -f wheel.log` built from `events` and `checks`. Scanner door checks, active rules, RPC health, and closed trades (when the snapshot has any) sit below that. The wheel’s radar, beams, and transmitting label are motion only. They do not add log lines or prices.
