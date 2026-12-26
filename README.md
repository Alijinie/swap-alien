# Swap Alien

An Alien mini app that lets users sell native Aliencoin (ALIEN) for Solana mainnet USDC at a fixed **0.1001 USDC per ALIEN**.

- **Frontend**: Next.js static export on GitHub Pages (`https://alijinie.github.io/swap-alien/`)
- **Backend**: Cloudflare Worker `swap-alien-api` with a D1 database and a 1-minute cron trigger
- **Wallet**: Alien SSO (`@alien-id/miniapps-auth-client`), Alien Payment request (`@alien-id/miniapps-react`), and the Alien Solana wallet (`@alien-id/miniapps-solana-provider`)

## How it works

1. The user enters a target USDC amount (or picks a preset / Max). The app calculates the exact ALIEN amount with `ceil(usdcUnits * 1e9 / 100100)`.
2. `POST /api/orders` validates the request, checks the per-user quota, reserves the USDC amount, and returns an invoice plus the ALIEN payment request.
3. The user approves the ALIEN payment inside Alien. The `payment:request` bridge call uses `token: "ALIEN"`, `network: "alien"`, and the order invoice.
4. Alien sends a signed webhook (`POST /api/webhooks/payment`, v3 Ed25519) to the Worker. The Worker verifies the signature, checks recipient/amount/network/decimals, converts the reservation to used quota, and marks the order paid.
5. The Worker sends USDC from the treasury using an SPL Token delegate, then confirms the transaction and marks the order completed. The frontend polls `GET /api/orders/:id` every 2 seconds until the order reaches a terminal state.

### Limits

Defaults (configurable on the Worker):

| Setting | Default | Meaning |
| --- | --- | --- |
| `MAX_USDC_UNITS_PER_TX` | `1000000` | 1 USDC max per swap |
| `MAX_USDC_UNITS_PER_USER` | `1000000` | 1 USDC lifetime per Alien ID (`sub`) |
| `MIN_USDC_UNITS` | `10000` | 0.01 USDC minimum payout |
| `ORDER_TTL_SECONDS` | `900` | Unpaid orders expire after 15 minutes |
| `MAX_PENDING_ORDERS_PER_USER` | `3` | Max simultaneous pending orders per user |

A 1 USDC swap requires `9_990_009_991` ALIEN base units (`9.990009991` ALIEN). The payout amount is exact; a test order never touches quota or sends real USDC.

### Order states

```
pending ──▶ paid ──▶ payout_submitted ──▶ completed
   │          │
   │          └──▶ payout_failed   (admin can retry; user is not charged again)
   ├──▶ cancelled
   ├──▶ expired ──▶ late_payment  (payment arrived after expiry; admin reviews)
   └──▶ payment_failed
```

### Payout safety

- The signed payout transaction and its `lastValidBlockHeight` are persisted **before** the first broadcast.
- The cron re-broadcasts the exact same signed bytes while the block height is still valid, so a retry can never pay twice.
- A new transaction is only built after the previous blockhash has expired and the previous signature is neither confirmed nor on-chain.
- The delegate only has an SPL Token allowance on the treasury's USDC account. The treasury keeps custody; the operator can revoke the allowance at any time by approving 0.
- The delegate needs a small SOL balance for transaction fees and recipient ATA rent (~0.00204 SOL per new token account). About 0.05 SOL is plenty to start.

## Repository layout

```
app/                     Next.js App Router entrypoints and globals.css
components/ui/           Shared UI primitives (Button, Badge, Sheet, Spinner, CopyButton)
features/swap/           Swap screen, order list, history sheet, status helpers
features/admin/          Admin panel for treasury setup, delegate approval, SOL funding, retries
features/wallet/         Alien Solana wallet provider, button, sheet
lib/api.ts               Typed Worker API client
lib/swap-math.ts         Shared BigInt pricing and formatting helpers
lib/env.ts               Public frontend config
public/                  logo.svg, favicon, .nojekyll
worker/src/              Worker source (routing, pricing, auth, webhook, payouts, admin)
worker/schema.sql        D1 schema (quotas, orders, settings)
worker/tests/            Node test suite using an in-memory D1 shim
```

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

The Worker runs on `http://localhost:8787` by default. Point the frontend at it with:

```bash
cd ..
echo "NEXT_PUBLIC_API_BASE_URL=http://localhost:8787" > .env.local
```

### Frontend

```bash
npm install
npm run dev
```

Then open `http://localhost:3000`. Inside Alien, outside the app shell, the UI shows an "Open in Alien" link using `NEXT_PUBLIC_MINIAPP_DEEPLINK`.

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
| `ALIEN_SSO_BASE_URL` | SSO base URL, default `https://sso.alien-api.com`. |
| `ALLOWED_ORIGINS` | Comma-separated CORS origins, default `https://alijinie.github.io`. |
| `USDC_MINT` | Solana USDC mint, default `EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`. |
| `MAX_USDC_UNITS_PER_TX`, `MAX_USDC_UNITS_PER_USER`, `MIN_USDC_UNITS` | Limits in USDC base units (6 decimals). |
| `ORDER_TTL_SECONDS`, `MAX_PENDING_ORDERS_PER_USER`, `PRIORITY_FEE_MICROLAMPORTS` | Order timing and Solana priority fee. |
| `ENABLE_TEST_ORDERS` | Set `true` to show the "Test order" toggle in the UI. |
| `ALLOW_TEST_WEBHOOKS` | Set `true` only in staging to accept `test: true` webhooks. Keep `false` in production. |
| `ADMIN_ALIEN_IDS` | Comma-separated Alien user IDs allowed to use `/api/admin/*` and see the Admin tab. |
| `DELEGATE_PUBKEY` | Optional expected delegate pubkey; used for sanity checks/display when set. |

