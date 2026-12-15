# Spider-Man Telegram Bot

A TypeScript Cloudflare Worker for group news, market quotes and economic calendars.
It sends a Hacker News digest daily at **10:30 UTC+8** and a fresh market brief at **11:00 UTC+8**. `/brief` reuses complete reports for 24 hours and degraded reports for 5 minutes; individual queries remain available.

[English](README.md) · [简体中文](i18n/README.zh-CN.md) · [Changelog](CHANGELOG.md)

## Commands

Public commands work for every member of the configured group. Commands from other groups and private chats are ignored.

| Command | Result | Application cache |
| --- | --- | --- |
| `/brief` | Mobile market brief; scheduled refresh bypasses cache | Complete: 24 hours; degraded: 5 minutes; history: 7 days |
| `/top10hn` | Top 10 valid stories in the order supplied by Hacker News | 2 hours |
| `/top10ars` | Latest 10 Ars Technica RSS articles, with excerpts and dates | 2 hours |
| `/btc` | CoinGecko USD batch quotes with Coinbase fallback; unavailable pairs remain visible | None |
| `/coin [symbol or ID]` | One coin's USD price and 24h change; defaults to BTC | None |
| `/stocks` | Ten US-listed stocks, including Anthropic (ANT), with daily changes | None |
| `/oil` | Brent/WTI Futures and Metro Manila gasoline/Diesel reference prices | None |
| `/market` | S&P 500, Nasdaq Composite, DXY, US 10Y Treasury yield and VIX | None |
| `/calendar` | Official FOMC, CPI, Employment Situation and EIA releases over the next 7 days | None |
| `/calendar 30` | The same calendar over the next 30 days | None |
| `/eth` | ETH/BTC prices, Ethereum DeFi TVL, protocols, stablecoins and DEX volume | 2 hours |
| `/exrate` | USD exchange rates for PHP, MYR, TWD, HKD, CNY, THB and VND | 2 hours |
| `/status` | Recent source results, request duration, last success and live Webhook status | Owner only |
| `/flushcache` | Clear every key in the bound KV namespace, including status records | Owner only |

`/btc` requests BTC, ETH, BNB, SOL, TON, DOT, LINK, AVAX, UNI, AAVE and PAXG. The group receives one quote-card photo. Its caption is a single link to the same 24-hour HTML snapshot. Each card links to its CoinGecko page and shows the coin logo, USD price, 24h change and 7-day chart. One separate batch retrieves chart history. CoinGecko queries all current prices in one batch and retries only missing/stale results once; Coinbase fetches only unresolved pairs, with at most four concurrent requests and pacing between chunks. The combined per-coin budget is three attempts across both sources, with a 4-second request timeout. Responses honor Retry-After; long rate-limit windows stop retries. Primary quotes older than five minutes are rejected. A missing 24-hour change never discards a valid price; no previous prices are reused.
`/alert` is not implemented, and there is no background market polling.

`/coin` defaults to BTC. Examples: `/coin eth`, `/coin PAXG`, `/coin doge` and `/coin shiba-inu`. Known coins use the existing quote sources; other coins are resolved through CoinGecko search with an exact symbol, ID or full-name match. For duplicate symbols, the highest-ranked coin is selected, and the resolved ID is shown. Explicit IDs take priority. Unknown coins return `找不到这个币`; source failures and missing prices are reported separately. Arbitrary tokens use CoinGecko quotes only, so a shared ticker cannot select an unrelated Coinbase asset. No previous quotes are reused.

Configure `COINGECKO_API_KEY` for production: anonymous CoinGecko calls can be rate-limited on shared Worker egress. The key is sent only in the `x-cg-demo-api-key` header. The Crypto section footer identifies the data sources; Coinbase exchange USD prices can differ from CoinGecko aggregate prices.

## Market brief

The report contains market overview, Crypto (including PAXG), stocks, USD rates, oil/Philippine fuel and the next seven days of economic events, in that order. It uses the approved dark mobile layout with large navigation buttons, green/red changes and currency flags. Stock and Crypto logos are cached project assets embedded in the page.

