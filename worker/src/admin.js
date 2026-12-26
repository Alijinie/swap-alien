import { PublicKey } from '@solana/web3.js';
import bs58 from 'bs58';
import {
  areTestWebhooksEnabled,
  getLimits,
  getSolanaRpcUrl,
  getWsolMint,
  isTestOrdersEnabled,
} from './config.js';
import { retryOrderByAdmin, sanitizeErrorMessage } from './payout.js';
import { getSolUsdPrice } from './price-feed.js';
import {
  alienUnitsForUsdUnits,
  formatAlienUnits,
  formatSolLamports,
  formatUsdUnits,
  publicRate,
  solLamportsForUsdUnits,
} from './pricing.js';
import {
  MAX_FUND_FEE_LAMPORTS,
  MAX_WRAP_LAMPORTS,
  PayoutConfigError,
  buildApproveDelegateTransaction,
  buildFundDelegateFeeTransaction,
  buildWrapSolTransaction,
  fetchTokenAccountState,
  getConnection,
  getDelegatePubkey,
  getSignatureStatus,
  getSolBalance,
  lookupWsolTokenAccounts,
} from './solana.js';
import {
  countOrdersByStatus,
  getTreasurySettings,
  listRecentOrders,
  serializeOrder,
  setSetting,
} from './store.js';

const MAX_APPROVE_LAMPORTS = 1_000_000_000_000n; // 1,000 SOL safety cap

function parsePublicKey(value, label = 'address') {
  const raw = String(value ?? '').trim();
  if (!raw) throw new Error(`Missing ${label}`);
  try {
    return new PublicKey(raw).toBase58();
  } catch {
    throw new Error(`Invalid Solana ${label}`);
  }
}

