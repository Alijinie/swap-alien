import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from '@solana/web3.js';
import bs58 from 'bs58';
import { Buffer } from 'buffer';
import { getLimits, getSolanaRpcUrl } from './config.js';

export const MAX_FUND_SOL_LAMPORTS = 10_000_000_000n; // 10 SOL safety cap
const MIN_FUND_SOL_LAMPORTS = 1n;

export class PayoutConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PayoutConfigError';
  }
}

export function parsePayoutSecretKey(rawValue) {
  const raw = String(rawValue ?? '').trim();
  if (!raw) {
    throw new PayoutConfigError('DELEGATE_SECRET_KEY is not configured');
  }

  let bytes;
  if (raw.startsWith('[')) {
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) throw new Error('not an array');
      bytes = Uint8Array.from(parsed.map((value) => Number(value)));
    } catch {
      throw new PayoutConfigError(
        'DELEGATE_SECRET_KEY is not a valid JSON byte array',
      );
    }
  } else {
    bytes = new Uint8Array(Buffer.from(raw, 'base64'));
    if (bytes.length !== 64) {
      try {
        bytes = new Uint8Array(bs58.decode(raw));
      } catch {
        throw new PayoutConfigError(
          'DELEGATE_SECRET_KEY must be base64 or a JSON byte array',
        );
      }
    }
  }

  if (bytes.length !== 64) {
    throw new PayoutConfigError('DELEGATE_SECRET_KEY must decode to 64 bytes');
  }

  try {
    return Keypair.fromSecretKey(bytes);
  } catch {
    throw new PayoutConfigError('DELEGATE_SECRET_KEY is not a valid Solana keypair');
  }
}

export function getPayoutKeypair(env) {
  return parsePayoutSecretKey(env?.DELEGATE_SECRET_KEY);
}

export function hasPayoutSecret(env) {
  return String(env?.DELEGATE_SECRET_KEY ?? '').trim().length > 0;
}

export function getPayoutWalletPubkey(env) {
  if (hasPayoutSecret(env)) {
    try {
      return getPayoutKeypair(env).publicKey.toBase58();
    } catch {
      // Fall through to the static pubkey so admin can see the misconfiguration.
    }
  }
  const configured = String(env?.DELEGATE_PUBKEY ?? '').trim();
  if (!configured) return null;
  try {
    return new PublicKey(configured).toBase58();
  } catch {
    return null;
  }
}

export function getConnection(env) {
  const rpcUrl = getSolanaRpcUrl(env);
  if (!rpcUrl) {
    throw new PayoutConfigError('SOLANA_RPC_URL is not configured');
  }
  return new Connection(rpcUrl, 'confirmed');
}

export function serializeUnsignedTransaction(transaction) {
  return transaction
    .serialize({ requireAllSignatures: false, verifySignatures: false })
    .toString('base64');
}

export async function buildFundPayoutWalletTransaction(
  env,
  { from, lamports },
) {
  const payoutWallet = getPayoutWalletPubkey(env);
  if (!payoutWallet) {
    throw new PayoutConfigError(
      'DELEGATE_PUBKEY or DELEGATE_SECRET_KEY must be configured before funding the payout wallet',
    );
  }
  const amount = BigInt(lamports);
  if (amount < MIN_FUND_SOL_LAMPORTS || amount > MAX_FUND_SOL_LAMPORTS) {
    throw new Error('SOL amount must be between 1 lamport and 10 SOL');
  }

  const connection = getConnection(env);
  const fromPk = new PublicKey(from);
  const payoutPk = new PublicKey(payoutWallet);
  if (fromPk.equals(payoutPk)) {
    throw new Error('Source address must be different from the payout wallet');
  }

  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const transaction = new Transaction({
    feePayer: fromPk,
    blockhash,
    lastValidBlockHeight,
  });
  transaction.add(
    SystemProgram.transfer({
      fromPubkey: fromPk,
      toPubkey: payoutPk,
      lamports: amount,
    }),
  );

  return {
    transactionBase64: serializeUnsignedTransaction(transaction),
    blockhash,
    lastValidBlockHeight,
    from: fromPk.toBase58(),
    to: payoutPk.toBase58(),
    lamports: amount.toString(),
  };
}

/**
 * Builds a single direct native SOL transfer signed by the payout wallet keypair.
 */
export async function buildSignedPayoutTransaction(
  env,
  { recipientOwner, amountLamports, blockhashInfo = null },
) {
  const payoutKeypair = getPayoutKeypair(env);
  const recipientPk = new PublicKey(recipientOwner);
  const amount = BigInt(amountLamports);
  if (amount <= 0n) throw new Error('Payout amount must be positive');

  const { blockhash, lastValidBlockHeight } =
    blockhashInfo ??
    (await getConnection(env).getLatestBlockhash('confirmed'));
  const priorityFee = getLimits(env).priorityFeeMicroLamports;

  const transaction = new Transaction({
    feePayer: payoutKeypair.publicKey,
    blockhash,
    lastValidBlockHeight,
  });
  if (priorityFee > 0) {
    transaction.add(
      ComputeBudgetProgram.setComputeUnitPrice({
        microLamports: priorityFee,
      }),
    );
  }
  transaction.add(
    SystemProgram.transfer({
      fromPubkey: payoutKeypair.publicKey,
      toPubkey: recipientPk,
      lamports: amount,
    }),
  );

  transaction.sign(payoutKeypair);
  const signature = transaction.signatures[0]?.signature;
  if (!signature) {
    throw new Error('Failed to sign payout transaction');
  }

  return {
    rawBase64: transaction.serialize().toString('base64'),
    signature: bs58.encode(signature),
    lastValidBlockHeight,
    sourceWallet: payoutKeypair.publicKey.toBase58(),
    recipientOwner: recipientPk.toBase58(),
    amountLamports: amount.toString(),
  };
}

export async function getSignatureStatus(connection, signature) {
  const response = await connection.getSignatureStatuses([signature], {
    searchTransactionHistory: true,
  });
  const value = response?.value?.[0];
  if (!value) return { status: 'pending', error: null };
  if (value.err) {
    return { status: 'failed', error: JSON.stringify(value.err) };
  }
  if (
    value.confirmationStatus === 'confirmed' ||
    value.confirmationStatus === 'finalized'
  ) {
    return { status: 'confirmed', error: null };
  }
  return { status: 'pending', error: null };
}

export async function broadcastRawTransaction(connection, rawBase64) {
  const raw = Buffer.from(rawBase64, 'base64');
  return await connection.sendRawTransaction(raw, {
    skipPreflight: false,
    preflightCommitment: 'confirmed',
    maxRetries: 0,
  });
}

export async function getCurrentBlockHeight(connection) {
  return await connection.getBlockHeight('confirmed');
}

export async function getSolBalance(connection, address) {
  return await connection.getBalance(new PublicKey(address), 'confirmed');
}

export async function confirmSignatureWithPolling(
  connection,
  signature,
  { attempts = 5, intervalMs = 1500 } = {},
) {
  for (let i = 0; i < attempts; i += 1) {
    const outcome = await getSignatureStatus(connection, signature);
    if (outcome.status !== 'pending') return outcome;
    if (i < attempts - 1) {
      await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
  }
  return { status: 'pending', error: null };
}
