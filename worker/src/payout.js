import {
  MIN_NEW_ACCOUNT_RENT_LAMPORTS,
  getLimits,
  getWsolMint,
} from './config.js';
import { formatSolLamports, formatUsdUnits } from './pricing.js';
import {
  MIN_DELEGATE_SOL_FOR_UNWRAP,
  PayoutConfigError,
  broadcastRawTransaction,
  buildSignedPayoutTransaction,
  confirmSignatureWithPolling,
  fetchTokenAccountState,
  getConnection,
  getCurrentBlockHeight,
  getDelegatePubkey,
  getSignatureStatus,
  getSolBalance,
  hasDelegateSecret,
} from './solana.js';
import {
  addUsedQuota,
  expirePendingOrders,
  getOrderRow,
  getQuotaSummary,
  getTreasurySettings,
  serializeOrder,
} from './store.js';

export const MAX_PAYOUT_ATTEMPTS = 5;

export function sanitizeErrorMessage(error) {
  const raw =
    typeof error === 'string'
      ? error
      : String(error?.message ?? error ?? 'Unknown error');
  return raw
    .replace(/https?:\/\/\S+/gi, '[RPC]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300);
}

function confirmPollOptions(env) {
  const raw = String(env?.PAYOUT_CONFIRM_POLL_ATTEMPTS ?? '').trim();
  let attempts = 5;
  if (/^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (parsed >= 0 && parsed <= 20) attempts = parsed;
  }
  return { attempts, intervalMs: 1500 };
}

export async function markCompleted(env, invoice, signature, now) {
  await env.DB.prepare(
    `UPDATE orders
     SET status = 'completed',
         payout_tx = COALESCE(?1, payout_tx),
         failure_reason = NULL,
         completed_at = ?2,
         updated_at = ?2
     WHERE invoice = ?3 AND status IN ('payout_submitted', 'paid')`,
  )
    .bind(signature ?? null, now, invoice)
    .run();
  return await getOrderRow(env.DB, invoice);
}

export async function markPayoutFailed(env, invoice, reason, now) {
  const safeReason = sanitizeErrorMessage(reason);
  await env.DB.prepare(
    `UPDATE orders
     SET status = 'payout_failed', failure_reason = ?1, updated_at = ?2
     WHERE invoice = ?3 AND status IN ('payout_submitted', 'paid')`,
  )
    .bind(safeReason, now, invoice)
    .run();
  return await getOrderRow(env.DB, invoice);
}

async function persistSubmittedTransaction(
  env,
  invoice,
  txInfo,
  _blockHeight,
  now,
) {
  const result = await env.DB.prepare(
    `UPDATE orders
     SET status = 'payout_submitted',
         payout_tx = ?1,
         payout_raw_tx = ?2,
         payout_last_valid_block_height = ?3,
         payout_attempts = payout_attempts + 1,
         failure_reason = NULL,
         updated_at = ?4
     WHERE invoice = ?5 AND status IN ('paid', 'payout_submitted')`,
  )
    .bind(
      txInfo.signature,
      txInfo.rawBase64,
      txInfo.lastValidBlockHeight,
      now,
      invoice,
    )
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

async function submitNewPayout(env, order, now, connection) {
  const attempts = Number(order.payout_attempts ?? 0);
  if (attempts >= MAX_PAYOUT_ATTEMPTS) {
    return {
      outcome: 'payout_failed',
      order: await markPayoutFailed(
        env,
        order.invoice,
        `Payout failed after ${MAX_PAYOUT_ATTEMPTS} attempts`,
        now,
      ),
    };
  }

  const amount = BigInt(order.sol_lamports ?? '0');
  if (amount <= 0n) {
    throw new Error(
      'Order has no SOL payout amount recorded. Review this order manually in Admin.',
    );
  }

  const treasury = await getTreasurySettings(env.DB, env);
  if (!treasury.owner || !treasury.tokenAccount) {
    throw new PayoutConfigError(
      'Treasury wSOL account is not configured. Set it up in Admin.',
    );
  }
  if (!hasDelegateSecret(env)) {
    throw new PayoutConfigError(
      'DELEGATE_SECRET_KEY is not configured on the worker.',
    );
  }
  const delegatePubkey = getDelegatePubkey(env);
  if (!delegatePubkey) {
    throw new PayoutConfigError('Delegate public key is not configured.');
  }

  const expectedMint = getWsolMint(env);
  let tokenState;
  try {
    tokenState = await fetchTokenAccountState(env, treasury.tokenAccount, {
      expectedOwner: treasury.owner,
      expectedMint,
    });
  } catch (error) {
    throw new Error(
      `Treasury wSOL account (${treasury.tokenAccount}) is not ready: ${sanitizeErrorMessage(error)}. Wrap SOL in Admin first.`,
    );
  }
  if (tokenState.isFrozen) {
    throw new Error('Treasury wSOL token account is frozen.');
  }
  if (BigInt(tokenState.amount) < amount) {
    throw new Error(
      `Treasury has ${formatSolLamports(tokenState.amount)} wSOL but ${formatSolLamports(amount)} SOL is required.`,
    );
  }
  if (!tokenState.delegate || tokenState.delegate !== delegatePubkey) {
    throw new Error(
      'wSOL delegate approval is missing or points to a different key. Approve the delegate in Admin.',
    );
  }
  if (BigInt(tokenState.delegatedAmount) < amount) {
    throw new Error(
      `Delegate allowance is too low (${formatSolLamports(tokenState.delegatedAmount)} SOL). Approve more in Admin.`,
    );
  }

  const delegateBalance = BigInt(await getSolBalance(connection, delegatePubkey));
  if (delegateBalance < MIN_DELEGATE_SOL_FOR_UNWRAP) {
    throw new Error(
      `Delegate wallet has ${formatSolLamports(delegateBalance)} SOL; keep at least 0.0025 SOL for transient wSOL unwrap rent and fees.`,
    );
  }

  if (amount < MIN_NEW_ACCOUNT_RENT_LAMPORTS) {
    const recipientBalance = BigInt(
      await getSolBalance(connection, order.payout_address),
    );
    if (recipientBalance + amount < MIN_NEW_ACCOUNT_RENT_LAMPORTS) {
      throw new Error(
        `Recipient wallet needs at least ${formatSolLamports(MIN_NEW_ACCOUNT_RENT_LAMPORTS)} SOL total to be rent-exempt on Solana.`,
      );
    }
  }

  const tx = await buildSignedPayoutTransaction(env, {
    sourceTokenAccount: treasury.tokenAccount,
    recipientOwner: order.payout_address,
    amountLamports: amount,
  });

  // Capture the block height before broadcasting so expiry checks are
  // conservative relative to the blockhash's lastValidBlockHeight.
  const blockHeight = await getCurrentBlockHeight(connection);

  // Persist BEFORE broadcasting. From this point the raw transaction may be in
  // flight, so failures must never discard it; only a proven on-chain failure
  // or blockhash expiry may move the order to payout_failed / a new tx.
  const persisted = await persistSubmittedTransaction(
    env,
    order.invoice,
    tx,
    blockHeight,
    now,
  );
  if (!persisted) {
    const fresh = await getOrderRow(env.DB, order.invoice);
    if (fresh?.status === 'completed') {
      return { outcome: 'completed', order: fresh };
    }
    return { outcome: 'skipped', order: fresh };
  }

  try {
    await broadcastRawTransaction(connection, tx.rawBase64);
  } catch (error) {
    // Ambiguous: the transaction may still have reached the network. Leave the
    // stored raw tx in place so cron rebroadcasts the same bytes.
    console.error(
      'payout broadcast error',
      order.invoice,
      sanitizeErrorMessage(error),
    );
  }

  const after = await confirmSignatureWithPolling(
    connection,
    tx.signature,
    confirmPollOptions(env),
  );
  if (after.status === 'confirmed') {
    return {
      outcome: 'completed',
      order: await markCompleted(env, order.invoice, tx.signature, now),
    };
  }
  if (after.status === 'failed') {
    return {
      outcome: 'payout_failed',
      order: await markPayoutFailed(
        env,
        order.invoice,
        `Payout transaction failed on-chain: ${after.error}`,
        now,
      ),
    };
  }
  return { outcome: 'submitted', order: await getOrderRow(env.DB, order.invoice) };
}

async function processSubmittedOrder(env, order, now, connection) {
  if (!order.payout_tx) {
    return await submitNewPayout(env, order, now, connection);
  }

  const status = await getSignatureStatus(connection, order.payout_tx);
  if (status.status === 'confirmed') {
    return {
      outcome: 'completed',
      order: await markCompleted(env, order.invoice, order.payout_tx, now),
    };
  }
  if (status.status === 'failed') {
    return {
      outcome: 'payout_failed',
      order: await markPayoutFailed(
        env,
        order.invoice,
        `Payout transaction failed on-chain: ${status.error}`,
        now,
      ),
    };
  }

  if (
    !order.payout_raw_tx ||
    order.payout_last_valid_block_height === null ||
    order.payout_last_valid_block_height === undefined
  ) {
    return {
      outcome: 'payout_failed',
      order: await markPayoutFailed(
        env,
        order.invoice,
        'Stored payout transaction data is incomplete. Verify the wallet on-chain before retrying.',
        now,
      ),
    };
  }

  const height = await getCurrentBlockHeight(connection);
  const lastValid = Number(order.payout_last_valid_block_height);

  if (height <= lastValid) {
    // Blockhash is still valid: resend the EXACT same signed transaction so
    // only one payout transaction can ever be live.
    try {
      await broadcastRawTransaction(connection, order.payout_raw_tx);
    } catch (error) {
      console.error(
        'payout rebroadcast error',
        order.invoice,
        sanitizeErrorMessage(error),
      );
    }
    const after = await confirmSignatureWithPolling(
      connection,
      order.payout_tx,
      confirmPollOptions(env),
    );
    if (after.status === 'confirmed') {
      return {
        outcome: 'completed',
        order: await markCompleted(env, order.invoice, order.payout_tx, now),
      };
    }
    if (after.status === 'failed') {
      return {
        outcome: 'payout_failed',
        order: await markPayoutFailed(
          env,
          order.invoice,
          `Payout transaction failed on-chain: ${after.error}`,
          now,
        ),
      };
    }
    return { outcome: 'submitted', order };
  }

  // Blockhash has expired (current block height > lastValidBlockHeight), so the
  // old transaction can no longer land. Re-check once before rebuilding.
  const recheck = await getSignatureStatus(connection, order.payout_tx);
  if (recheck.status === 'confirmed') {
    return {
      outcome: 'completed',
      order: await markCompleted(env, order.invoice, order.payout_tx, now),
    };
  }
  if (recheck.status === 'failed') {
    return {
      outcome: 'payout_failed',
      order: await markPayoutFailed(
        env,
        order.invoice,
        `Payout transaction failed on-chain: ${recheck.error}`,
        now,
      ),
    };
  }

  return await submitNewPayout(env, order, now, connection);
}

export async function attemptPayoutForInvoice(env, invoice, now = Date.now()) {
  const order = await getOrderRow(env.DB, invoice);
  if (!order) return { outcome: 'not_found', order: null };
  if (!['paid', 'payout_submitted'].includes(order.status)) {
    return { outcome: 'skipped', order };
  }

  try {
    const connection = getConnection(env);
    if (order.status === 'payout_submitted') {
      return await processSubmittedOrder(env, order, now, connection);
    }
    return await submitNewPayout(env, order, now, connection);
  } catch (error) {
    const fresh = await getOrderRow(env.DB, invoice);
    if (fresh?.status === 'paid') {
      // No signed payout transaction has been persisted yet, so it is safe to
      // mark the payout as failed for admin review/retry.
      const failed = await markPayoutFailed(
        env,
        invoice,
        sanitizeErrorMessage(error),
        now,
      );
      return { outcome: 'payout_failed', order: failed };
    }
    // Order already has a submitted payout transaction; never fail it from
    // here. Cron will keep tracking / resending the stored raw transaction.
    return {
      outcome: 'submitted',
      order: fresh,
      error: sanitizeErrorMessage(error),
    };
  }
}

export async function processCron(env, now = Date.now()) {
  const expired = await expirePendingOrders(env, now, { limit: 100 });
  const pendingRows =
    (
      await env.DB.prepare(
        `SELECT invoice FROM orders
         WHERE status IN ('paid', 'payout_submitted')
         ORDER BY updated_at ASC
         LIMIT 10`,
      ).all()
    ).results ?? [];

  const summary = {
    expired,
    processed: 0,
    completed: 0,
    payoutFailed: 0,
    submitted: 0,
  };

  for (const row of pendingRows) {
    const result = await attemptPayoutForInvoice(env, row.invoice, now);
    summary.processed += 1;
    if (result.outcome === 'completed') summary.completed += 1;
    else if (result.outcome === 'payout_failed') summary.payoutFailed += 1;
    else if (result.outcome === 'submitted') summary.submitted += 1;
  }

  return summary;
}

export async function retryOrderByAdmin(env, invoice, now = Date.now()) {
  const order = await getOrderRow(env.DB, invoice);
  if (!order) {
    return { status: 404, body: { error: 'Order not found' } };
  }
  const limits = getLimits(env);

  if (order.status === 'late_payment') {
    if (order.is_test) {
      return {
        status: 409,
        body: { error: 'Test orders cannot be retried.' },
      };
    }
    const added = await addUsedQuota(
      env,
      order.subject,
      order.usdc_units,
      limits.maxUserUnits,
      now,
    );
    if (!added) {
      const quota = await getQuotaSummary(env, order.subject, limits.maxUserUnits);
      return {
        status: 409,
        body: {
          error: `Cannot approve late payment: lifetime cap exceeded ($${formatUsdUnits(quota.remainingUnits)} remaining).`,
          quota,
        },
      };
    }
    const updated = await env.DB.prepare(
      `UPDATE orders
       SET status = 'paid', failure_reason = NULL, updated_at = ?1
       WHERE invoice = ?2 AND status = 'late_payment'`,
    )
      .bind(now, invoice)
      .run();
    if ((updated.meta?.changes ?? 0) === 0) {
      await env.DB.prepare(
        `UPDATE quotas
         SET used_units = MAX(0, used_units - CAST(?1 AS INTEGER)), updated_at = ?2
         WHERE subject = ?3`,
      )
        .bind(String(order.usdc_units), now, order.subject)
        .run();
      return {
        status: 409,
        body: { error: 'Order state changed; refresh and try again.' },
      };
    }
  } else if (order.status === 'payout_failed') {
    await env.DB.prepare(
      `UPDATE orders
       SET status = 'paid', payout_tx = NULL, payout_raw_tx = NULL,
           payout_last_valid_block_height = NULL, payout_attempts = 0,
           failure_reason = NULL, updated_at = ?1
       WHERE invoice = ?2 AND status = 'payout_failed'`,
    )
      .bind(now, invoice)
      .run();
  } else if (order.status !== 'paid' && order.status !== 'payout_submitted') {
    return {
      status: 409,
      body: {
        error: `Only payout_failed, late_payment, paid, or payout_submitted orders can be retried (current: ${order.status}).`,
      },
    };
  }

  const result = await attemptPayoutForInvoice(env, invoice, now);
  const fresh = await getOrderRow(env.DB, invoice);
  return {
    status: 200,
    body: {
      outcome: result.outcome,
      errorMessage: result.error ?? null,
      order: serializeOrder(fresh),
    },
  };
}