function parseUnits(value, label, { allowZero = false } = {}) {
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${label} must be a non-negative integer string of base units`);
  }
  const parsed = BigInt(raw);
  if (!allowZero && parsed <= 0n) {
    throw new Error(`${label} must be greater than zero`);
  }
  return parsed;
}

export async function getAdminState(env, now = Date.now()) {
  const limits = getLimits(env);
  const delegatePubkey = getDelegatePubkey(env);
  const rpcConfigured = Boolean(getSolanaRpcUrl(env));
  const settings = await getTreasurySettings(env.DB, env);

  const treasury = {
    owner: settings.owner,
    tokenAccount: settings.tokenAccount,
    isDefaultOwner: Boolean(settings.isDefaultOwner),
    isDefaultTokenAccount: Boolean(settings.isDefaultTokenAccount),
    accountExists: false,
    wsolBalance: null,
    nativeSolLamports: null,
    delegate: null,
    delegatedAmount: null,
    accountOwner: null,
    mint: getWsolMint(env),
  };
  let delegateSolLamports = null;
  const errors = [];

  let priceQuote = null;
  try {
    priceQuote = await getSolUsdPrice(env, { now });
  } catch (error) {
    errors.push(sanitizeErrorMessage(error));
  }

  if (rpcConfigured) {
    const connection = getConnection(env);
    if (settings.owner) {
      try {
        const nativeBalance = await getSolBalance(connection, settings.owner);
        treasury.nativeSolLamports = String(nativeBalance);
      } catch (error) {
        errors.push(sanitizeErrorMessage(error));
      }
    }
    if (settings.owner && settings.tokenAccount) {
      try {
        const state = await fetchTokenAccountState(env, settings.tokenAccount, {
          expectedOwner: settings.owner,
          expectedMint: getWsolMint(env),
        });
        treasury.accountExists = true;
        treasury.wsolBalance = formatSolLamports(state.amount);
        treasury.delegate = state.delegate;
        treasury.delegatedAmount = formatSolLamports(state.delegatedAmount);
        treasury.accountOwner = state.owner;
        treasury.mint = state.mint;
      } catch (error) {
        const message = sanitizeErrorMessage(error);
        if (/TokenAccountNotFound|could not find account/i.test(message)) {
          treasury.accountExists = false;
          treasury.wsolBalance = '0';
          treasury.delegatedAmount = '0';
        } else {
          errors.push(message);
        }
      }
    }
    if (delegatePubkey) {
      try {
        const lamports = await getSolBalance(connection, delegatePubkey);
        delegateSolLamports = String(lamports);
      } catch (error) {
        errors.push(sanitizeErrorMessage(error));
      }
    }
  }

  const [counts, recentRows, failedRows, lateRows] = await Promise.all([
    countOrdersByStatus(env.DB),
    listRecentOrders(env.DB, { limit: 25 }),
    listRecentOrders(env.DB, { status: 'payout_failed', limit: 10 }),
    listRecentOrders(env.DB, { status: 'late_payment', limit: 10 }),
  ]);
  const recentFailures = [...failedRows, ...lateRows]
    .sort((a, b) => (b.created_at ?? 0) - (a.created_at ?? 0))
    .slice(0, 15)
    .map(serializeOrder);

  return {
    status: 200,
    body: {
      delegatePubkey,
      delegateSecretConfigured: Boolean(env.DELEGATE_SECRET_KEY),
      rpcConfigured,
      webhookKeyConfigured: Boolean(String(env.WEBHOOK_PUBLIC_KEY ?? '').trim()),
      paymentRecipientConfigured: Boolean(
        String(env.ALIEN_MINIAPP_ADDRESS ?? '').trim() ||
          String(env.ALIEN_PAYMENT_RECIPIENT ?? '').trim(),
      ),
      testOrdersEnabled: isTestOrdersEnabled(env),
      testWebhooksEnabled: areTestWebhooksEnabled(env),
      rate: publicRate(priceQuote),
      limits: {
        maxUsdPerTx: formatUsdUnits(limits.maxTxUnits),
        maxUsdPerUser: formatUsdUnits(limits.maxUserUnits),
        minUsdPayout: formatUsdUnits(limits.minPayoutUnits),
        maxSolPerTx: priceQuote
          ? formatSolLamports(
              solLamportsForUsdUnits(limits.maxTxUnits, priceQuote.solUsdMicros),
            )
          : null,
        maxAlienPerTx: formatAlienUnits(alienUnitsForUsdUnits(limits.maxTxUnits)),
        orderTtlSeconds: limits.orderTtlSeconds,
      },
      treasury,
      delegateSolLamports,
      rpcError: errors.length ? errors.join(' ') : null,
      counts,
      recentOrders: recentRows.map(serializeOrder),
      recentFailures,
    },
  };
}

export async function lookupWsolAddress(env, body) {
  try {
    const owner = parsePublicKey(body?.address, 'owner address');
    const result = await lookupWsolTokenAccounts(env, owner);
    return {
      status: 200,
      body: {
        owner: result.owner,
        mint: result.mint,
        ata: result.ata,
        nativeSolLamports: result.nativeSolLamports,
        nativeSolDisplay: formatSolLamports(result.nativeSolLamports),
        accounts: result.accounts.map((account) => ({
          ...account,
          amountDisplay: formatSolLamports(account.amount),
          delegatedAmountDisplay: formatSolLamports(account.delegatedAmount),
        })),
      },
    };
  } catch (error) {
    return { status: 400, body: { error: sanitizeErrorMessage(error) } };
  }
}

export async function setTreasuryAccount(env, body, now = Date.now()) {
  let owner;
  let tokenAccount;
  try {
    owner = parsePublicKey(body?.owner, 'owner address');
    tokenAccount = parsePublicKey(body?.tokenAccount, 'wSOL token account');
  } catch (error) {
    return { status: 400, body: { error: sanitizeErrorMessage(error) } };
  }

  try {
    const state = await fetchTokenAccountState(env, tokenAccount, {
      expectedOwner: owner,
      expectedMint: getWsolMint(env),
    });
    await setSetting(env.DB, 'treasury_owner', owner, now);
    await setSetting(env.DB, 'treasury_wsol_account', tokenAccount, now);
    return {
      status: 200,
      body: {
        ok: true,
        treasury: {
          owner,
          tokenAccount,
          accountExists: true,
          wsolBalance: formatSolLamports(state.amount),
          delegate: state.delegate,
          delegatedAmount: formatSolLamports(state.delegatedAmount),
          accountOwner: state.owner,
          mint: state.mint,
        },
      },
    };
  } catch (error) {
    return { status: 400, body: { error: sanitizeErrorMessage(error) } };
  }
}

export async function prepareWrap(env, body) {
  let lamports;
  try {
    lamports = parseUnits(body?.lamports, 'lamports');
  } catch (error) {
    return { status: 400, body: { error: error.message } };
  }
  if (lamports > MAX_WRAP_LAMPORTS) {
    return {
      status: 400,
      body: { error: 'Wrap amount exceeds the 100 SOL safety cap.' },
    };
  }

  const treasury = await getTreasurySettings(env.DB, env);
  let owner;
  try {
    owner = parsePublicKey(body?.owner || treasury.owner, 'treasury owner');
  } catch (error) {
    return { status: 400, body: { error: sanitizeErrorMessage(error) } };
  }

  try {
    const prepared = await buildWrapSolTransaction(env, {
      owner,
      lamports,
      tokenAccount: treasury.tokenAccount,
    });
    return {
      status: 200,
      body: {
        ...prepared,
        solDisplay: formatSolLamports(lamports),
      },
    };
  } catch (error) {
    const status = error instanceof PayoutConfigError ? 409 : 400;
    return { status, body: { error: sanitizeErrorMessage(error) } };
  }
}

export async function prepareApprove(env, body) {
  let allowance;
  try {
    allowance = parseUnits(
      body?.allowanceLamports ?? body?.allowanceUnits,
      'allowanceLamports',
      { allowZero: true },
    );
  } catch (error) {
    return { status: 400, body: { error: error.message } };
  }
  if (allowance > MAX_APPROVE_LAMPORTS) {
    return {
      status: 400,
      body: { error: 'Allowance exceeds the 1,000 SOL safety cap.' },
    };
  }

  const treasury = await getTreasurySettings(env.DB, env);
  if (!treasury.owner || !treasury.tokenAccount) {
    return {
      status: 409,
      body: { error: 'Set the treasury wSOL account before approving a delegate.' },
    };
  }

  try {
    const prepared = await buildApproveDelegateTransaction(env, {
      owner: treasury.owner,
      tokenAccount: treasury.tokenAccount,
      allowanceLamports: allowance,
    });
    return {
      status: 200,
      body: {
        ...prepared,
        allowanceDisplay: formatSolLamports(allowance),
      },
    };
  } catch (error) {
    const status = error instanceof PayoutConfigError ? 409 : 400;
    return { status, body: { error: sanitizeErrorMessage(error) } };
  }
}

export async function prepareFundFee(env, body) {
  let lamports;
  try {
    lamports = parseUnits(body?.lamports, 'lamports');
  } catch (error) {
    return { status: 400, body: { error: error.message } };
  }
  if (lamports > MAX_FUND_FEE_LAMPORTS) {
    return {
      status: 400,
      body: { error: 'SOL amount exceeds the 0.5 SOL safety cap.' },
    };
  }

  const treasury = await getTreasurySettings(env.DB, env);
  let from;
  try {
    from = parsePublicKey(body?.from || treasury.owner, 'source wallet');
  } catch (error) {
    return {
      status: 400,
      body: { error: `${error.message}. Connect the treasury owner wallet.` },
    };
  }

  try {
    const prepared = await buildFundDelegateFeeTransaction(env, {
      from,
      lamports,
    });
    return {
      status: 200,
      body: {
        ...prepared,
        solDisplay: formatSolLamports(lamports),
      },
    };
  } catch (error) {
    const status = error instanceof PayoutConfigError ? 409 : 400;
    return { status, body: { error: sanitizeErrorMessage(error) } };
  }
}

export async function getTransactionStatus(env, body) {
  const signature = String(body?.signature ?? '').trim();
  try {
    const decoded = bs58.decode(signature);
    if (decoded.length !== 64) throw new Error('bad length');
  } catch {
    return { status: 400, body: { error: 'Invalid transaction signature' } };
  }

  try {
    const connection = getConnection(env);
    const outcome = await getSignatureStatus(connection, signature);
    return {
      status: 200,
      body: {
        signature,
        status: outcome.status,
        error: outcome.error,
      },
    };
  } catch (error) {
    return { status: 502, body: { error: sanitizeErrorMessage(error) } };
  }
}

export async function retryAdminOrder(env, body, now = Date.now()) {
  const invoice = String(body?.invoice ?? '').trim();
  if (!invoice) {
    return { status: 400, body: { error: 'Missing invoice' } };
  }
  return await retryOrderByAdmin(env, invoice, now);
}
