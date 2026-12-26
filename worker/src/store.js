import { NATIVE_MINT, getAssociatedTokenAddressSync } from '@solana/spl-token';
import { PublicKey } from '@solana/web3.js';
import { getDefaultTreasuryOwner, getWsolMint } from './config.js';
import { formatUsdUnits } from './pricing.js';

export async function getOrderRow(db, invoice) {
  return await db
    .prepare(`SELECT * FROM orders WHERE invoice = ?1`)
    .bind(invoice)
    .first();
}

export function serializeOrder(row) {
  if (!row) return null;
  return {
    invoice: row.invoice,
    status: row.status,
    alienUnits: row.alien_units,
    // Micro-USD equivalent stored in usdc_units column for DB compatibility.
    usdUnits: row.usdc_units,
    solLamports: row.sol_lamports ?? '0',
    solUsdMicros: row.sol_usd_micros ?? '0',
    payoutAddress: row.payout_address,
    paymentTx: row.payment_tx ?? null,
    payoutTx: row.payout_tx ?? null,
    failureReason: row.failure_reason ?? null,
    isTest: Boolean(row.is_test),
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    paidAt: row.paid_at ?? null,
    completedAt: row.completed_at ?? null,
  };
}

export function serializeAdminOrder(row) {
  return {
    ...serializeOrder(row),
    subject: row.subject,
    payoutAttempts: row.payout_attempts ?? 0,
    payoutLastValidBlockHeight: row.payout_last_valid_block_height ?? null,
  };
}

export async function releaseReservation(env, subject, usdUnits, now) {
  await env.DB.prepare(
    `UPDATE quotas
     SET reserved_units = MAX(0, reserved_units - CAST(?1 AS INTEGER)),
         updated_at = ?2
     WHERE subject = ?3`,
  )
    .bind(String(usdUnits), now, subject)
    .run();
}

export async function convertReservationToUsed(env, subject, usdUnits, now) {
  await env.DB.prepare(
    `UPDATE quotas
     SET reserved_units = MAX(0, reserved_units - CAST(?1 AS INTEGER)),
         used_units = used_units + CAST(?1 AS INTEGER),
         updated_at = ?2
     WHERE subject = ?3`,
  )
    .bind(String(usdUnits), now, subject)
    .run();
}

export async function expirePendingOrders(env, now, options = {}) {
  const { subject = null, limit = 50 } = options;
  const db = env.DB;
  const rows = subject
    ? (
        await db
          .prepare(
            `SELECT invoice, subject, usdc_units, is_test
             FROM orders
             WHERE subject = ?1 AND status = 'pending' AND expires_at <= ?2
             ORDER BY expires_at ASC
             LIMIT ?3`,
          )
          .bind(subject, now, limit)
          .all()
      ).results ?? []
    : (
        await db
          .prepare(
            `SELECT invoice, subject, usdc_units, is_test
             FROM orders
             WHERE status = 'pending' AND expires_at <= ?1
             ORDER BY expires_at ASC
             LIMIT ?2`,
          )
          .bind(now, limit)
          .all()
      ).results ?? [];

  let expired = 0;
  for (const row of rows) {
    const result = await db
      .prepare(
        `UPDATE orders
         SET status = 'expired', failure_reason = 'expired', updated_at = ?1
         WHERE invoice = ?2 AND status = 'pending' AND expires_at <= ?3`,
      )
      .bind(now, row.invoice, now)
      .run();
    if ((result.meta?.changes ?? 0) > 0) {
      expired += 1;
      if (!row.is_test) {
        await releaseReservation(env, row.subject, row.usdc_units, now);
      }
    }
  }
  return expired;
}

export async function getQuotaSummary(env, subject, limitUnits) {
  const row = await env.DB.prepare(
    `SELECT used_units, reserved_units FROM quotas WHERE subject = ?1`,
  )
    .bind(subject)
    .first();
  const used = BigInt(row?.used_units ?? 0);
  const reserved = BigInt(row?.reserved_units ?? 0);
  const remaining =
    limitUnits > used + reserved ? limitUnits - used - reserved : 0n;
  return {
    limitUnits: limitUnits.toString(),
    usedUnits: used.toString(),
    reservedUnits: reserved.toString(),
    remainingUnits: remaining.toString(),
  };
}