Crypto and stocks embed the same clickable quote cards and sparklines as the standalone quote pages. All logos and chart data are embedded in the seven-day brief snapshot. Timestamps appear below the symbol in muted text, without a “报价时间：” prefix or a separate full-width row. Crypto uses the source timestamp when available, otherwise the report generation time; the report header states UTC+8 once. Crypto changes cover 24 hours; stock changes are relative to the previous session's close.

At 11:00 UTC+8 the scheduled job bypasses the latest report and currency caches. The report waits for five sequential batches: Crypto and exchange rates, market overview, two groups of five stocks, then oil and calendar. Each upstream has its own timeout. Failed sources are listed after all batches finish. A trend batch has a 5-second timeout and one retry for transient failures without Retry-After. Missing series can use a labeled complete batch saved within 48 hours. Prices remain live-only. Missing sections or cached trends mark the report degraded and shorten the latest pointer from 24 hours to 5 minutes. The next /brief after expiry regenerates on demand. Watchlist changes invalidate the latest pointer. Historical links retain immutable snapshots for 7 days. Opening a page never fetches upstream data or sends messages.

Open **数据缺失与重试记录** at the top of a report to see source failures and trend retries. Diagnostics stay with the snapshot for 7 days. Search Workers Logs for the Telegram diagnostic code in `traceId`. Check `brief_degraded` or `brief_diagnostics` for the collected issues and `crypto_trends_incomplete` for each trend attempt. A timeout before headers cannot distinguish connection queueing from upstream latency.

The Worker waits up to 10 seconds for Cloudflare Workers KV to confirm the report snapshot write before sending its link. If that write times out, the scheduled job sends a plain error notice to the configured Telegram group and Cloudflare records the job as failed. The latest-report pointer uses the one-second cache deadline. A pointer write failure still allows the Worker to send the saved snapshot.

Set `BRIEF_BASE_URL` to the current Worker HTTPS origin. Random report links open without login; anyone with a link can view it. KV is eventually consistent, so concurrent first requests in different regions can generate duplicate reports; overlapping requests within an isolate are coalesced. Flushing KV invalidates report links too.

## Quotes and display

### Stocks

`/stocks` sends one quote-card photo with one 24-hour HTML snapshot link. Each card opens its Yahoo Finance ticker. The lines use 5-minute regular-session closes and the colors reflect change against the prior close.

| Symbol | Instrument |
| --- | --- |
| AAPL | Apple |
| NVDA | NVIDIA |
| TSLA | Tesla |
| TSM | Taiwan Semiconductor Manufacturing Company US ADR |
| AMZN | Amazon; represents the parent company of AWS |
| MSFT | Microsoft |
| ANT | Anthropic Class A |
| NET | Cloudflare |
| META | Meta Platforms |
| GOOGL | Alphabet Class A |

PAXG uses the CoinGecko ID `pax-gold` with Coinbase `PAXG-USD` fallback; its price is USD per token.
Anthropic IPO metadata without an actual first trade is shown as unavailable rather than as a traded quote.

Quotes use the regular trading session, including the most recent session when the market is closed.
Changes are relative to the previous session's close. The footer shows the source quote time in UTC+8.

### International oil and Philippine fuel

