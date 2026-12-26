"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { usePayment } from "@alien-id/miniapps-react";
import {
  ArrowDown,
  Check,
  CheckCircle2,
  CircleAlert,
  Clock3,
  ExternalLink,
  FlaskConical,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import toast from "react-hot-toast";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  ApiError,
  cancelOrderRequest,
  createOrderRequest,
  fetchOrder,
  type MeResponse,
  type Order,
  type SwapConfig,
} from "@/lib/api";
import { publicConfig } from "@/lib/env";
import { shortAddress } from "@/lib/format";
import {
  alienUnitsForUsdUnits,
  formatAlien,
  formatSolInput,
  formatSolUnits,
  formatUsd,
  parseDecimalToUnits,
  solLamportsForUsdUnits,
  usdUnitsForSolLamports,
} from "@/lib/swap-math";
import {
  isPollingOrderStatus,
  isTerminalOrderStatus,
  solscanTxUrl,
  statusPresentation,
} from "./order-utils";

const PRESET_USD_UNITS = [250_000n, 500_000n, 1_000_000n];

interface SwapCardProps {
  config: SwapConfig | null;
  configLoading: boolean;
  configError: string | null;
  me: MeResponse | null;
  authToken: string | undefined;
  isBridgeAvailable: boolean;
  isConnected: boolean;
  walletAddress: string | null;
  onRequireWallet: () => void;
  onRefreshMe: () => Promise<void>;
  onRefreshConfig: () => Promise<void>;
}

