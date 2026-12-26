"use client";

import { useCallback, useEffect, useState } from "react";
import { Buffer } from "buffer";
import {
  ArrowLeft,
  CheckCircle2,
  CircleAlert,
  ExternalLink,
  RefreshCw,
  ShieldCheck,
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
  lookupUsdcAccounts,
  prepareApprove,
  prepareFundFee,
  retryOrder,
  saveTreasury,
  type AdminState,
  type Order,
  type UsdcLookupResponse,
} from "@/lib/api";
import { formatSol, shortAddress } from "@/lib/format";
import { formatUsdc, parseDecimalToUnits } from "@/lib/swap-math";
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
const MAX_FUND_FEE_LAMPORTS = 500_000_000n;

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

function lamportsToSolLabel(lamports: string | null): string {
  if (!lamports) return "—";
  try {
    return `${formatSol(BigInt(lamports), 4)} SOL`;
  } catch {
    return `${lamports} lamports`;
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
        {detail && <span>{detail}</span>}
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

  const [ownerInput, setOwnerInput] = useState("");
  const [tokenAccountInput, setTokenAccountInput] = useState("");
  const [lookupResult, setLookupResult] = useState<UsdcLookupResponse | null>(
    null,
  );
  const [lookupLoading, setLookupLoading] = useState(false);
  const [saveTreasuryLoading, setSaveTreasuryLoading] = useState(false);

  const [allowanceInput, setAllowanceInput] = useState("20");
  const [approveFlow, setApproveFlow] = useState<TxFlow>(IDLE_FLOW);
  const [fundSolInput, setFundSolInput] = useState("0.05");
  const [fundFlow, setFundFlow] = useState<TxFlow>(IDLE_FLOW);

  const [retryingInvoice, setRetryingInvoice] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchAdminState(authToken)
      .then((data) => {
        if (cancelled) return;
        setAdminState(data);
        setStateError(null);
        setOwnerInput((previous) => previous || data.treasury.owner || "");
        setTokenAccountInput(
          (previous) => previous || data.treasury.tokenAccount || "",
        );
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
      setOwnerInput((previous) => previous || data.treasury.owner || "");
      setTokenAccountInput(
        (previous) => previous || data.treasury.tokenAccount || "",
      );
    } catch (error) {
      setStateError(
        error instanceof ApiError ? error.message : "Couldn't load admin state.",
      );
    } finally {
      setStateLoading(false);
    }
  }, [authToken]);

  const handleLookup = async () => {
    const owner = ownerInput.trim();
    if (!owner) {
      toast.error("Enter the treasury owner wallet address first.");
      return;
    }
    setLookupLoading(true);
    try {
      const result = await lookupUsdcAccounts(authToken, owner);
      setLookupResult(result);
      if (result.accounts.length === 0) {
        toast.error("No USDC token accounts found for that wallet.");
      } else if (result.accounts.length === 1) {
        setOwnerInput(result.owner);
        setTokenAccountInput(result.accounts[0].address);
      }
    } catch (error) {
      toast.error(
        error instanceof ApiError
          ? error.message
          : "Couldn't look up USDC accounts.",
      );
    } finally {
      setLookupLoading(false);
    }
  };

  const handleSaveTreasury = async () => {
    const owner = ownerInput.trim();
    const tokenAccount = tokenAccountInput.trim();
    if (!owner || !tokenAccount) {
      toast.error("Enter both the owner wallet and the USDC token account.");
      return;
    }
    setSaveTreasuryLoading(true);
    try {
      await saveTreasury(authToken, owner, tokenAccount);
      toast.success("Treasury USDC account saved.");
      await loadState();
    } catch (error) {
      toast.error(
        error instanceof ApiError
          ? error.message
          : "Couldn't save the treasury account.",
      );
    } finally {
      setSaveTreasuryLoading(false);
    }
  };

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

  const handleApprove = async (allowanceUnits: string, label: string) => {
    if (!adminState) return;
    if (!adminState.treasury.owner || !adminState.treasury.tokenAccount) {
      toast.error("Save the treasury USDC account first.");
      return;
    }
    if (!isConnected || !address) {
      toast.error("Connect your Alien wallet first.");
      await connect();
      return;
    }
    if (address !== adminState.treasury.owner) {
      toast.error("Connected wallet must be the treasury owner wallet.");
      return;
    }

    setApproveFlow({ stage: "preparing", label });
    try {
      const prepared = await prepareApprove(authToken, allowanceUnits);
      const confirmed = await signPrepared(
        prepared.transactionBase64,
        label,
        setApproveFlow,
      );
      if (confirmed) await loadState();
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.message
          : "Couldn't prepare the approval transaction.";
      setApproveFlow({ stage: "failed", label, error: message });
      toast.error(message);
    }
  };

  const handleApproveSubmit = async () => {
    const units = parseDecimalToUnits(allowanceInput.trim(), 6);
    if (units === null || units <= 0n) {
      toast.error("Enter a positive USDC allowance with up to 6 decimals.");
      return;
    }
    await handleApprove(units.toString(), `Approve ${allowanceInput.trim()} USDC delegate`);
  };

  const handleRevoke = async () => {
    await handleApprove("0", "Revoke delegate allowance");
  };

  const handleFundFee = async () => {
    const lamports = parseDecimalToUnits(fundSolInput.trim(), 9);
    if (lamports === null || lamports <= 0n) {
      toast.error("Enter a positive SOL amount.");
      return;
    }
    if (lamports > MAX_FUND_FEE_LAMPORTS) {
      toast.error("SOL amount is capped at 0.5 SOL.");
      return;
    }
    if (!isConnected || !address) {
      toast.error("Connect your Alien wallet first.");
      await connect();
      return;
    }

    setFundFlow({ stage: "preparing", label: "Fund delegate SOL" });
    try {
      const prepared = await prepareFundFee(
        authToken,
        lamports.toString(),
        address,
      );
      const confirmed = await signPrepared(
        prepared.transactionBase64,
        `Send ${prepared.solDisplay} SOL to delegate`,
        setFundFlow,
      );
      if (confirmed) await loadState();
    } catch (error) {
      const message =
        error instanceof ApiError
          ? error.message
          : "Couldn't prepare the SOL transfer.";
      setFundFlow({ stage: "failed", label: "Fund delegate SOL", error: message });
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

  const treasuryReady = Boolean(
    adminState?.treasury.owner && adminState?.treasury.tokenAccount,
  );
  const walletIsOwner =
    Boolean(address) &&
    Boolean(adminState?.treasury.owner) &&
    address === adminState?.treasury.owner;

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
            Configure the USDC treasury, delegate allowance, and payout recovery
            for Swap Alien.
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
                  ok={Boolean(adminState.delegatePubkey)}
                  label="Delegate key"
                  detail={adminState.delegatePubkey ?? "Not configured"}
                />
                <CheckRow
                  ok={adminState.delegateSecretConfigured}
                  label="Delegate secret"
                  detail={
                    adminState.delegateSecretConfigured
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
                  label="Provider address"
                  detail={
                    adminState.paymentRecipientConfigured
                      ? "Configured"
                      : "Missing ALIEN_MINIAPP_ADDRESS"
                  }
                />
              </ul>

              <dl className="admin-kv">
                <div>
                  <dt>Delegate SOL</dt>
                  <dd>
                    {lamportsToSolLabel(adminState.delegateSolLamports)}
                  </dd>
                </div>
                <div>
                  <dt>Limits</dt>
                  <dd>
                    {adminState.limits.minUsdcPayout}–{adminState.limits.maxUsdcPerTx}{" "}
                    USDC / swap · {adminState.limits.maxUsdcPerUser} USDC lifetime
                  </dd>
                </div>
                <div>
                  <dt>Max ALIEN for {adminState.limits.maxUsdcPerTx} USDC</dt>
                  <dd>{adminState.limits.maxAlienForOneUsdc} ALIEN</dd>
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
                    <Badge key={status} tone={statusPresentation(status as Order["status"]).tone}>
                      {statusPresentation(status as Order["status"]).label}:{" "}
                      {count}
                    </Badge>
                  ))
                )}
              </div>
            </section>

            <section className="admin-card" aria-labelledby="admin-treasury">
              <h2 id="admin-treasury" className="admin-card-title">
                Treasury USDC account
              </h2>
              <p className="admin-card-text">
                The USDC token account holding payout liquidity. Use the ATA of
                the Alien Solana wallet you want to own the funds.
              </p>

              {treasuryReady ? (
                <div className="admin-treasury-summary">
                  <div className="admin-treasury-row">
                    <span>USDC balance</span>
                    <strong>
                      {adminState.treasury.usdcBalance !== null
                        ? `${adminState.treasury.usdcBalance} USDC`
                        : "—"}
                    </strong>
                  </div>
                  <div className="admin-treasury-row">
                    <span>Delegate</span>
                    <strong className="mono">
                      {adminState.treasury.delegate
                        ? shortAddress(adminState.treasury.delegate, 6, 6)
                        : "Not approved"}
                    </strong>
                  </div>
                  <div className="admin-treasury-row">
                    <span>Delegated allowance</span>
                    <strong>
                      {adminState.treasury.delegatedAmount !== null
                        ? `${adminState.treasury.delegatedAmount} USDC`
                        : "—"}
                    </strong>
                  </div>
                  <div className="admin-address-line">
                    <span className="mono">
                      {shortAddress(adminState.treasury.tokenAccount ?? "", 8, 8)}
                    </span>
                    <CopyButton
                      text={adminState.treasury.tokenAccount ?? ""}
                      compact
                    />
                  </div>
                </div>
              ) : (
                <p className="admin-muted">No treasury account saved yet.</p>
              )}

              <div className="admin-form-grid">
                <label className="admin-field">
                  <span>Owner wallet (Solana)</span>
                  <input
                    className="admin-input"
                    value={ownerInput}
                    onChange={(event) => setOwnerInput(event.target.value)}
                    placeholder="Treasury owner wallet address"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
                <div className="admin-field-actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => {
                      if (address) {
                        setOwnerInput(address);
                        setLookupResult(null);
                      } else {
                        void connect();
                      }
                    }}
                  >
                    <Wallet size={15} aria-hidden="true" />
                    Use connected wallet
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void handleLookup()}
                    loading={lookupLoading}
                  >
                    Look up USDC accounts
                  </Button>
                </div>

                <label className="admin-field">
                  <span>USDC token account</span>
                  <input
                    className="admin-input"
                    value={tokenAccountInput}
                    onChange={(event) =>
                      setTokenAccountInput(event.target.value)
                    }
                    placeholder="USDC token account address"
                    spellCheck={false}
                    autoComplete="off"
                  />
                </label>
              </div>

              {lookupResult && (
                <div className="admin-lookup">
                  {lookupResult.accounts.length === 0 ? (
                    <p className="admin-muted">
                      No USDC token accounts found for this wallet.
                    </p>
                  ) : (
                    <ul className="admin-account-list">
                      {lookupResult.accounts.map((account) => (
                        <li key={account.address} className="admin-account-row">
                          <div className="admin-account-main">
                            <strong>
                              {account.amountDisplay} USDC{" "}
                              {account.isAta && (
                                <Badge tone="accent">ATA</Badge>
                              )}
                            </strong>
                            <span className="mono" title={account.address}>
                              {shortAddress(account.address, 8, 8)}
                            </span>
                            <span>
                              {account.delegate
                                ? `Delegate ${shortAddress(account.delegate, 4, 4)} · ${account.delegatedAmountDisplay} USDC approved`
                                : "No delegate approved"}
                            </span>
                          </div>
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              setOwnerInput(lookupResult.owner);
                              setTokenAccountInput(account.address);
                            }}
                          >
                            Use
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              <Button
                onClick={() => void handleSaveTreasury()}
                loading={saveTreasuryLoading}
                disabled={!adminState.rpcConfigured}
              >
                Save treasury account
              </Button>
              {!adminState.rpcConfigured && (
                <p className="admin-hint">
                  Set <code>SOLANA_RPC_URL</code> on the worker before saving or
                  verifying accounts.
                </p>
              )}
            </section>

            <section className="admin-card" aria-labelledby="admin-delegate">
              <h2 id="admin-delegate" className="admin-card-title">
                Delegate allowance
              </h2>
              <p className="admin-card-text">
                Approve the backend delegate to spend USDC from the treasury
                account. Funds stay in your account until each payout. The
                delegate pays Solana fees, so keep it funded with SOL.
              </p>

              {adminState.delegatePubkey && (
                <div className="admin-address-line">
                  <span className="mono">
                    {shortAddress(adminState.delegatePubkey, 8, 8)}
                  </span>
                  <CopyButton text={adminState.delegatePubkey} compact />
                  <a
                    className="tx-link"
                    href={solscanAccountUrl(adminState.delegatePubkey)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    Solscan
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                </div>
              )}

              <div className="admin-form-grid">
                <label className="admin-field">
                  <span>Allowance (USDC)</span>
                  <input
                    className="admin-input"
                    inputMode="decimal"
                    value={allowanceInput}
                    onChange={(event) => setAllowanceInput(event.target.value)}
                    placeholder="20"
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
                  Connect treasury owner wallet
                </Button>
              ) : !walletIsOwner ? (
                <p className="admin-hint admin-hint-warning">
                  Connected wallet {shortAddress(address ?? "", 4, 4)} is not
                  the treasury owner. Switch to{" "}
                  {adminState.treasury.owner
                    ? shortAddress(adminState.treasury.owner, 4, 4)
                    : "the owner wallet"}{" "}
                  in Alien to sign the approval.
                </p>
              ) : null}

              <div className="admin-button-row">
                <Button
                  onClick={() => void handleApproveSubmit()}
                  loading={
                    approveFlow.stage === "preparing" ||
                    approveFlow.stage === "awaiting_signature" ||
                    approveFlow.stage === "confirming"
                  }
                  disabled={
                    !treasuryReady ||
                    !adminState.rpcConfigured ||
                    !isConnected ||
                    !walletIsOwner
                  }
                >
                  <ShieldCheck size={16} aria-hidden="true" />
                  Approve delegate
                </Button>
                <Button
                  variant="secondary"
                  onClick={() => void handleRevoke()}
                  disabled={
                    !treasuryReady ||
                    !adminState.rpcConfigured ||
                    !isConnected ||
                    !walletIsOwner ||
                    approveFlow.stage === "preparing" ||
                    approveFlow.stage === "awaiting_signature" ||
                    approveFlow.stage === "confirming"
                  }
                >
                  Revoke (0 USDC)
                </Button>
              </div>

              <TxFlowStatus flow={approveFlow} />
            </section>

            <section className="admin-card" aria-labelledby="admin-sol">
              <h2 id="admin-sol" className="admin-card-title">
                Delegate SOL for fees
              </h2>
              <p className="admin-card-text">
                The delegate pays Solana network fees and rent when creating a
                recipient&apos;s USDC token account (~0.00204 SOL per new
                account). About 0.05 SOL covers dozens of payouts.
              </p>

              <dl className="admin-kv">
                <div>
                  <dt>Delegate SOL balance</dt>
                  <dd>{lamportsToSolLabel(adminState.delegateSolLamports)}</dd>
                </div>
              </dl>

              <div className="admin-form-grid">
                <label className="admin-field">
                  <span>Amount (SOL, max 0.5)</span>
                  <input
                    className="admin-input"
                    inputMode="decimal"
                    value={fundSolInput}
                    onChange={(event) => setFundSolInput(event.target.value)}
                    placeholder="0.05"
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
                  Connect wallet
                </Button>
              ) : null}

              <div className="admin-button-row">
                <Button
                  variant="secondary"
                  onClick={() => void handleFundFee()}
                  loading={
                    fundFlow.stage === "preparing" ||
                    fundFlow.stage === "awaiting_signature" ||
                    fundFlow.stage === "confirming"
                  }
                  disabled={
                    !adminState.rpcConfigured ||
                    !isConnected ||
                    !adminState.delegatePubkey
                  }
                >
                  Send SOL to delegate
                </Button>
              </div>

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
                re-sends USDC without charging the user again. Approving a late
                payment counts it against their lifetime limit if quota is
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
                            {formatUsdc(order.usdcUnits)} USDC for{" "}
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
