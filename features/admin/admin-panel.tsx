"use client";

import { useCallback, useEffect, useState } from "react";
import { Buffer } from "buffer";
import {
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  ExternalLink,
  RefreshCw,
  Send,
  Wallet,
} from "lucide-react";
import toast from "react-hot-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Spinner } from "@/components/ui/spinner";
import {
  ApiError,
  fetchAdminState,
  fetchTxStatus,
  prepareFundWallet,
  retryOrder,
  type AdminState,
  type Order,
} from "@/lib/api";
import { formatSol, shortAddress } from "@/lib/format";
import { formatSolUnits, formatUsd, parseDecimalToUnits } from "@/lib/swap-math";
import { useWallet } from "@/features/wallet/wallet-provider";
import { OrderList } from "@/features/swap/order-list";
import {
  solscanAccountUrl,
  solscanTxUrl,
  statusPresentation,
} from "@/features/swap/order-utils";

type TxStage =
  | "idle"
  | "preparing"
  | "awaiting_signature"
  | "confirming"
  | "confirmed"
  | "failed"
  | "pending";

interface TxFlow {
  stage: TxStage;
  label: string;
  signature?: string;
  error?: string;
}

const IDLE_FLOW: TxFlow = { stage: "idle", label: "" };
const MAX_FUND_SOL_LAMPORTS = 10_000_000_000n; // 10 SOL safety cap

async function waitForSignature(
  token: string,
  signature: string,
): Promise<{ status: "confirmed" | "failed" | "pending"; error: string | null }> {
  let last: { status: "confirmed" | "failed" | "pending"; error: string | null } =
    { status: "pending", error: null };
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      const result = await fetchTxStatus(token, signature);
      last = { status: result.status, error: result.error };
      if (result.status !== "pending") return last;
    } catch {
      // Keep polling; transient RPC/network error.
    }
    await new Promise((resolve) => window.setTimeout(resolve, 1_500));
  }
  return last;
}

function lamportsToSolLabel(lamports: string | null | undefined): string {
  if (!lamports) return "—";
  try {
    return `${formatSol(BigInt(lamports), 6)} SOL`;
  } catch {
    return `${lamports} lamports`;
  }
}

function estimateMaxSwaps(
  walletLamports: string | null | undefined,
  maxSolPerTx: string | null | undefined,
  minFeeBufferLamports: string | null | undefined,
): string | null {
  if (!walletLamports || !maxSolPerTx) return null;
  const maxLamports = parseDecimalToUnits(maxSolPerTx, 9);
  if (!maxLamports || maxLamports <= 0n) return null;
  try {
    const balance = BigInt(walletLamports);
    const fee = minFeeBufferLamports ? BigInt(minFeeBufferLamports) : 15_000n;
    const perSwap = maxLamports + fee;
    if (perSwap <= 0n) return null;
    const count = balance / perSwap;
    return count.toString();
  } catch {
    return null;
  }
}

function CheckRow({
  ok,
  label,
  detail,
}: {
  ok: boolean;
  label: string;
  detail?: string;
}) {
  return (
    <li className="admin-check">
      <span
        className={`admin-check-dot ${ok ? "is-ok" : "is-bad"}`}
        aria-hidden="true"
      >
        {ok ? <CheckCircle2 size={15} /> : <CircleAlert size={15} />}
      </span>
      <span className="admin-check-copy">
        <strong>{label}</strong>
        {detail && <span className="mono">{detail}</span>}
      </span>
    </li>
  );
}

