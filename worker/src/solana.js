import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  createApproveCheckedInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
  createTransferCheckedInstruction,
  getAccount,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { Buffer } from 'buffer';
import {
  USDC_DECIMALS,
  getLimits,
  getSolanaRpcUrl,
  getUsdcMint,
} from './config.js';

export const MAX_FUND_FEE_LAMPORTS = 500_000_000n; // 0.5 SOL safety cap
const MIN_FUND_FEE_LAMPORTS = 1n;

export class PayoutConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PayoutConfigError';
  }
}

export function parseDelegateSecretKey(rawValue) {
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

export function getDelegateKeypair(env) {
  return parseDelegateSecretKey(env?.DELEGATE_SECRET_KEY);
}

export function hasDelegateSecret(env) {
  return String(env?.DELEGATE_SECRET_KEY ?? '').trim().length > 0;
}

export function getDelegatePubkey(env) {
  if (hasDelegateSecret(env)) {
    try {
      return getDelegateKeypair(env).publicKey.toBase58();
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

export function getUsdcMintPubkey(env) {
  return new PublicKey(getUsdcMint(env));
}

export function serializeUnsignedTransaction(transaction) {
  return transaction
    .serialize({ requireAllSignatures: false, verifySignatures: false })
    .toString('base64');
}

export async function fetchTokenAccountState(
  env,
  tokenAccountAddress,
  { expectedOwner = null, expectedMint = null } = {},
) {
  const connection = getConnection(env);
  const tokenAccountPk = new PublicKey(tokenAccountAddress);
  const info = await getAccount(connection, tokenAccountPk, 'confirmed', TOKEN_PROGRAM_ID);

  const owner = info.owner.toBase58();
  const mint = info.mint.toBase58();
  if (expectedOwner && owner !== expectedOwner) {
    throw new Error(
      `USDC account ${tokenAccountAddress} is owned by ${owner}, not ${expectedOwner}.`,
    );
  }
  if (expectedMint && mint !== expectedMint) {
    throw new Error(
      `Token account ${tokenAccountAddress} is not the expected USDC mint.`,
    );
  }

  return {
    address: tokenAccountPk.toBase58(),
    owner,
    mint,
    amount: info.amount.toString(),
    delegate: info.delegate ? info.delegate.toBase58() : null,
    delegatedAmount: info.delegatedAmount.toString(),
    isFrozen: Boolean(info.isFrozen),
  };
}

export async function lookupUsdcTokenAccounts(env, ownerAddress) {
  const connection = getConnection(env);
  const ownerPk = new PublicKey(ownerAddress);
  const mintPk = getUsdcMintPubkey(env);
  const response = await connection.getParsedTokenAccountsByOwner(
    ownerPk,
    { mint: mintPk },
    'confirmed',
  );
  const ata = getAssociatedTokenAddressSync(mintPk, ownerPk, true).toBase58();

  const accounts = [];
  for (const item of response.value ?? []) {
    try {
      const state = await fetchTokenAccountState(env, item.pubkey.toBase58(), {
        expectedOwner: ownerPk.toBase58(),
        expectedMint: mintPk.toBase58(),
      });
      accounts.push({ ...state, isAta: state.address === ata });
    } catch {
      // Skip accounts that can't be read as SPL token accounts.
    }
  }

  accounts.sort((a, b) => {
    if (a.isAta !== b.isAta) return a.isAta ? -1 : 1;
    const diff = BigInt(b.amount) - BigInt(a.amount);
    return diff > 0n ? 1 : diff < 0n ? -1 : 0;
  });

  return {
    owner: ownerPk.toBase58(),
    mint: mintPk.toBase58(),
    accounts,
  };
}

export async function buildApproveDelegateTransaction(
  env,
  { owner, tokenAccount, allowanceUnits },
) {
  const delegatePubkey = getDelegatePubkey(env);
  if (!delegatePubkey) {
    throw new PayoutConfigError(
      'DELEGATE_PUBKEY or DELEGATE_SECRET_KEY must be configured before approving a delegate',
    );
  }
  const allowance = BigInt(allowanceUnits);
  if (allowance < 0n) {
    throw new Error('Allowance must not be negative');
  }

  const connection = getConnection(env);
  const mintPk = getUsdcMintPubkey(env);
  await fetchTokenAccountState(env, tokenAccount, {
    expectedOwner: owner,
    expectedMint: mintPk.toBase58(),
  });

  const ownerPk = new PublicKey(owner);
  const sourcePk = new PublicKey(tokenAccount);
  const delegatePk = new PublicKey(delegatePubkey);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');

  const transaction = new Transaction({
    feePayer: ownerPk,
    blockhash,
    lastValidBlockHeight,
  });
  transaction.add(
    createApproveCheckedInstruction(
      sourcePk,
      mintPk,
      delegatePk,
      ownerPk,
      allowance,
      USDC_DECIMALS,
    ),
  );

  return {
    transactionBase64: serializeUnsignedTransaction(transaction),
    blockhash,
    lastValidBlockHeight,
    owner: ownerPk.toBase58(),
    tokenAccount: sourcePk.toBase58(),
    delegate: delegatePk.toBase58(),
    allowanceUnits: allowance.toString(),
  };
}

export async function buildFundDelegateFeeTransaction(
  env,
  { from, lamports },
) {
  const delegatePubkey = getDelegatePubkey(env);
  if (!delegatePubkey) {
    throw new PayoutConfigError(
      'DELEGATE_PUBKEY or DELEGATE_SECRET_KEY must be configured before funding the delegate',
    );
  }
  const amount = BigInt(lamports);
  if (amount < MIN_FUND_FEE_LAMPORTS || amount > MAX_FUND_FEE_LAMPORTS) {
    throw new Error('SOL amount must be between 1 lamport and 0.5 SOL');
  }

  const connection = getConnection(env);
  const fromPk = new PublicKey(from);
  const delegatePk = new PublicKey(delegatePubkey);
  if (fromPk.equals(delegatePk)) {
    throw new Error('Source address must be different from the delegate address');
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
      toPubkey: delegatePk,
      lamports: Number(amount),
    }),
  );

  return {
    transactionBase64: serializeUnsignedTransaction(transaction),
    blockhash,
    lastValidBlockHeight,
    from: fromPk.toBase58(),
    to: delegatePk.toBase58(),
    lamports: amount.toString(),
  };
}

export async function buildSignedPayoutTransaction(
  env,
  { sourceTokenAccount, recipientOwner, amountUnits },
) {
  const delegateKeypair = getDelegateKeypair(env);
  const connection = getConnection(env);
  const mintPk = getUsdcMintPubkey(env);
  const sourcePk = new PublicKey(sourceTokenAccount);
  const recipientPk = new PublicKey(recipientOwner);
  const amount = BigInt(amountUnits);
  if (amount <= 0n) throw new Error('Payout amount must be positive');

  const destinationPk = getAssociatedTokenAddressSync(mintPk, recipientPk, true);
  const { blockhash, lastValidBlockHeight } = await connection.getLatestBlockhash('confirmed');
  const priorityFee = getLimits(env).priorityFeeMicroLamports;

  const transaction = new Transaction({
    feePayer: delegateKeypair.publicKey,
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
    createAssociatedTokenAccountIdempotentInstruction(
      delegateKeypair.publicKey,
      destinationPk,
      recipientPk,
      mintPk,
    ),
    createTransferCheckedInstruction(
      sourcePk,
      mintPk,
      destinationPk,
      delegateKeypair.publicKey,
      amount,
      USDC_DECIMALS,
    ),
  );

  transaction.sign(delegateKeypair);
  const signature = transaction.signatures[0]?.signature;
  if (!signature) {
    throw new Error('Failed to sign payout transaction');
  }

  return {
    rawBase64: transaction.serialize().toString('base64'),
    signature: bs58.encode(signature),
    lastValidBlockHeight,
    sourceTokenAccount: sourcePk.toBase58(),
    destinationTokenAccount: destinationPk.toBase58(),
    amountUnits: amount.toString(),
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
