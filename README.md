# Swap Alien

An Alien mini app that lets users sell native Aliencoin (ALIEN) for **native Solana mainnet SOL**, valued at **$0.1001 per ALIEN** using live SOL/USD spot pricing.

- **Frontend**: Next.js static export on GitHub Pages (`https://alijinie.github.io/swap-alien/`)
- **Backend**: Cloudflare Worker `swap-alien-api` with a D1 database and a 1-minute cron trigger
- **Wallet**: Alien SSO (`@alien-id/miniapps-auth-client`), Alien Payment request (`@alien-id/miniapps-react`), and the Alien Solana wallet (`@alien-id/miniapps-solana-provider`)
- **Treasury owner**: `FtL6v99sDn627cB7GUzg5Xke7SdawmSw8ELErxKYXWBb` (holds wrapped SOL `wSOL` with an SPL Token delegate allowance)

## How it works

1. The user enters a target **SOL** amount (or picks a USD preset / Max). The app calculates the exact ALIEN amount at **$0.1001 per ALIEN** converted with live SOL/USD spot pricing.
2. `POST /api/orders` fetches the live SOL/USD price (with a 2% slippage check against `quotedSolUsdMicros`), checks the per-user USD-equivalent quota, locks the exact `solLamports` and `alienUnits`, and returns an invoice plus the ALIEN payment request.
3. The user approves the ALIEN payment inside Alien. The `payment:request` bridge call uses `token: "ALIEN"`, `network: "alien"`, and the order invoice.
4. Alien sends a signed webhook (`POST /api/webhooks/payment`, v3 Ed25519) to the Worker. The Worker verifies the signature, checks recipient/amount/network/decimals, converts the reservation to used quota, and marks the order paid.
5. The Worker builds a single atomic Solana transaction signed by the delegate:
   - creates the delegate's wSOL ATA idempotently,
   - transfers `solLamports` wSOL from the treasury wSOL ATA via delegate allowance,
   - closes the delegate's wSOL ATA (unwrapping to native SOL and refunding the rent in the same transaction), and
   - sends exact native SOL lamports to the user's connected Alien Solana wallet.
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
- The treasury wallet (`FtL6v99sDn627cB7GUzg5Xke7SdawmSw8ELErxKYXWBb`) keeps custody of its wSOL; the delegate only has an SPL Token allowance and can be revoked to `0 SOL` at any time.
- Because the delegate unwraps wSOL by closing its own temporary ATA inside the same transaction, ATA rent (~0.00204 SOL) is recycled on every payout. Keep ~0.05 SOL on the delegate wallet for transaction fees and transient rent.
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

Requirements: Node 24+ (the Worker tests use `node:sqlite`), npm, and optionally the Cloudflare Wrangler CLI via `npx wrangler`.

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
| `ALIEN_MINIAPP_ADDRESS` | Provider/miniapp address (32 hex chars). Used as the Alien JWT audience and default payment recipient. |
| `ALIEN_PAYMENT_RECIPIENT` | Optional override for the ALIEN payment recipient. Defaults to `ALIEN_MINIAPP_ADDRESS`. |
| `TREASURY_OWNER` | Solana treasury owner wallet (`FtL6v99sDn627cB7GUzg5Xke7SdawmSw8ELErxKYXWBb`). |
| `WSOL_MINT` | Wrapped SOL mint (`So11111111111111111111111111111111111111112`). |
| `SOL_PRICE_USD_MICROS` | Optional fixed SOL/USD price override in micro-USD (for local dev/testing only). |
| `MAX_USD_UNITS_PER_TX`, `MAX_USD_UNITS_PER_USER`, `MIN_USD_UNITS` | USD-equivalent limits (6 decimals). |
| `ORDER_TTL_SECONDS`, `MAX_PENDING_ORDERS_PER_USER`, `PRIORITY_FEE_MICROLAMPORTS` | Order timing and Solana priority fee. |
| `ENABLE_TEST_ORDERS`, `ALLOW_TEST_WEBHOOKS` | Staging/testing toggles. Keep `ALLOW_TEST_WEBHOOKS = "false"` in production. |
| `ADMIN_ALIEN_IDS` | Comma-separated Alien user IDs allowed to use `/api/admin/*`. |
| `DELEGATE_PUBKEY` | Expected wSOL delegate pubkey. |

Secrets (set with `npx wrangler secret put <NAME>`):

- `WEBHOOK_PUBLIC_KEY` — Alien Dev Portal payment webhook Ed25519 public key (hex).
- `DELEGATE_SECRET_KEY` — 64-byte secret key for the wSOL delegate (base64 or JSON byte array).
- `SOLANA_RPC_URL` — HTTPS Solana mainnet RPC endpoint.

## Admin bootstrap (inside Alien)

1. Open the deployed app inside Alien with a wallet listed in `ADMIN_ALIEN_IDS`.
2. Open **Admin** from the header.
3. Connect the treasury owner Solana wallet (`FtL6v99sDn627cB7GUzg5Xke7SdawmSw8ELErxKYXWBb`).
4. Use **Wrap SOL to wSOL** to fund the treasury's canonical wSOL ATA.
5. Approve a delegate allowance in SOL (e.g. `0.1` SOL; revoke to `0` at any time).
6. Send `~0.05 SOL` to the delegate address for transaction fees and transient unwrap rent.

## API overview

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | None | Worker health check. |
| `GET` | `/api/config` | None | Public swap config (live SOL/USD price, limits, treasury owner, wSOL mint). |
| `GET` | `/api/me` | Bearer | Current Alien user, admin flag, USD-equivalent quota summary, last 25 orders. |
| `POST` | `/api/orders` | Bearer | Create an order from `solLamports`, `usdUnits`, or `alienUnits` plus `payoutAddress` (optional `quotedSolUsdMicros`, `test: true`). |
| `GET` | `/api/orders/:invoice` | Bearer | Fetch one of your orders. |
| `POST` | `/api/orders/:invoice/cancel` | Bearer | Cancel a pending order and release its reservation. |
| `POST` | `/api/webhooks/payment` | Ed25519 | Alien payment webhook v3. |
| `GET` | `/api/admin/state` | Admin bearer | Treasury wSOL/native balances, delegate, live price, readiness, limits, recent orders/failures. |
| `POST` | `/api/admin/lookup-wsol` | Admin bearer | Find wSOL token accounts and native SOL balance for a wallet. |
| `POST` | `/api/admin/treasury` | Admin bearer | Validate and save the treasury wSOL account. |
| `POST` | `/api/admin/prepare-wrap` | Admin bearer | Build an unsigned SOL → wSOL wrap transaction for the treasury owner to sign. |
| `POST` | `/api/admin/prepare-approve` | Admin bearer | Build an unsigned `approveChecked` transaction (wSOL, 9 decimals). |
| `POST` | `/api/admin/prepare-fund-fee` | Admin bearer | Build an unsigned SOL transfer to the delegate. |
| `POST` | `/api/admin/tx-status` | Admin bearer | Check a Solana signature's confirmation status. |
| `POST` | `/api/admin/retry` | Admin bearer | Retry a failed payout or approve a late payment. |