function TxFlowStatus({ flow }: { flow: TxFlow }) {
  if (flow.stage === "idle") return null;
  const busy =
    flow.stage === "preparing" ||
    flow.stage === "awaiting_signature" ||
    flow.stage === "confirming";
  return (
    <div
      className={`admin-tx-status ${
        flow.stage === "confirmed"
          ? "is-success"
          : flow.stage === "failed"
            ? "is-danger"
            : ""
      }`}
      role="status"
    >
      {busy && <Spinner size={15} />}
      <div className="admin-tx-copy">
        <strong>{flow.label}</strong>
        <span>
          {flow.stage === "preparing" && "Preparing transaction…"}
          {flow.stage === "awaiting_signature" &&
            "Confirm the transaction in Alien…"}
          {flow.stage === "confirming" &&
            "Transaction sent — waiting for Solana confirmation…"}
          {flow.stage === "confirmed" && "Confirmed on Solana."}
          {flow.stage === "pending" &&
            "Submitted, but not yet confirmed. Refresh in a moment."}
          {flow.stage === "failed" && (flow.error ?? "Transaction failed.")}
        </span>
        {flow.signature && (
          <a
            className="tx-link"
            href={solscanTxUrl(flow.signature)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {shortAddress(flow.signature, 8, 8)}
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        )}
      </div>
    </div>
  );
}

interface AdminPanelProps {
  authToken: string;
  onBack: () => void;
  onRefreshMe: () => Promise<void>;
}

export function AdminPanel({
  authToken,
  onBack,
  onRefreshMe,
}: AdminPanelProps) {
  const { address, isConnected, isConnecting, connect, signAndSend } =
    useWallet();

  const [adminState, setAdminState] = useState<AdminState | null>(null);
  const [stateLoading, setStateLoading] = useState(true);
  const [stateError, setStateError] = useState<string | null>(null);

  const [fundSolInput, setFundSolInput] = useState("0.1");
  const [fundFlow, setFundFlow] = useState<TxFlow>(IDLE_FLOW);
  const [retryingInvoice, setRetryingInvoice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAdminState(authToken)
      .then((data) => {
        if (cancelled) return;
        setAdminState(data);
        setStateError(null);
      })
      .catch((error) => {
        if (cancelled) return;
        setStateError(
          error instanceof ApiError
            ? error.message
            : "Couldn't load admin state.",
        );
      })
      .finally(() => {
        if (!cancelled) setStateLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  const loadState = useCallback(async () => {
    setStateLoading(true);
    try {
      const data = await fetchAdminState(authToken);
      setAdminState(data);
      setStateError(null);
    } catch (error) {
      setStateError(
        error instanceof ApiError ? error.message : "Couldn't load admin state.",
      );
    } finally {
      setStateLoading(false);
    }
  }, [authToken]);

  const signPrepared = async (
    transactionBase64: string,
    label: string,
    setFlow: (flow: TxFlow) => void,
  ): Promise<boolean> => {
    setFlow({ stage: "awaiting_signature", label });
    let signature: string;
    try {
      const bytes = Uint8Array.from(
        Buffer.from(transactionBase64, "base64"),
      );
      signature = await signAndSend(bytes);
    } catch (error) {
      const message =
        error instanceof Error
          ? error.message
          : "Alien couldn't sign the transaction.";
      setFlow({ stage: "failed", label, error: message });
      toast.error(message);
      return false;
    }

    setFlow({ stage: "confirming", label, signature });
    try {
      const result = await waitForSignature(authToken, signature);
      if (result.status === "confirmed") {
        setFlow({ stage: "confirmed", label, signature });
        toast.success(`${label} confirmed.`);
        return true;
      }
      if (result.status === "failed") {
        const message = result.error ?? "Transaction failed on-chain.";
        setFlow({ stage: "failed", label, signature, error: message });
        toast.error(`${label} failed on-chain.`);
        return false;
      }
      setFlow({ stage: "pending", label, signature });
      toast(`${label} submitted — refresh shortly to see it confirmed.`);
      return false;
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.message
          : "Couldn't check the transaction status.";
      setFlow({ stage: "pending", label, signature, error: message });
      return false;
    }
  };

  const handleFundWallet = async () => {
    const lamports = parseDecimalToUnits(fundSolInput.trim(), 9);
    if (lamports === null || lamports <= 0n) {
      toast.error("Enter a positive SOL amount.");
      return;
    }
    if (lamports > MAX_FUND_SOL_LAMPORTS) {
      toast.error("SOL amount is capped at 10 SOL per transfer.");
      return;
    }
    if (!isConnected || !address) {
      toast.error("Connect your Solana wallet first.");
      await connect();
      return;
    }

    setFundFlow({ stage: "preparing", label: "Fund payout wallet" });
    try {
      const prepared = await prepareFundWallet(
        authToken,
        lamports.toString(),
        address,
      );
      const confirmed = await signPrepared(
        prepared.transactionBase64,
        `Send ${prepared.solDisplay} SOL to payout wallet`,
        setFundFlow,
      );
      if (confirmed) await loadState();
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.message
          : "Couldn't prepare the SOL transfer.";
      setFundFlow({
        stage: "failed",
        label: "Fund payout wallet",
        error: message,
      });
      toast.error(message);
    }
  };

  const handleRetry = async (order: Order) => {
    setRetryingInvoice(order.invoice);
    try {
      const result = await retryOrder(authToken, order.invoice);
      if (
        result.outcome === "completed" ||
        result.outcome === "submitted"
      ) {
        toast.success(
          result.outcome === "completed"
            ? "Payout completed."
            : "Payout submitted — confirmation pending.",
        );
      } else if (result.outcome === "payout_failed") {
        toast.error(result.errorMessage ?? "Payout attempt failed.");
      } else {
        toast(`Retry result: ${result.outcome}`);
      }
      await loadState();
      await onRefreshMe();
    } catch (error) {
      toast.error(
        error instanceof ApiError ? error.message : "Couldn't retry the order.",
      );
    } finally {
      setRetryingInvoice(null);
    }
  };

  const maxSwapsEstimate = estimateMaxSwaps(
    adminState?.payoutWalletSolLamports,
    adminState?.limits.maxSolPerTx,
    adminState?.minFeeBufferLamports,
  );

  const recipientDetail = adminState?.paymentRecipientConfigured
    ? adminState.paymentRecipientBech32
      ? `${adminState.paymentRecipientBech32} (${adminState.paymentRecipient})`
      : adminState.paymentRecipient ?? "Configured"
    : "Missing ALIEN_PAYMENT_RECIPIENT";

  return (
    <div className="admin-panel">
      <div className="admin-head">
        <button type="button" className="refresh-btn" onClick={onBack}>
          <ArrowLeft size={15} aria-hidden="true" />
          Back to swap
        </button>
        <button
          type="button"
          className="refresh-btn"
          onClick={() => void loadState()}
          disabled={stateLoading}
        >
          <RefreshCw size={15} aria-hidden="true" />
          {stateLoading ? "Refreshing…" : "Refresh"}
        </button>
      </div>

      <div className="admin-title-row">
        <div>
          <p className="section-kicker">Admin</p>
          <h1 className="section-title">Swap operations</h1>
          <p className="section-lede">
            Monitor the direct native SOL payout wallet, Alien payment
            recipient, and payout recovery for Swap Alien.
          </p>
        </div>
      </div>

      {stateError && (
        <div className="inline-alert" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <p>{stateError}</p>
        </div>
      )}

      {!adminState && stateLoading ? (
        <div className="swap-loading" role="status">
          <Spinner size={22} label="Loading admin state" />
          <p>Loading admin state…</p>
        </div>
      ) : adminState ? (
        <>
          {adminState.rpcError && (
            <div className="inline-alert" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <p>{adminState.rpcError}</p>
            </div>
          )}

          <div className="admin-grid">
            <section className="admin-card" aria-labelledby="admin-readiness">
              <h2 id="admin-readiness" className="admin-card-title">
                Readiness
              </h2>
              <ul className="admin-checks">
                <CheckRow
                  ok={Boolean(adminState.payoutWallet)}
                  label="Payout wallet"
                  detail={adminState.payoutWallet ?? "Not configured"}
                />
                <CheckRow
                  ok={adminState.payoutSecretConfigured}
                  label="Payout wallet secret"
                  detail={
                    adminState.payoutSecretConfigured
                      ? "Set on worker"
                      : "Missing DELEGATE_SECRET_KEY"
                  }
                />
                <CheckRow
                  ok={adminState.rpcConfigured}
                  label="Solana RPC"
                  detail={
                    adminState.rpcConfigured
                      ? "Configured on worker"
                      : "Missing SOLANA_RPC_URL"
                  }
                />
                <CheckRow
                  ok={adminState.webhookKeyConfigured}
                  label="Payment webhook key"
                  detail={
                    adminState.webhookKeyConfigured
                      ? "Set on worker"
                      : "Missing WEBHOOK_PUBLIC_KEY"
                  }
                />
                <CheckRow
                  ok={Boolean(adminState.paymentRecipientConfigured)}
                  label="ALIEN payment recipient"
                  detail={recipientDetail}
                />
                <CheckRow
                  ok={Boolean(adminState.rate.solUsdMicros)}
                  label="Live SOL/USD price"
                  detail={
                    adminState.rate.solUsdDisplay
                      ? `$${adminState.rate.solUsdDisplay} (${adminState.rate.priceSource ?? "live"})`
                      : "Unavailable"
                  }
                />
              </ul>

              <dl className="admin-kv">
                <div>
                  <dt>Limits</dt>
                  <dd>
                    ${adminState.limits.minUsdPayout}–$
                    {adminState.limits.maxUsdPerTx} / swap · $
                    {adminState.limits.maxUsdPerUser} lifetime
                    {adminState.limits.maxSolPerTx
                      ? ` (≈${adminState.limits.maxSolPerTx} SOL)`
                      : ""}
                  </dd>
                </div>
                <div>
                  <dt>Max ALIEN for ${adminState.limits.maxUsdPerTx}</dt>
                  <dd>{adminState.limits.maxAlienPerTx} ALIEN</dd>
                </div>
                <div>
                  <dt>Order TTL</dt>
                  <dd>{adminState.limits.orderTtlSeconds}s</dd>
                </div>
              </dl>

              <div className="admin-counts">
                {Object.entries(adminState.counts).length === 0 ? (
                  <span className="admin-muted">No orders yet.</span>
                ) : (
                  Object.entries(adminState.counts).map(([status, count]) => (
                    <Badge
                      key={status}
                      tone={statusPresentation(status as Order["status"]).tone}
                    >
                      {statusPresentation(status as Order["status"]).label}:{" "}
                      {count}
                    </Badge>
                  ))
                )}
              </div>
            </section>

            <section className="admin-card" aria-labelledby="admin-payout-wallet">
              <h2 id="admin-payout-wallet" className="admin-card-title">
                Direct SOL payout wallet
              </h2>
              <p className="admin-card-text">
                No wrapping or delegate approvals needed. Send native SOL
                directly to this wallet from any Solana wallet or exchange; the
                worker sends a single SOL transfer for each paid order.
              </p>

              <div className="admin-treasury-summary">
                <div className="admin-treasury-row">
                  <span>Available balance</span>
                  <strong>
                    {lamportsToSolLabel(adminState.payoutWalletSolLamports)}
                  </strong>
                </div>
                {maxSwapsEstimate !== null && (
                  <div className="admin-treasury-row">
                    <span>Est. max-size swaps</span>
                    <strong>{maxSwapsEstimate}</strong>
                  </div>
                )}
                {adminState.payoutWallet && (
                  <div className="admin-address-line">
                    <span className="mono" title={adminState.payoutWallet}>
                      {shortAddress(adminState.payoutWallet, 8, 8)}
                    </span>
                    <CopyButton text={adminState.payoutWallet} compact />
                    <a
                      className="tx-link"
                      href={solscanAccountUrl(adminState.payoutWallet)}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Solscan
                      <ExternalLink size={12} aria-hidden="true" />
                    </a>
                  </div>
                )}
              </div>

              <div className="admin-form-grid">
                <label className="admin-field">
                  <span>Top up from connected wallet (SOL, max 10)</span>
                  <input
                    className="admin-input"
                    inputMode="decimal"
                    value={fundSolInput}
                    onChange={(event) => setFundSolInput(event.target.value)}
                    placeholder="0.1"
                    autoComplete="off"
                  />
                </label>
              </div>

              {!isConnected ? (
                <Button
                  variant="secondary"
                  onClick={() => void connect()}
                  loading={isConnecting}
                >
                  <Wallet size={15} aria-hidden="true" />
                  Connect wallet to send SOL
                </Button>
              ) : (
                <p className="admin-hint">
                  Sending from connected wallet {shortAddress(address ?? "", 6, 6)}.
                </p>
              )}

              <div className="admin-button-row">
                <Button
                  onClick={() => void handleFundWallet()}
                  loading={
                    fundFlow.stage === "preparing" ||
                    fundFlow.stage === "awaiting_signature" ||
                    fundFlow.stage === "confirming"
                  }
                  disabled={
                    !adminState.rpcConfigured ||
                    !isConnected ||
                    !adminState.payoutWallet
                  }
                >
                  <Send size={15} aria-hidden="true" />
                  Send SOL to payout wallet
                </Button>
              </div>

              <p className="admin-hint">
                Keep only the SOL float you need for active swaps in this hot
                wallet. You can top it up anytime by sending SOL directly to the
                address above.
              </p>

              <TxFlowStatus flow={fundFlow} />
            </section>

            <section
              className="admin-card admin-card-wide"
              aria-labelledby="admin-failures"
            >
              <h2 id="admin-failures" className="admin-card-title">
                Payouts needing attention
              </h2>
              <p className="admin-card-text">
                Failed payouts and late payments. Retrying a failed payout
                re-sends native SOL without charging the user again. Approving a
                late payment counts it against their lifetime limit if quota is
                available.
              </p>
              {adminState.recentFailures.length === 0 ? (
                <p className="admin-muted">No failed or late orders.</p>
              ) : (
                <ul className="admin-failure-list">
                  {adminState.recentFailures.map((order) => {
                    const status = statusPresentation(order.status);
                    return (
                      <li key={order.invoice} className="admin-failure-row">
                        <div className="admin-account-main">
                          <strong>
                            {order.solLamports && BigInt(order.solLamports) > 0n
                              ? `${formatSolUnits(order.solLamports)} SOL`
                              : `$${formatUsd(order.usdUnits)}`}{" "}
                            (≈${formatUsd(order.usdUnits)}) for{" "}
                            {shortAddress(order.payoutAddress, 4, 4)}{" "}
                            <Badge tone={status.tone}>{status.label}</Badge>
                          </strong>
                          <span className="mono">
                            {shortAddress(order.invoice, 8, 4)}
                          </span>
                          {order.failureReason && (
                            <span className="admin-failure-reason">
                              {order.failureReason}
                            </span>
                          )}
                        </div>
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={() => void handleRetry(order)}
                          loading={retryingInvoice === order.invoice}
                          disabled={retryingInvoice !== null}
                        >
                          Retry payout
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <section
              className="admin-card admin-card-wide"
              aria-labelledby="admin-orders"
            >
              <h2 id="admin-orders" className="admin-card-title">
                Recent orders
              </h2>
              <OrderList
                orders={adminState.recentOrders.slice(0, 10)}
                compact
                emptyTitle="No orders yet"
                emptyText="Orders will appear here as users create swaps."
              />
            </section>
          </div>
        </>
      ) : null}
    </div>
  );
}
