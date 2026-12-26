# Swap Alien

An Alien mini app that lets users sell native Aliencoin (ALIEN) for **native Solana mainnet SOL**, valued at **$0.1001 per ALIEN** using live SOL/USD spot pricing.

- **Frontend**: Next.js static export on GitHub Pages (`https://alijinie.github.io/swap-alien/`)
- **Backend**: Cloudflare Worker `swap-alien-api` with a D1 database and a 1-minute cron trigger
- **Wallet**: Alien SSO (`@alien-id/miniapps-auth-client`), Alien Payment request (`@alien-id/miniapps-react`), and the Alien Solana wallet (`@alien-id/miniapps-solana-provider`)
- **Payout wallet**: `9bEdMtXpTtGkr3VQJBCnQdz9RqAArqLQv3c8R8HSFpgb` (holds native SOL directly; sends a single `SystemProgram.transfer` per paid order)
- **ALIEN payment recipient**: `aln1qqqqqqgpqqqqqqqqgjjrtkf9wgjy4auw` (`0000000101000000000044a435d92572`)

## How it works

1. The user enters a target **SOL** amount (or picks a USD preset / Max). The app calculates the exact ALIEN amount at **$0.1001 per ALIEN** converted with live SOL/USD spot pricing.
2. `POST /api/orders` fetches the live SOL/USD price (with a 2% slippage check against `quotedSolUsdMicros`), checks the per-user USD-equivalent quota, locks the exact `solLamports` and `alienUnits`, and returns an invoice plus the ALIEN payment request.
3. The user approves the ALIEN payment inside Alien. The `payment:request` bridge call uses `token: "ALIEN"`, `network: "alien"`, and the order invoice.
4. Alien sends a signed webhook (`POST /api/webhooks/payment`, v3 Ed25519) to the Worker. The Worker verifies the signature, checks recipient (accepting equivalent 32-char hex or `aln1...` Bech32), amount, network, and decimals, converts the reservation to used quota, and marks the order paid.
5. The Worker builds and signs a single direct `SystemProgram.transfer` transaction from the payout wallet (`DELEGATE_PUBKEY` / `DELEGATE_SECRET_KEY`) straight to the user's connected Alien Solana wallet.
6. The frontend polls `GET /api/orders/:invoice` every 2 seconds until the order reaches a terminal state.

### Limits

Defaults (USD-equivalent, configurable on the Worker):

| Setting | Default | Meaning |
| --- | --- | --- |
| `MAX_USD_UNITS_PER_TX` | `1000000` | $1.00 equivalent max per swap |
| `MAX_USD_UNITS_PER_USER` | `1000000` | $1.00 equivalent lifetime per Alien ID (`sub`) |
| `MIN_USD_UNITS` | `10000` | $0.01 equivalent minimum payout |
| `ORDER_TTL_SECONDS` | `900` | Unpaid orders expire after 15 minutes |
| `MAX_PENDING_ORDERS_PER_USER` | `3` | Max simultaneous pending orders per user |

Legacy `MAX_USDC_UNITS_PER_TX`, `MAX_USDC_UNITS_PER_USER`, and `MIN_USDC_UNITS` env vars continue to work as fallbacks.

### Payout safety

- The signed payout transaction and its `lastValidBlockHeight` are persisted **before** the first broadcast.
- The cron re-broadcasts the exact same signed bytes while the block height is still valid, so a retry can never pay twice.
- Keep only the native SOL float needed for active swaps in the payout wallet (`9bEdMtXpTtGkr3VQJBCnQdz9RqAArqLQv3c8R8HSFpgb`). You can top it up directly from any Solana wallet or exchange—no wSOL wrapping or delegate approvals are required.
- Live SOL/USD pricing falls back across Coinbase, Kraken, and Binance with a 30-second cache and sanity bounds (`$1`–`$100,000`).
- Brand-new empty recipient wallets need at least `0.00089088 SOL` total to satisfy Solana rent exemption.

## Database migration (existing D1)

If upgrading an existing `swap-alien-db` D1 database created for the previous USDC version, run:

```bash
cd worker
npx wrangler d1 execute swap-alien-db --remote --file=./migrations/0001_sol_payouts.sql
```

Fresh installs can run `npm run db:schema:remote` directly.