`/oil` shows Brent (`BZ=F`) and WTI (`CL=F`) Futures in **USD/barrel**, then Metro Manila / NCR averages for **Unleaded 91** and **Diesel** in **PHP/liter**.
Unleaded 91 is RON 91 unleaded gasoline. Philippine figures come from [GasWatch PH](https://gaswatchph.com/), which aggregates DOE advisories and community reports.
They are weekly regional reference prices; individual stations can charge different amounts.
The publication date is shown, with a warning when it is at least 14 days old. The source link remains clickable, with its Telegram preview disabled.

### Market overview

`/market` sends one photo with a single 24-hour snapshot link. The five cards display 5-minute session charts and link to their Yahoo Finance pages. The command uses `^GSPC`, `^IXIC`, `DX-Y.NYB`, `^TNX` and `^VIX`.
Index values are points, not USD amounts. Yahoo's `^TNX` already represents a percentage; its change is displayed in basis points (**1 bp = 0.01 percentage point**).

The mobile layout uses three lines per instrument: a bold name, value plus change, then the source timestamp. Groups are separated by a blank line; UTC+8 is stated once at the top. Values are not padded into wide columns.

Illustrative output, not a live quote:

```text
🌐 市场概览
报价时间：UTC+8

S&P 500
6,000.00  🔴 -1.00%
2026-10-17 04:00

US 10Y
4.250%  🟢 +2.0 bp
2026-10-17 03:00
```

`/stocks`, `/oil`, `/market` and `/calendar` make fresh requests with `cache: 'no-store'` and do not fall back to cached prices or calendars.
They identify unavailable sources while preserving successful results. Fresh requests do not remove upstream delays or turn weekly publications into live data.
The `cache_option_enabled` flag in `cloudflare.config.ts` enables this fetch option with the project's compatibility date.

## Economic calendar

`/calendar` defaults to the next 7 days; `/calendar 7` and `/calendar 30` are also accepted.
It fetches the [Fed meeting calendar](https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm), [BLS ICS schedule](https://www.bls.gov/schedule/news_release/bls.ics) and [EIA release schedule](https://www.eia.gov/petroleum/supply/weekly/schedule.php) on each request.

US Eastern times are converted through the IANA `America/New_York` timezone into UTC+8, including DST and date rollover.
EIA holiday exceptions replace ordinary Wednesday releases. FOMC dates use the final meeting day; the customary 14:00 ET release time is marked as an assumption subject to official changes.
Unavailable sources, changed formats or calendars that do not cover the requested period produce an incomplete-data notice. They are never treated as proof that no events are scheduled.
Calendar source links have previews disabled.

## Access control and diagnostics

`TELEGRAM_CHAT_ID` is both the scheduled group digest destination and the only group allowed to execute commands. No member-by-member allowlist is needed.
For `/status` and `/flushcache`, the Worker asks Telegram for the current group owner (`creator`) on every invocation. Ordinary administrators, former owners and anonymous senders are denied silently; failed owner lookup also denies access.
Anonymous administrators must switch to their personal identity to use these commands.

The setup script hides owner commands from public and administrator menus, adding them to the owner's `chat_member` menu only.
Menu visibility does not grant permission or hide messages already posted in the group. After an ownership transfer, rerun setup; if the former owner is no longer an administrator, also remove their old custom menu scope. Telegram cannot enumerate all historical user/language scopes.

`/status` reports observations from actual command calls, not continuous health probes. It queries Telegram Webhook status live.
Only result metadata, duration and last successful call time are stored under `status:v1:*`, for up to 30 days. Quote payloads, credentials and raw exception text are not stored in these records.
KV can lag under concurrent use. Cache-based results are labelled: a cache hit is not an upstream health check. Commands show “no record” until used; `/flushcache` resets the records.
Each diagnostics KV read or write has a one-second deadline. If status storage stalls, commands still return their source results and `/status` marks affected records as unavailable, preserving healthy records.
Business-cache reads and writes also have one-second deadlines. HN, Ars, exchange rates and ETH commands bypass unavailable caches and preserve fresh results when caching fails. Data-source observations have a 14-second deadline to leave time for the Telegram reply. Brief sections have a 12-second deadline and mark missing sources explicitly. Report pages return HTTP 503 when KV reads fail. `/flushcache` bounds each KV operation and its deletion loop, and reports failures or possible partial deletion without claiming success.

| Endpoint | Access |
| --- | --- |
| `GET /health` | Public health response |
| `POST /webhook` | Requires `X-Telegram-Bot-Api-Secret-Token` |
| `POST /trigger` | Same secret; forces a fresh market brief and sends it to the configured group |

An absent or incorrect secret rejects the protected HTTP request. Cron runs internally without this header.
Version preview URLs are disabled with `previewUrls: false` so older versions cannot provide an alternative unprotected entry point.

## Setup and deployment

Use Node.js 24.22+ LTS, npm, a Cloudflare account and a Telegram bot created through [@BotFather](https://t.me/botfather). Cloudflare CLI 1.0 delegates local development and builds to Vite with the Cloudflare Vite plugin.
Add the bot to the target group and obtain its numeric group ID. For a new bot without a registered Webhook, the Telegram `getUpdates` API can identify it after a group command is sent. Keep bot tokens out of browser URLs and logs.

For a **new installation**, copy `cloudflare.config.example.ts` to `cloudflare.config.ts`. Set your Worker name, `BRIEF_BASE_URL`, and Cloudflare `accountId` if needed. For an existing deployment, keep its configuration and KV ID. Local development uses local KV by default.

```bash
npm ci --ignore-scripts
npx cf auth login
npm run kv:create    # New installations only
```

Set the returned namespace ID on the `HN_STORIES` binding. For the first deployment, use your secret manager to prepare a dotenv or JSON file containing `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, and `TELEGRAM_WEBHOOK_SECRET`, then run:

```bash
npm run deploy -- --secrets-file /path/to/worker-secrets
```

Later deployments inherit existing Worker Secrets. To update one, run `npm run secret:put -- TELEGRAM_BOT_TOKEN`. For exchange rates, set `CURRENCY_API_KEY` with `npm run secret:put -- CURRENCY_API_KEY`.

Use a random 32–256-character Webhook secret containing letters, digits, underscores or hyphens.
Inject the same `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` and `TELEGRAM_WEBHOOK_SECRET` into the setup process using your secret manager, then run:

```bash
npm run telegram:setup
```

For a new bot, also supply `TELEGRAM_WEBHOOK_URL=https://your-worker.workers.dev/webhook` in that environment.
Otherwise the setup script reuses the current Webhook URL. It reads no local secret files and prints no credentials.
It configures the authenticated Webhook and the default, English and Chinese menus. Add other existing menu languages via `TELEGRAM_COMMAND_LANGUAGES` (comma-separated two-letter codes).

To upgrade an older deployment without Webhook authentication: store the shared secret and run setup before deploying the protected handler.
For later updates, validate and deploy code, then rerun menu setup whenever commands change:

```bash
npm run typecheck
npm test
npm run deploy
npm run telegram:setup
```

The tests run offline against the real TypeScript modules with mocked upstream APIs; they do not send Telegram messages or access Cloudflare credentials.
Production smoke checks can start with `/health`, followed by the relevant commands in the configured group.

### Configuration reference

| Setting | Purpose |
| --- | --- |
| `TELEGRAM_BOT_TOKEN` | Worker Secret and setup-process environment variable |
| `TELEGRAM_CHAT_ID` | Numeric allowed group ID, stored as a Worker Secret and supplied to setup |
| `TELEGRAM_REMINDER_CHAT_ID` | Optional Worker Secret for a positive Telegram user ID. Leave unset to disable private reminders. |
| `TELEGRAM_WEBHOOK_SECRET` | Shared secret for Webhook and manual trigger authentication |
| `COINGECKO_API_KEY` | CoinGecko Demo API key stored as a Worker Secret; never embedded in code or pages |
| `CURRENCY_API_KEY` | currencyapi.com key required for `/exrate` |
| `TELEGRAM_WEBHOOK_URL` | Setup-only URL; required when no Webhook exists |
| `TELEGRAM_COMMAND_LANGUAGES` | Setup-only additional menu languages |
| `BRIEF_BASE_URL` | HTTPS origin for report links sent by scheduled jobs |
| `HN_TOP_N` | Retained configuration value; the HN command fetches the top 10 |

The group receives the HN digest at 10:30 and the market brief at 11:00. Private check-in and daily report reminders run at 23:00, 00:00 and 01:00 (all UTC+8). The recipient must start a private chat with the bot first. Set the shell variable `CHAT_ID` to the recipient ID and run `npm run secret:put -- TELEGRAM_REMINDER_CHAT_ID --type secret_text --text "$CHAT_ID"`. Reminders never fall back to the group.

```ts
triggers: [ // UTC
  triggers.scheduled({ schedule: "30 2 * * *" }),
  triggers.scheduled({ schedule: "0 3 * * *" }),
  triggers.scheduled({ schedule: "0 15-17 * * *" }),
],
```

### Local commands

```bash
npm run dev             # Local Worker server
npm run test:scheduled  # Local server with Cron Trigger testing
npm run typecheck       # TypeScript validation
npm test                # Offline regression tests
npm run logs            # Stream live events from Workers Logs
npm run deploy          # Deploy Worker code and configured cron
npm run telegram:setup  # Configure Webhook and command menus
```

`npm run trigger` is an alias for scheduled local development; it does not invoke production. Use Cron Triggers in Local Explorer (`/cdn-cgi/local/explorer`) or request `/cdn-cgi/local/scheduled?cron=30+2+*+*+*` for HN and `/cdn-cgi/local/scheduled?cron=0+3+*+*+*` for the market brief.
Commit changes before deployment. All release entry points use deploy.sh and require Git, Bash, jq, tar and a supported Node.js with npm. Run `npm run deploy -- --dry-run` to check a clean HEAD archive with npm ci, typecheck, tests, build and Cloudflare validation. A live release records the full Git SHA in the Worker version message and verifies the active version ID. If verification fails, check the active deployment before retrying. Menu setup remains separate.

Menu-only maintenance can also use `POST /admin/commands/sync?language=zh` (languages: empty, `en`, `zh`) with a temporary `COMMAND_SYNC_TOKEN` in `X-Telegram-Bot-Api-Secret-Token`. It updates and verifies group, administrator and owner menus without changing the Webhook. Remove the temporary Secret after use; the endpoint rejects requests when it is absent.

Production uses `https://econ.kakacn.com` with the custom domain recorded in `cloudflare.config.ts`. Report links and the Telegram Webhook use this origin; `workersDev: false` and `previewUrls: false` keep the default and preview entry points disabled. During a future migration, the temporary-token-protected `POST /admin/webhook/migrate` preserves the shared Webhook Secret and pending updates, verifies the new URL, and sends a report to the group before the old route is disabled.

## Data sources and code

| Feature | Source | Main module |
| --- | --- | --- |
| Hacker News | Firebase HN API; retains supplied ranking order | `src/hn-api.ts` |
| Ars Technica | Ars Technica RSS | `src/ars-api.ts` |
| Crypto quotes | CoinGecko simple/price + Coinbase Exchange fallback | `src/crypto.ts` |
| Stocks, oil Futures, market indices | Yahoo Finance chart API | `src/yahoo-finance.ts`, `stocks.ts`, `oil.ts`, `market.ts` |
| Philippine fuel | GasWatch PH published Metro Manila averages | `src/oil.ts` |
| ETH brief | Coinbase prices, optional CoinGecko market caps, DeFiLlama | `src/eth-brief.ts` |
| USD exchange rates | currencyapi.com | `src/exrate-api.ts` |
| Economic calendar | Federal Reserve, BLS, EIA | `src/calendar.ts` |
| Diagnostics | Command observations and Telegram Webhook API | `src/monitoring.ts` |

`src/index.ts` routes commands and cron. `src/access.ts` verifies Webhook and group access; `src/telegram.ts` handles Telegram and owner lookup; `src/display.ts` provides formatting helpers.
`scripts/setup-telegram.mjs` registers menus and Webhook authentication. `tests/` covers source parsing, partial failures, cache compatibility, permissions and formatting.
`commands.txt` lists public commands; setup adds the two owner-only commands separately.

## Troubleshooting

**No reply:** use the configured group, check `/status` as owner, then inspect `npm run logs`. With Telegram privacy mode or multiple bots, address the command explicitly as `/market@YourBotUsername`. Check that the Webhook points to `/webhook` and uses the same secret as the Worker. Test `/health` for basic reachability.

**Owner command missing:** run setup with the current group credentials and relevant menu languages. Use your personal identity, not anonymous administrator mode. Manually typing a command does not bypass its owner check.

**Old timestamps or unavailable prices:** check the source timestamp and market session. No application cache does not guarantee live upstream data. Philippine fuel prices are weekly. A missing source remains unavailable rather than reusing an old quote.

**`/exrate` error:** confirm `CURRENCY_API_KEY`. The parser supports both flat and nested historical KV schemas and rejects missing/non-numeric rates before formatting.

**No daily digest:** confirm both group digest cron entries: `30 2 * * *` for HN at 10:30 UTC+8 and `0 3 * * *` for the market brief at 11:00 UTC+8. Inspect cron and Telegram delivery logs. `POST /trigger` with the shared secret sends a fresh market brief; it does not run the HN digest. Local scheduled testing does not verify production delivery.

**Historical brief unavailable:** use the button in the original Telegram message to view its snapshot for up to 7 days from generation. `/brief` returns the latest report, rather than a history index. Expired or deleted snapshots return HTTP 410; requesting a new brief does not restore them. `/flushcache` deletes historical reports too.

## License

[ISC](https://choosealicense.com/licenses/isc/)