export function SwapCard({
  config,
  configLoading,
  configError,
  me,
  authToken,
  isBridgeAvailable,
  isConnected,
  walletAddress,
  onRequireWallet,
  onRefreshMe,
  onRefreshConfig,
}: SwapCardProps) {
  const { pay } = usePayment();

  const [amountInput, setAmountInput] = useState("");
  const [selectedUsdPreset, setSelectedUsdPreset] = useState<bigint | null>(null);
  const [testMode, setTestMode] = useState(false);
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [paymentReturned, setPaymentReturned] = useState(false);
  const notifiedInvoicesRef = useRef<Set<string>>(new Set());

  const solUsdMicros = useMemo(() => {
    const raw = config?.rate.solUsdMicros;
    if (!raw) return null;
    try {
      const value = BigInt(raw);
      return value > 0n ? value : null;
    } catch {
      return null;
    }
  }, [config]);

  const limits = useMemo(() => {
    if (!config) return null;
    const maxTx = parseDecimalToUnits(config.maxUsdPerTx, 6) ?? 0n;
    const minPayout = parseDecimalToUnits(config.minUsdPayout, 6) ?? 0n;
    const maxUser = parseDecimalToUnits(config.maxUsdPerUser, 6) ?? 0n;
    const quotaRemaining = me ? BigInt(me.quota.remainingUnits) : null;
    const effectiveMax =
      quotaRemaining === null
        ? maxTx
        : quotaRemaining < maxTx
          ? quotaRemaining
          : maxTx;
    return { maxTx, minPayout, maxUser, quotaRemaining, effectiveMax };
  }, [config, me]);

  const quote = useMemo(() => {
    if (!config || !limits || !solUsdMicros) {
      return {
        usdUnits: 0n,
        solLamports: 0n,
        alienUnits: 0n,
        error: null as string | null,
      };
    }

    let usdUnits = 0n;
    let solLamports = 0n;

    if (selectedUsdPreset !== null) {
      usdUnits = selectedUsdPreset;
      if (usdUnits <= 0n) {
        return {
          usdUnits: 0n,
          solLamports: 0n,
          alienUnits: 0n,
          error: "Enter an amount greater than 0.",
        };
      }
      solLamports = solLamportsForUsdUnits(usdUnits, solUsdMicros);
    } else {
      const raw = amountInput.trim();
      if (!raw) {
        return {
          usdUnits: 0n,
          solLamports: 0n,
          alienUnits: 0n,
          error: null as string | null,
        };
      }
      const parsed = parseDecimalToUnits(raw, 9);
      if (parsed === null) {
        return {
          usdUnits: 0n,
          solLamports: 0n,
          alienUnits: 0n,
          error: "Enter a valid SOL amount with up to 9 decimals.",
        };
      }
      if (parsed <= 0n) {
        return {
          usdUnits: 0n,
          solLamports: 0n,
          alienUnits: 0n,
          error: "Enter an amount greater than 0.",
        };
      }
      solLamports = parsed;
      usdUnits = usdUnitsForSolLamports(solLamports, solUsdMicros);
    }

    if (usdUnits < limits.minPayout) {
      const minSol = solLamportsForUsdUnits(limits.minPayout, solUsdMicros);
      return {
        usdUnits: 0n,
        solLamports: 0n,
        alienUnits: 0n,
        error: `Minimum swap is $${formatUsd(limits.minPayout)} (≈${formatSolUnits(minSol)} SOL).`,
      };
    }
    if (usdUnits > limits.maxTx) {
      const maxSol = solLamportsForUsdUnits(limits.maxTx, solUsdMicros);
      return {
        usdUnits: 0n,
        solLamports: 0n,
        alienUnits: 0n,
        error: `Maximum per swap is $${formatUsd(limits.maxTx)} (≈${formatSolUnits(maxSol)} SOL).`,
      };
    }
    if (limits.quotaRemaining !== null && usdUnits > limits.quotaRemaining) {
      return {
        usdUnits: 0n,
        solLamports: 0n,
        alienUnits: 0n,
        error:
          limits.quotaRemaining === 0n
            ? "You've reached your lifetime swap limit."
            : `You have $${formatUsd(limits.quotaRemaining)} left on your lifetime limit.`,
      };
    }
    if (solLamports <= 0n) {
      return {
        usdUnits: 0n,
        solLamports: 0n,
        alienUnits: 0n,
        error: "Amount is too small to quote.",
      };
    }

    const alienUnits = alienUnitsForUsdUnits(usdUnits);
    return { usdUnits, solLamports, alienUnits, error: null as string | null };
  }, [amountInput, config, limits, selectedUsdPreset, solUsdMicros]);

  const canSubmitAmount =
    !configLoading &&
    Boolean(config?.paymentRecipient) &&
    Boolean(solUsdMicros) &&
    (selectedUsdPreset !== null || amountInput.trim() !== "") &&
    quote.error === null &&
    quote.solLamports > 0n;

  const presets = useMemo(() => {
    if (!limits || !solUsdMicros) return [];
    return PRESET_USD_UNITS.filter(
      (units) => units >= limits.minPayout && units <= limits.effectiveMax,
    );
  }, [limits, solUsdMicros]);

  const activeInvoice = activeOrder?.invoice ?? null;
  const activeStatus = activeOrder?.status ?? null;

  useEffect(() => {
    if (
      !activeInvoice ||
      !activeStatus ||
      !authToken ||
      !isPollingOrderStatus(activeStatus)
    ) {
      return;
    }

    let stopped = false;
    const poll = async () => {
      try {
        const { order } = await fetchOrder(authToken, activeInvoice);
        if (stopped) return;
        setActiveOrder((previous) =>
          previous && previous.invoice === order.invoice ? order : previous,
        );
        if (isTerminalOrderStatus(order.status)) {
          if (!notifiedInvoicesRef.current.has(order.invoice)) {
            notifiedInvoicesRef.current.add(order.invoice);
            if (order.status === "completed") {
              toast.success("Swap complete — SOL sent to your wallet.");
            } else if (
              order.status === "payment_failed" ||
              order.status === "payout_failed" ||
              order.status === "late_payment"
            ) {
              toast.error(
                order.failureReason ||
                  statusPresentation(order.status).description,
              );
            }
            void onRefreshMe();
          }
        }
      } catch {
        // Transient polling failure; the next interval retries.
      }
    };

    void poll();
    const intervalId = window.setInterval(() => void poll(), 2_000);
    return () => {
      stopped = true;
      window.clearInterval(intervalId);
    };
  }, [activeInvoice, activeStatus, authToken, onRefreshMe]);

  const cancelInvoice = useCallback(
    async (invoice: string, silent: boolean) => {
      if (!authToken) return;
      setCancelling(true);
      try {
        const { order } = await cancelOrderRequest(authToken, invoice);
        setActiveOrder((previous) =>
          previous && previous.invoice === order.invoice ? order : previous,
        );
        if (!silent) toast.success("Order cancelled.");
        void onRefreshMe();
      } catch (error) {
        try {
          const { order } = await fetchOrder(authToken, invoice);
          setActiveOrder((previous) =>
            previous && previous.invoice === order.invoice ? order : previous,
          );
        } catch {
          // Ignore secondary refresh failure.
        }
        if (!silent) {
          const message =
            error instanceof ApiError
              ? error.message
              : "Couldn't cancel the order. Please try again.";
          toast.error(message);
        }
        void onRefreshMe();
      } finally {
        setCancelling(false);
      }
    },
    [authToken, onRefreshMe],
  );

  const handleSubmit = async () => {
    if (!config || !limits || starting) return;
    if (!config.paymentRecipient) {
      toast.error("Swap is not configured yet. Check back soon.");
      return;
    }
    if (!solUsdMicros) {
      toast.error("Live SOL price is temporarily unavailable.");
      void onRefreshConfig();
      return;
    }
    if (!authToken) {
      toast.error("Open Swap Alien inside the Alien app to get started.");
      return;
    }
    if (!isConnected || !walletAddress) {
      onRequireWallet();
      return;
    }
    if (!canSubmitAmount) {
      if (quote.error) toast.error(quote.error);
      return;
    }

    setFormError(null);
    setPaymentReturned(false);
    setStarting(true);

    let created;
    try {
      created = await createOrderRequest(authToken, {
        ...(selectedUsdPreset !== null
          ? { usdUnits: selectedUsdPreset.toString() }
          : { solLamports: quote.solLamports.toString() }),
        quotedSolUsdMicros: solUsdMicros.toString(),
        payoutAddress: walletAddress,
        ...(testMode ? { test: true } : {}),
      });
    } catch (error) {
      const payload =
        error instanceof ApiError &&
        error.payload &&
        typeof error.payload === "object"
          ? (error.payload as Record<string, unknown>)
          : null;
      if (payload?.code === "price_moved") {
        void onRefreshConfig();
      }
      const message =
        error instanceof ApiError
          ? error.message
          : "Couldn't create the swap order. Please try again.";
      setFormError(message);
      toast.error(message);
      setStarting(false);
      void onRefreshMe();
      return;
    }

    const { order, payment } = created;
    setActiveOrder(order);
    void onRefreshMe();

    try {
      const result = await pay({
        recipient: payment.recipient,
        amount: payment.amount,
        token: "ALIEN",
        network: "alien",
        invoice: order.invoice,
        ...(testMode ? { test: "paid" as const } : {}),
      });

      if (result.status === "paid") {
        setPaymentReturned(true);
        toast.success(
          testMode
            ? "Test payment approved."
            : "Payment sent — confirming on-chain…",
        );
        void onRefreshMe();
      } else if (result.status === "cancelled") {
        await cancelInvoice(order.invoice, true);
        toast("Payment cancelled.");
      } else {
        await cancelInvoice(order.invoice, true);
        const message =
          result.errorCode === "insufficient_balance"
            ? "Not enough ALIEN in your wallet for this swap."
            : result.errorCode === "network_error"
              ? "Alien had a network issue sending the payment."
              : "Alien couldn't complete the payment.";
        setFormError(message);
        toast.error(message);
      }
    } catch (error) {
      await cancelInvoice(order.invoice, true);
      const message =
        error instanceof Error
          ? error.message
          : "Couldn't open the Alien payment sheet.";
      setFormError(message);
      toast.error(message);
    } finally {
      setStarting(false);
    }
  };

  const resetOrder = () => {
    setActiveOrder(null);
    setPaymentReturned(false);
    setFormError(null);
    setStarting(false);
  };

  const selectUsdPreset = (units: bigint) => {
    setSelectedUsdPreset(units);
    if (solUsdMicros) {
      setAmountInput(formatSolInput(solLamportsForUsdUnits(units, solUsdMicros)));
    }
    setFormError(null);
  };

  const displaySolValue =
    selectedUsdPreset !== null && solUsdMicros
      ? formatSolInput(solLamportsForUsdUnits(selectedUsdPreset, solUsdMicros))
      : amountInput;

  const submitLabel = !isConnected
    ? "Connect wallet to swap"
    : starting
      ? "Starting swap…"
      : quote.solLamports > 0n && !quote.error
        ? `Get ${formatSolUnits(quote.solLamports)} SOL`
        : "Swap ALIEN for SOL";

  return (
    <section className="swap-card" aria-labelledby="swap-card-title">
      <div className="swap-card-head">
        <div>
          <p className="swap-card-kicker">Instant swap</p>
          <h2 id="swap-card-title" className="swap-card-title">
            Sell ALIEN for SOL
          </h2>
        </div>
        <span className="swap-rate-pill">
          {config?.rate.solPerAlien
            ? `1 ALIEN ≈ ${config.rate.solPerAlien.slice(0, 8)} SOL`
            : `1 ALIEN = $${config?.rate.usdPerAlien ?? "0.1001"}`}
        </span>
      </div>

      {configError && (
        <div className="inline-alert" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <p>{configError}</p>
        </div>
      )}

      {config?.priceError && (
        <div className="inline-alert" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <p>{config.priceError}</p>
        </div>
      )}

      {activeOrder ? (
        <SwapOrderPanel
          order={activeOrder}
          paymentReturned={paymentReturned}
          cancelling={cancelling}
          onCancel={() => void cancelInvoice(activeOrder.invoice, false)}
          onReset={resetOrder}
        />
      ) : configLoading && !config ? (
        <div className="swap-loading" role="status">
          <Spinner size={22} label="Loading swap settings" />
          <p>Loading swap settings…</p>
        </div>
      ) : (
        <>
          {config && !config.paymentRecipient && (
            <div className="inline-alert" role="alert">
              <CircleAlert size={16} aria-hidden="true" />
              <p>
                Swap isn&apos;t configured yet. The provider address is missing.
              </p>
            </div>
          )}

          <div className="swap-amount-field">
            <label className="swap-field-label" htmlFor="swap-sol-amount">
              You receive
            </label>
            <div className="swap-input-row">
              <input
                id="swap-sol-amount"
                className="swap-amount-input"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                placeholder="0.00"
                value={displaySolValue}
                onChange={(event) => {
                  const next = event.target.value.replace(/,/g, "");
                  setSelectedUsdPreset(null);
                  setAmountInput(next);
                  setFormError(null);
                }}
                disabled={starting || !solUsdMicros}
                aria-invalid={Boolean(
                  displaySolValue.trim() && quote.error && !formError,
                )}
              />
              <span className="swap-token-pill">
                <span className="swap-token-dot swap-token-dot-sol">◎</span>
                SOL
              </span>
            </div>
          </div>

          <div className="swap-quick-row">
            <div className="swap-presets" aria-label="Quick amounts">
              {presets.map((units) => {
                const active = selectedUsdPreset === units;
                return (
                  <button
                    key={units.toString()}
                    type="button"
                    className={`swap-preset-btn${active ? " is-active" : ""}`}
                    onClick={() => selectUsdPreset(units)}
                    disabled={starting || !solUsdMicros}
                  >
                    ${formatUsd(units)}
                  </button>
                );
              })}
            </div>
            {limits && solUsdMicros && limits.effectiveMax >= limits.minPayout && (
              <button
                type="button"
                className={`swap-preset-btn swap-preset-max${selectedUsdPreset === limits.effectiveMax ? " is-active" : ""}`}
                onClick={() => selectUsdPreset(limits.effectiveMax)}
                disabled={starting}
              >
                Max
              </button>
            )}
          </div>

          <div className="swap-convert-mark" aria-hidden="true">
            <ArrowDown size={16} strokeWidth={2.4} />
          </div>

          <div className="swap-amount-field swap-amount-field-out">
            <span className="swap-field-label">You sell</span>
            <div className="swap-output-row">
              <span className="swap-output-value">
                {quote.alienUnits > 0n ? formatAlien(quote.alienUnits) : "0"}
              </span>
              <span className="swap-token-pill">
                <span className="swap-token-dot swap-token-dot-alien">A</span>
                ALIEN
              </span>
            </div>
          </div>

          {(formError ||
            ((selectedUsdPreset !== null || amountInput.trim() !== "") &&
              quote.error)) && (
            <p className="swap-error" role="alert">
              <CircleAlert size={14} aria-hidden="true" />
              {formError ?? quote.error}
            </p>
          )}

          {config && limits && (
            <div className="swap-limits">
              <p>
                {quote.usdUnits > 0n
                  ? `≈ $${formatUsd(quote.usdUnits)} USD · `
                  : ""}
                {config.rate.solUsdDisplay
                  ? `SOL = $${config.rate.solUsdDisplay}`
                  : "Fetching live SOL price…"}
                {" · "}Limits: ${formatUsd(limits.minPayout)} – $
                {formatUsd(limits.maxTx)} per swap
                {me
                  ? ` · $${formatUsd(me.quota.remainingUnits)} left on your $${formatUsd(limits.maxUser)} lifetime limit`
                  : ` · $${formatUsd(limits.maxUser)} lifetime limit per Alien user`}
              </p>
              {me && limits.quotaRemaining === 0n && (
                <p className="swap-limit-reached">
                  You&apos;ve used your lifetime swap limit.
                </p>
              )}
            </div>
          )}

          {config?.testModeEnabled && (
            <label className="swap-test-toggle">
              <input
                type="checkbox"
                className="checkbox"
                checked={testMode}
                onChange={(event) => setTestMode(event.target.checked)}
                disabled={starting}
              />
              <span>
                <strong>Test order</strong> — simulate payment, no real ALIEN
                or SOL moves.
              </span>
            </label>
          )}

          <Button
            fullWidth
            size="lg"
            className="swap-submit"
            onClick={() => void handleSubmit()}
            loading={starting}
            disabled={!canSubmitAmount}
          >
            {!isConnected ? (
              <>
                <Wallet size={17} aria-hidden="true" />
                {submitLabel}
              </>
            ) : starting ? (
              submitLabel
            ) : (
              <>
                <ShieldCheck size={17} aria-hidden="true" />
                {submitLabel}
              </>
            )}
          </Button>

          {!isBridgeAvailable ? (
            <p className="swap-footnote">
              Open this mini app inside Alien to connect your wallet and pay.{" "}
              <a
                className="text-btn"
                href={publicConfig.deeplink}
                target="_blank"
                rel="noopener noreferrer"
              >
                Open in Alien
                <ExternalLink size={12} aria-hidden="true" />
              </a>
            </p>
          ) : (
            <p className="swap-footnote">
              You approve the ALIEN payment inside Alien. Native SOL is sent to
              your connected Alien Solana wallet right after payment confirms.
              Brand-new empty wallets need ≥0.000891 SOL for Solana rent
              exemption.
            </p>
          )}
        </>
      )}
    </section>
  );
}