## Local development

Requirements: Node 22+, npm, and optionally the Cloudflare Wrangler CLI via `npx wrangler`.

### Worker

```bash
cd worker
npm install
npm test
cp .dev.vars.example .dev.vars   # fill in local values (never commit .dev.vars)
npm run db:schema:local
npm run dev
```

### Frontend

```bash
npm install
npm run dev
```

Quality checks:

```bash
npm run lint
npm run typecheck
npm run build
```

## Worker environment and secrets

Edit `worker/wrangler.toml` for non-secret variables:

| Variable | Purpose |
| --- | --- |
| `ALIEN_MINIAPP_ADDRESS` | Miniapp provider address (32 hex chars). Used as the Alien JWT audience (`auth.js`). |
| `ALIEN_PAYMENT_RECIPIENT` | Optional override for the ALIEN payment recipient (accepts 32-char hex or `aln1...` Bech32; normalized to hex). Defaults to `ALIEN_MINIAPP_ADDRESS`. |
| `DELEGATE_PUBKEY` | Public key of the direct native SOL payout wallet (reuses the existing variable name so secrets don't need to be rotated). |
| `SOL_PRICE_USD_MICROS` | Optional fixed SOL/USD price override in micro-USD (for local dev/testing only). |
| `MAX_USD_UNITS_PER_TX`, `MAX_USD_UNITS_PER_USER`, `MIN_USD_UNITS` | USD-equivalent limits (6 decimals). |
| `ORDER_TTL_SECONDS`, `MAX_PENDING_ORDERS_PER_USER`, `PRIORITY_FEE_MICROLAMPORTS` | Order timing and Solana priority fee. |
| `ENABLE_TEST_ORDERS`, `ALLOW_TEST_WEBHOOKS` | Staging/testing toggles. Keep `ALLOW_TEST_WEBHOOKS = "false"` in production. |
| `ADMIN_ALIEN_IDS` | Comma-separated Alien user IDs allowed to use `/api/admin/*`. |

Secrets (set with `npx wrangler secret put <NAME>`):

- `WEBHOOK_PUBLIC_KEY` — Alien Dev Portal payment webhook Ed25519 public key (hex).
- `DELEGATE_SECRET_KEY` — 64-byte secret key for the direct native SOL payout wallet (base64 or JSON byte array).
- `SOLANA_RPC_URL` — HTTPS Solana mainnet RPC endpoint.

## Funding payouts

1. Send native SOL directly to `9bEdMtXpTtGkr3VQJBCnQdz9RqAArqLQv3c8R8HSFpgb` from any Solana wallet or exchange (or use **Send SOL to payout wallet** in **Admin** inside Alien).
2. No wrapping or delegate approval is required.
3. Open **Admin** inside Alien to monitor the live balance, estimated max-size swaps remaining, readiness checks, and failed/late orders.

## API overview

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | None | Worker health check. |
| `GET` | `/api/config` | None | Public swap config (live SOL/USD price, limits, recipient hex & Bech32, payout wallet). |
| `GET` | `/api/me` | Bearer | Current Alien user, admin flag, USD-equivalent quota summary, last 25 orders. |
| `POST` | `/api/orders` | Bearer | Create an order from `solLamports`, `usdUnits`, or `alienUnits` plus `payoutAddress` (optional `quotedSolUsdMicros`, `test: true`). |
| `GET` | `/api/orders/:invoice` | Bearer | Fetch one of your orders. |
| `POST` | `/api/orders/:invoice/cancel` | Bearer | Cancel a pending order and release its reservation. |
| `POST` | `/api/webhooks/payment` | Ed25519 | Alien payment webhook v3 (accepts equivalent hex or `aln1...` Bech32 recipient). |
| `GET` | `/api/admin/state` | Admin bearer | Payout wallet balance, Alien recipient, live price, readiness, limits, recent orders/failures. |
| `POST` | `/api/admin/prepare-fund-wallet` | Admin bearer | Build an unsigned native SOL transfer to the payout wallet (alias: `/api/admin/prepare-fund-fee`). |
| `POST` | `/api/admin/tx-status` | Admin bearer | Check a Solana signature's confirmation status. |
| `POST` | `/api/admin/retry` | Admin bearer | Retry a failed payout or approve a late payment. |