export async function reserveQuota(env, subject, usdUnits, capUnits, now) {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO quotas (subject, used_units, reserved_units, updated_at)
     VALUES (?1, 0, 0, ?2)`,
  )
    .bind(subject, now)
    .run();

  const result = await env.DB.prepare(
    `UPDATE quotas
     SET reserved_units = reserved_units + CAST(?1 AS INTEGER), updated_at = ?2
     WHERE subject = ?3
       AND used_units + reserved_units + CAST(?1 AS INTEGER) <= CAST(?4 AS INTEGER)`,
  )
    .bind(String(usdUnits), now, subject, String(capUnits))
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function addUsedQuota(env, subject, usdUnits, capUnits, now) {
  const result = await env.DB.prepare(
    `UPDATE quotas
     SET used_units = used_units + CAST(?1 AS INTEGER), updated_at = ?2
     WHERE subject = ?3
       AND used_units + reserved_units + CAST(?1 AS INTEGER) <= CAST(?4 AS INTEGER)`,
  )
    .bind(String(usdUnits), now, subject, String(capUnits))
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

export async function createOrder(
  env,
  { subject, quote, payoutAddress, isTest },
  limits,
  now,
) {
  const db = env.DB;
  await expirePendingOrders(env, now, { subject });

  if (!isTest) {
    const pendingRow = await db
      .prepare(
        `SELECT COUNT(*) AS count
         FROM orders
         WHERE subject = ?1 AND status = 'pending' AND expires_at > ?2 AND is_test = 0`,
      )
      .bind(subject, now)
      .first();
    if (Number(pendingRow?.count ?? 0) >= limits.maxPendingOrders) {
      return {
        status: 429,
        error: `You already have ${limits.maxPendingOrders} pending swaps. Finish or cancel one before starting another.`,
        code: 'too_many_pending',
      };
    }
  }

  let reserved = false;
  if (!isTest) {
    reserved = await reserveQuota(
      env,
      subject,
      quote.usdUnits,
      limits.maxUserUnits,
      now,
    );
    if (!reserved) {
      const quota = await getQuotaSummary(env, subject, limits.maxUserUnits);
      return {
        status: 409,
        error: `This swap exceeds your lifetime $${formatUsdUnits(limits.maxUserUnits)} limit. You have $${formatUsdUnits(quota.remainingUnits)} remaining.`,
        code: 'user_cap',
        quota,
      };
    }
  }

  const invoice = crypto.randomUUID();
  const expiresAt = now + limits.orderTtlSeconds * 1000;
  try {
    await db
      .prepare(
        `INSERT INTO orders
           (invoice, subject, payout_address, alien_units, usdc_units, sol_lamports, sol_usd_micros, status, is_test, created_at, expires_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'pending', ?8, ?9, ?10, ?9)`,
      )
      .bind(
        invoice,
        subject,
        payoutAddress,
        quote.alienUnits.toString(),
        quote.usdUnits.toString(),
        quote.solLamports.toString(),
        quote.solUsdMicros.toString(),
        isTest ? 1 : 0,
        now,
        expiresAt,
      )
      .run();
  } catch (error) {
    if (reserved) {
      await releaseReservation(env, subject, quote.usdUnits, now);
    }
    throw error;
  }

  return { order: await getOrderRow(db, invoice) };
}

export async function cancelOrder(env, invoice, subject, now) {
  const db = env.DB;
  const order = await getOrderRow(db, invoice);
  if (!order || order.subject !== subject) return null;

  const result = await db
    .prepare(
      `UPDATE orders
       SET status = 'cancelled', failure_reason = 'cancelled', updated_at = ?1
       WHERE invoice = ?2 AND status = 'pending'`,
    )
    .bind(now, invoice)
    .run();
  if ((result.meta?.changes ?? 0) > 0 && !order.is_test) {
    await releaseReservation(env, order.subject, order.usdc_units, now);
  }
  return await getOrderRow(db, invoice);
}

export async function finalizePayment(env, invoice, paymentTx, now) {
  const db = env.DB;
  const order = await getOrderRow(db, invoice);
  if (!order) return { outcome: 'not_found' };

  const result = await db
    .prepare(
      `UPDATE orders
       SET status = 'paid', payment_tx = ?1, paid_at = ?2, failure_reason = NULL, updated_at = ?2
       WHERE invoice = ?3 AND status = 'pending'`,
    )
    .bind(paymentTx, now, invoice)
    .run();

  if ((result.meta?.changes ?? 0) > 0) {
    if (!order.is_test) {
      await convertReservationToUsed(env, order.subject, order.usdc_units, now);
    }
    return { outcome: 'paid', order: await getOrderRow(db, invoice) };
  }

  const fresh = await getOrderRow(db, invoice);
  if (fresh.status === 'expired') {
    const late = await db
      .prepare(
        `UPDATE orders
         SET status = 'late_payment', payment_tx = ?1, paid_at = ?2,
             failure_reason = 'payment confirmed after order expired', updated_at = ?2
         WHERE invoice = ?3 AND status = 'expired'`,
      )
      .bind(paymentTx, now, invoice)
      .run();
    if ((late.meta?.changes ?? 0) > 0) {
      return { outcome: 'late', order: await getOrderRow(db, invoice) };
    }
  }

  if (
    ['paid', 'payout_submitted', 'completed', 'payout_failed'].includes(
      fresh.status,
    )
  ) {
    return { outcome: 'duplicate', order: fresh };
  }
  return { outcome: 'not_payable', order: fresh };
}

export async function failPayment(env, invoice, paymentTx, now) {
  const db = env.DB;
  const order = await getOrderRow(db, invoice);
  if (!order) return { outcome: 'not_found' };

  const result = await db
    .prepare(
      `UPDATE orders
       SET status = 'payment_failed', payment_tx = ?1, failure_reason = 'payment failed on-chain', updated_at = ?2
       WHERE invoice = ?3 AND status = 'pending'`,
    )
    .bind(paymentTx, now, invoice)
    .run();
  if ((result.meta?.changes ?? 0) > 0) {
    if (!order.is_test) {
      await releaseReservation(env, order.subject, order.usdc_units, now);
    }
    return { outcome: 'failed', order: await getOrderRow(db, invoice) };
  }
  return { outcome: 'duplicate', order: await getOrderRow(db, invoice) };
}

export async function completeTestOrder(env, invoice, paymentTx, now) {
  const result = await env.DB.prepare(
    `UPDATE orders
     SET status = 'completed', payment_tx = ?1, paid_at = ?2, completed_at = ?2,
         failure_reason = NULL, updated_at = ?2
     WHERE invoice = ?3 AND status = 'pending' AND is_test = 1`,
  )
    .bind(paymentTx ?? null, now, invoice)
    .run();
  if ((result.meta?.changes ?? 0) > 0) {
    return { outcome: 'test_completed', order: await getOrderRow(env.DB, invoice) };
  }
  return { outcome: 'duplicate', order: await getOrderRow(env.DB, invoice) };
}

export async function listOrdersForSubject(db, subject, limit = 25) {
  const rows = await db
    .prepare(
      `SELECT * FROM orders WHERE subject = ?1 ORDER BY created_at DESC LIMIT ?2`,
    )
    .bind(subject, limit)
    .all();
  return rows.results ?? [];
}

export async function listRecentOrders(db, options = {}) {
  const { status = null, limit = 50 } = options;
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  if (status) {
    const rows = await db
      .prepare(
        `SELECT * FROM orders WHERE status = ?1 ORDER BY created_at DESC LIMIT ?2`,
      )
      .bind(status, safeLimit)
      .all();
    return rows.results ?? [];
  }
  const rows = await db
    .prepare(`SELECT * FROM orders ORDER BY created_at DESC LIMIT ?1`)
    .bind(safeLimit)
    .all();
  return rows.results ?? [];
}

export async function countOrdersByStatus(db) {
  const rows = await db
    .prepare(`SELECT status, COUNT(*) AS count FROM orders GROUP BY status`)
    .all();
  const counts = {};
  for (const row of rows.results ?? []) {
    counts[row.status] = Number(row.count ?? 0);
  }
  return counts;
}

export async function getSetting(db, key) {
  const row = await db
    .prepare(`SELECT value FROM settings WHERE key = ?1`)
    .bind(key)
    .first();
  return row?.value ?? null;
}

export async function setSetting(db, key, value, now) {
  await db
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, String(value), now)
    .run();
}

export async function getTreasurySettings(db, env = null) {
  const [storedOwner, storedTokenAccount] = await Promise.all([
    getSetting(db, 'treasury_owner'),
    getSetting(db, 'treasury_wsol_account'),
  ]);
  const owner = storedOwner || (env ? getDefaultTreasuryOwner(env) : null);
  let tokenAccount = storedTokenAccount;

  if (!tokenAccount && owner) {
    try {
      const mintPk = env ? new PublicKey(getWsolMint(env)) : NATIVE_MINT;
      tokenAccount = getAssociatedTokenAddressSync(
        mintPk,
        new PublicKey(owner),
        true,
      ).toBase58();
    } catch {
      tokenAccount = null;
    }
  }

  return {
    owner,
    tokenAccount,
    isDefaultOwner: !storedOwner && Boolean(owner),
    isDefaultTokenAccount: !storedTokenAccount && Boolean(tokenAccount),
  };
}