function SwapOrderPanel({
  order,
  paymentReturned,
  cancelling,
  onCancel,
  onReset,
}: {
  order: Order;
  paymentReturned: boolean;
  cancelling: boolean;
  onCancel: () => void;
  onReset: () => void;
}) {
  const presentation = statusPresentation(order.status);
  const isCompleted = order.status === "completed";
  const isFailed =
    order.status === "payment_failed" ||
    order.status === "payout_failed" ||
    order.status === "late_payment";
  const isNeutralEnd = order.status === "cancelled" || order.status === "expired";
  const isPending = order.status === "pending";
  const isInProgress =
    order.status === "paid" || order.status === "payout_submitted";
  const terminal = isTerminalOrderStatus(order.status);

  const doneCount = isCompleted ? 4 : isInProgress ? 2 : 0;
  const activeStep = isCompleted ? -1 : isInProgress ? 2 : isPending ? 0 : -1;
  const steps = ["Send ALIEN", "Payment confirmed", "SOL payout", "Complete"];

  const waitingForWebhook =
    isPending && paymentReturned && order.status === "pending";

  const hasSolAmount = order.solLamports && BigInt(order.solLamports) > 0n;

  return (
    <div className="swap-order">
      <div
        className={`swap-order-result ${
          isCompleted
            ? "is-success"
            : isFailed
              ? "is-danger"
              : isNeutralEnd
                ? "is-neutral"
                : "is-active"
        }`}
      >
        <span className="swap-order-result-icon" aria-hidden="true">
          {isCompleted ? (
            <CheckCircle2 size={24} />
          ) : isFailed ? (
            <CircleAlert size={24} />
          ) : isNeutralEnd ? (
            <Clock3 size={24} />
          ) : (
            <Spinner size={22} />
          )}
        </span>
        <div className="swap-order-result-copy">
          <p className="swap-order-result-label">
            {order.isTest ? "Test swap" : "Swap"}
          </p>
          <h3 className="swap-order-result-title">{presentation.label}</h3>
          <p className="swap-order-result-text">
            {waitingForWebhook
              ? "Payment sent — waiting for on-chain confirmation. This usually takes a few seconds."
              : presentation.description}
          </p>
        </div>
      </div>

      {!terminal && (
        <ol className="swap-steps" aria-label="Swap progress">
          {steps.map((step, index) => {
            const state =
              index < doneCount
                ? "is-done"
                : index === activeStep
                  ? "is-active"
                  : "is-todo";
            return (
              <li key={step} className={`swap-step ${state}`}>
                <span className="swap-step-dot" aria-hidden="true">
                  {index < doneCount ? (
                    <Check size={12} strokeWidth={3} />
                  ) : index === activeStep ? (
                    <Spinner size={12} />
                  ) : (
                    index + 1
                  )}
                </span>
                <span className="swap-step-label">{step}</span>
              </li>
            );
          })}
        </ol>
      )}

      <dl className="swap-order-details">
        <div>
          <dt>You sell</dt>
          <dd>{formatAlien(order.alienUnits)} ALIEN</dd>
        </div>
        <div>
          <dt>You receive</dt>
          <dd className="amount-positive">
            {hasSolAmount
              ? `${formatSolUnits(order.solLamports)} SOL`
              : `$${formatUsd(order.usdUnits)}`}
          </dd>
        </div>
        <div>
          <dt>USD value</dt>
          <dd>${formatUsd(order.usdUnits)}</dd>
        </div>
        <div>
          <dt>Payout wallet</dt>
          <dd className="mono" title={order.payoutAddress}>
            {shortAddress(order.payoutAddress, 6, 6)}
          </dd>
        </div>
        <div>
          <dt>Order</dt>
          <dd className="mono" title={order.invoice}>
            {shortAddress(order.invoice, 8, 4)}
          </dd>
        </div>
      </dl>

      {order.isTest && (
        <p className="swap-test-note">
          <FlaskConical size={14} aria-hidden="true" />
          Test order: no real ALIEN payment or SOL payout is made.
        </p>
      )}

      {(order.status === "payout_failed" ||
        order.status === "payment_failed" ||
        order.status === "late_payment") &&
        order.failureReason && (
          <p className="swap-failure-reason">{order.failureReason}</p>
        )}

      {order.status === "payout_failed" && (
        <p className="swap-footnote">
          Keep this order ID. An admin can retry the payout from the admin
          panel without charging you again.
        </p>
      )}

      <div className="swap-order-actions">
        {isPending && (
          <Button
            variant="secondary"
            onClick={onCancel}
            loading={cancelling}
            fullWidth
          >
            Cancel order
          </Button>
        )}

        {isCompleted && order.payoutTx && (
          <a
            className="btn btn-secondary btn-md btn-full"
            href={solscanTxUrl(order.payoutTx)}
            target="_blank"
            rel="noopener noreferrer"
          >
            View payout on Solscan
            <ExternalLink size={15} aria-hidden="true" />
          </a>
        )}

        {terminal && (
          <Button
            variant={isCompleted ? "primary" : "secondary"}
            onClick={onReset}
            fullWidth
          >
            <RefreshCw size={15} aria-hidden="true" />
            {isCompleted ? "Swap again" : "Start a new swap"}
          </Button>
        )}

        {isInProgress && (
          <p className="swap-footnote swap-footnote-center">
            Payouts finish automatically — you can safely close this screen.
          </p>
        )}
      </div>
    </div>
  );
}
