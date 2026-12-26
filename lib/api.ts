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
  paymentRecipientBech32?: string | null;
  payoutWallet?: string | null;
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

export interface AdminState {
  payoutWallet: string | null;
  payoutSecretConfigured: boolean;
  payoutWalletSolLamports: string | null;
  minFeeBufferLamports: string;
  rpcConfigured: boolean;
  webhookKeyConfigured: boolean;
  miniappAddress?: string | null;
  paymentRecipient?: string | null;
  paymentRecipientBech32?: string | null;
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

export interface PreparedFundWallet extends PreparedTransaction {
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

export function prepareFundWallet(
  token: string,
  lamports: string,
  from?: string,
): Promise<PreparedFundWallet> {
  return apiRequest<PreparedFundWallet>("/api/admin/prepare-fund-wallet", {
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
