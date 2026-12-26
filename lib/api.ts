import { publicConfig } from "@/lib/env";

export async function apiRequest<T>(
  path: string,
  options: {
    method?: "GET" | "POST";
    token?: string | null;
    body?: unknown;
    signal?: AbortSignal;
  } = {},
): Promise<T> {
  const { method = "GET", token, body, signal } = options;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  let response: Response;
  try {
    response = await fetch(`${publicConfig.apiBaseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
      cache: "no-store",
    });
  } catch {
    throw new ApiError(
      "Couldn't reach the swap server. Check your connection and try again.",
      0,
    );
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }

  if (!response.ok) {
    const record =
      payload && typeof payload === "object"
        ? (payload as Record<string, unknown>)
        : null;
    const message =
      typeof record?.error === "string"
        ? record.error
        : `Request failed (${response.status})`;
    throw new ApiError(message, response.status, payload);
  }

  return payload as T;
}

export class ApiError extends Error {
  readonly status: number;
  readonly payload: unknown;

  constructor(message: string, status: number, payload?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.payload = payload;
  }
}

export interface RateInfo {
  usdPerAlien: string;
  usdUnitsPerAlien: string;
  solUsdMicros: string | null;
  solUsdDisplay: string | null;
  solPerAlien: string | null;
  priceSource: string | null;
  priceUpdatedAt: number | null;
  alienDecimals: number;
  usdDecimals: number;
  solDecimals: number;
}

export interface SwapConfig {
  miniapp: string;
  providerAddress: string;
  paymentRecipient: string;
  treasuryOwner: string;
  wsolMint: string;
  rate: RateInfo;
  priceError: string | null;
  maxUsdPerTx: string;
  maxUsdPerUser: string;
  minUsdPayout: string;
  maxSolPerTx: string | null;
  minSolPayout: string | null;
  maxAlienPerTx: string;
  testModeEnabled: boolean;
  adminEnabled: boolean;
}

export type OrderStatus =
  | "pending"
  | "paid"
  | "payout_submitted"
  | "completed"
  | "cancelled"
  | "expired"
  | "payment_failed"
  | "payout_failed"
  | "late_payment";

export interface Order {
  invoice: string;
  status: OrderStatus;
  alienUnits: string;
  usdUnits: string;
  solLamports: string;
  solUsdMicros: string;
  payoutAddress: string;
  paymentTx: string | null;
  payoutTx: string | null;
  failureReason: string | null;
  isTest: boolean;
  createdAt: number;
  expiresAt: number;
  paidAt: number | null;
  completedAt: number | null;
}

export interface Quota {
  limitUnits: string;
  usedUnits: string;
  reservedUnits: string;
  remainingUnits: string;
}

export interface MeResponse {
  subject: string;
  isAdmin: boolean;
  quota: Quota;
  orders: Order[];
}

export interface CreateOrderResponse {
  order: Order;
  payment: {
    recipient: string;
    token: "ALIEN";
    network: "alien";
    amount: string;
  };
}

export interface AdminTreasurySummary {
  owner: string | null;
  tokenAccount: string | null;
  isDefaultOwner?: boolean;
  isDefaultTokenAccount?: boolean;
  accountExists?: boolean;
  wsolBalance: string | null;
  nativeSolLamports?: string | null;
  delegate: string | null;
  delegatedAmount: string | null;
  accountOwner: string | null;
  mint: string | null;
}

export interface WsolTokenAccount {
  address: string;
  owner: string;
  mint: string;
  amount: string;
  amountDisplay: string;
  delegate: string | null;
  delegatedAmount: string;
  delegatedAmountDisplay: string;
  isAta: boolean;
  isFrozen: boolean;
}

export interface WsolLookupResponse {
  owner: string;
  mint: string;
  ata: string;
  nativeSolLamports: string;
  nativeSolDisplay: string;
  accounts: WsolTokenAccount[];
}

export interface AdminState {
  delegatePubkey: string | null;
  delegateSecretConfigured: boolean;
  rpcConfigured: boolean;
  webhookKeyConfigured: boolean;
  paymentRecipientConfigured?: boolean;
  testOrdersEnabled?: boolean;
  testWebhooksEnabled?: boolean;
  rate: RateInfo;
  limits: {
    maxUsdPerTx: string;
    maxUsdPerUser: string;
    minUsdPayout: string;
    maxSolPerTx: string | null;
    maxAlienPerTx: string;
    orderTtlSeconds: number;
  };
  treasury: AdminTreasurySummary;
  delegateSolLamports: string | null;
  rpcError: string | null;
  counts: Record<string, number>;
  recentOrders: Order[];
  recentFailures: Order[];
}

export interface PreparedTransaction {
  transactionBase64: string;
  blockhash: string;
  lastValidBlockHeight: number;
}

export interface PreparedWrap extends PreparedTransaction {
  owner: string;
  tokenAccount: string;
  lamports: string;
  solDisplay: string;
}

export interface PreparedApprove extends PreparedTransaction {
  owner: string;
  tokenAccount: string;
  delegate: string;
  allowanceLamports: string;
  allowanceDisplay: string;
}

export interface PreparedFundFee extends PreparedTransaction {
  from: string;
  to: string;
  lamports: string;
  solDisplay: string;
}

export interface TxStatusResponse {
  signature: string;
  status: "confirmed" | "failed" | "pending";
  error: string | null;
}

export interface RetryOrderResponse {
  outcome: string;
  errorMessage: string | null;
  order: Order;
}

export interface SaveTreasuryResponse {
  ok: boolean;
  treasury: AdminTreasurySummary;
}

export function fetchConfig(signal?: AbortSignal): Promise<SwapConfig> {
  return apiRequest<SwapConfig>("/api/config", { signal });
}

export function fetchMe(
  token: string,
  signal?: AbortSignal,
): Promise<MeResponse> {
  return apiRequest<MeResponse>("/api/me", { token, signal });
}

export function createOrderRequest(
  token: string,
  body: {
    usdUnits?: string;
    solLamports?: string;
    alienUnits?: string;
    quotedSolUsdMicros?: string;
    payoutAddress: string;
    test?: boolean;
  },
): Promise<CreateOrderResponse> {
  return apiRequest<CreateOrderResponse>("/api/orders", {
    method: "POST",
    token,
    body,
  });
}

export function fetchOrder(
  token: string,
  invoice: string,
  signal?: AbortSignal,
): Promise<{ order: Order }> {
  return apiRequest<{ order: Order }>(
    `/api/orders/${encodeURIComponent(invoice)}`,
    { token, signal },
  );
}

export function cancelOrderRequest(
  token: string,
  invoice: string,
): Promise<{ order: Order }> {
  return apiRequest<{ order: Order }>(
    `/api/orders/${encodeURIComponent(invoice)}/cancel`,
    { method: "POST", token },
  );
}

export function fetchAdminState(
  token: string,
  signal?: AbortSignal,
): Promise<AdminState> {
  return apiRequest<AdminState>("/api/admin/state", { token, signal });
}

export function lookupWsolAccounts(
  token: string,
  address: string,
): Promise<WsolLookupResponse> {
  return apiRequest<WsolLookupResponse>("/api/admin/lookup-wsol", {
    method: "POST",
    token,
    body: { address },
  });
}

export function saveTreasury(
  token: string,
  owner: string,
  tokenAccount: string,
): Promise<SaveTreasuryResponse> {
  return apiRequest<SaveTreasuryResponse>("/api/admin/treasury", {
    method: "POST",
    token,
    body: { owner, tokenAccount },
  });
}

export function prepareWrap(
  token: string,
  lamports: string,
  owner?: string,
): Promise<PreparedWrap> {
  return apiRequest<PreparedWrap>("/api/admin/prepare-wrap", {
    method: "POST",
    token,
    body: { lamports, ...(owner ? { owner } : {}) },
  });
}

export function prepareApprove(
  token: string,
  allowanceLamports: string,
): Promise<PreparedApprove> {
  return apiRequest<PreparedApprove>("/api/admin/prepare-approve", {
    method: "POST",
    token,
    body: { allowanceLamports },
  });
}

export function prepareFundFee(
  token: string,
  lamports: string,
  from?: string,
): Promise<PreparedFundFee> {
  return apiRequest<PreparedFundFee>("/api/admin/prepare-fund-fee", {
    method: "POST",
    token,
    body: { lamports, ...(from ? { from } : {}) },
  });
}

export function fetchTxStatus(
  token: string,
  signature: string,
): Promise<TxStatusResponse> {
  return apiRequest<TxStatusResponse>("/api/admin/tx-status", {
    method: "POST",
    token,
    body: { signature },
  });
}

export function retryOrder(
  token: string,
  invoice: string,
): Promise<RetryOrderResponse> {
  return apiRequest<RetryOrderResponse>("/api/admin/retry", {
    method: "POST",
    token,
    body: { invoice },
  });
}