Secrets (set with `npx wrangler secret put <NAME>`):

| Secret | Purpose |
| --- | --- |
| `WEBHOOK_PUBLIC_KEY` | Alien Dev Portal payment webhook Ed25519 public key (hex). |
| `DELEGATE_SECRET_KEY` | The USDC delegate keypair (base64 or JSON byte array, 64 bytes). Generate with `npm run keygen` inside `worker/`. |
| `SOLANA_RPC_URL` | HTTPS Solana mainnet RPC endpoint. |

Generate the delegate keypair and set the public key in `wrangler.toml`:

```bash
cd worker
npm run keygen
# Copy the printed pubkey into DELEGATE_PUBKEY in wrangler.toml.
# Set the printed secret with: npx wrangler secret put DELEGATE_SECRET_KEY
```

## Deployment

### 1. Create D1 and apply the schema

```bash
cd worker
npx wrangler d1 create swap-alien-db
# Copy the returned database_id into worker/wrangler.toml.
npm run db:schema:remote
```

### 2. Set Worker secrets

```bash
npx wrangler secret put WEBHOOK_PUBLIC_KEY
npx wrangler secret put DELEGATE_SECRET_KEY
npx wrangler secret put SOLANA_RPC_URL
```

### 3. Deploy the Worker

```bash
cd worker
npm run deploy
```

Verify with `curl https://swap-alien-api.sbagambisa.workers.dev/health`.

### 4. Deploy the frontend

Push to `main`; `.github/workflows/deploy-pages.yml` runs Worker tests, lint, typecheck, and the static build, then deploys `out/` to GitHub Pages. In repository settings, set Pages source to **GitHub Actions**. Optionally set `NEXT_PUBLIC_API_BASE_URL` and `NEXT_PUBLIC_MINIAPP_DEEPLINK` as repository variables; the workflow already defaults to the production Worker and deeplink.

### 5. Register the webhook

In the Alien Dev Portal, point the payment webhook to:

```
https://swap-alien-api.sbagambisa.workers.dev/api/webhooks/payment
```

Set the webhook's Ed25519 public key as the Worker `WEBHOOK_PUBLIC_KEY` secret. The Worker accepts webhook header version `v3`.

### 6. Admin bootstrap (inside Alien)

1. Open the deployed app inside Alien with a wallet listed in `ADMIN_ALIEN_IDS`.
2. Open **Admin** from the header.
3. Connect the Alien Solana wallet that will own the treasury USDC.
4. Look up its USDC token account, select it, and save the treasury account.
5. Approve a delegate allowance (20 USDC is the default suggestion; increase as needed). This sends an SPL Token `approveChecked` transaction signed by your Alien wallet.
6. Send ~0.05 SOL to the delegate address so it can pay transaction fees and recipient ATA rent.

Readiness checks in the Admin panel show whether the delegate key, RPC, webhook key, and provider address are configured.

## Required inputs before going live

- Alien provider/miniapp address (32 hex chars) for `ALIEN_MINIAPP_ADDRESS`.
- Admin Alien ID(s) for `ADMIN_ALIEN_IDS`.
- Confirmation of the Worker subdomain (`swap-alien-api.sbagambisa.workers.dev`), repo name (`swap-alien`), and GitHub Pages URL (`https://alijinie.github.io/swap-alien/`).
- Confirm the treasury USDC lives in the Alien app's Solana wallet (needed for the delegate approval signature).
- Alien Dev Portal payment webhook Ed25519 public key for `WEBHOOK_PUBLIC_KEY`.
- Mainnet HTTPS Solana RPC URL for `SOLANA_RPC_URL` (Helius, QuickNode, etc.).
- Initial delegate allowance size (suggested: 20 USDC).

## API overview

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health` | None | Worker health check. |
| `GET` | `/api/config` | None | Public swap config (rate, limits, payment recipient, mint, test/admin flags). Cached 30s. |
| `GET` | `/api/me` | Bearer | Current Alien user, admin flag, quota summary, last 25 orders. |
| `POST` | `/api/orders` | Bearer | Create an order from `usdcUnits` or `alienUnits` plus `payoutAddress` (optional `test: true`). |
| `GET` | `/api/orders/:invoice` | Bearer | Fetch one of your orders. |
| `POST` | `/api/orders/:invoice/cancel` | Bearer | Cancel a pending order and release its reservation. |
| `POST` | `/api/webhooks/payment` | Ed25519 | Alien payment webhook v3. |
| `GET` | `/api/admin/state` | Admin bearer | Treasury, delegate, readiness, limits, counts, recent orders/failures. |
| `POST` | `/api/admin/lookup-usdc` | Admin bearer | Find USDC token accounts for a wallet. |
| `POST` | `/api/admin/treasury` | Admin bearer | Validate and save the treasury USDC account. |
| `POST` | `/api/admin/prepare-approve` | Admin bearer | Build an unsigned `approveChecked` transaction for the treasury owner to sign in Alien. |
| `POST` | `/api/admin/prepare-fund-fee` | Admin bearer | Build an unsigned SOL transfer from the operator wallet to the delegate. |
| `POST` | `/api/admin/tx-status` | Admin bearer | Check a Solana signature's confirmation status. |
| `POST` | `/api/admin/retry` | Admin bearer | Retry a failed payout or approve a late payment. |
