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
  USDC_UNIT,
  alienUnitsForUsdcUnits,
  formatAlien,
  formatUsdc,
  parseDecimalToUnits,
  usdcUnitsForAlienUnits,
} from "@/lib/swap-math";
import {
  isPollingOrderStatus,
  isTerminalOrderStatus,
  solscanTxUrl,
  statusPresentation,
} from "./order-utils";

const PRESET_UNITS = [250_000n, 500_000n, 1_000_000n];

function unitsToInput(units: bigint): string {
  const whole = units / USDC_UNIT;
  const fraction = (units % USDC_UNIT)
    .toString()
    .padStart(6, "0")
    .replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : `${whole}`;
}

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
}: SwapCardProps) {
  const { pay } = usePayment();

  const [amountInput, setAmountInput] = useState("");
  const [testMode, setTestMode] = useState(false);
  const [activeOrder, setActiveOrder] = useState<Order | null>(null);
  const [starting, setStarting] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [paymentReturned, setPaymentReturned] = useState(false);
  const notifiedInvoicesRef = useRef<Set<string>>(new Set());

  const limits = useMemo(() => {
    if (!config) return null;
    const maxTx = parseDecimalToUnits(config.maxUsdcPerTx, 6) ?? 0n;
    const minPayout = parseDecimalToUnits(config.minUsdcPayout, 6) ?? 0n;
    const maxUser = parseDecimalToUnits(config.maxUsdcPerUser, 6) ?? 0n;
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
    const raw = amountInput.trim();
    if (!raw || !config || !limits) {
      return { usdcUnits: 0n, alienUnits: 0n, error: null as string | null };
    }
    const parsed = parseDecimalToUnits(raw, 6);
    if (parsed === null) {
      return {
        usdcUnits: 0n,
        alienUnits: 0n,
        error: "Enter a valid USDC amount with up to 6 decimals.",
      };
    }
    if (parsed <= 0n) {
      return {
        usdcUnits: 0n,
        alienUnits: 0n,
        error: "Enter an amount greater than 0.",
      };
    }
    if (parsed < limits.minPayout) {
      return {
        usdcUnits: 0n,
        alienUnits: 0n,
        error: `Minimum swap is ${formatUsdc(limits.minPayout)} USDC.`,
      };
    }
    if (parsed > limits.maxTx) {
      return {
        usdcUnits: 0n,
        alienUnits: 0n,
        error: `Maximum per swap is ${formatUsdc(limits.maxTx)} USDC.`,
      };
    }
    if (limits.quotaRemaining !== null && parsed > limits.quotaRemaining) {
      return {
        usdcUnits: 0n,
        alienUnits: 0n,
        error:
          limits.quotaRemaining === 0n
            ? "You've reached your lifetime swap limit."
            : `You have ${formatUsdc(limits.quotaRemaining)} USDC left on your lifetime limit.`,
      };
    }
    const alienUnits = alienUnitsForUsdcUnits(parsed);
    if (usdcUnitsForAlienUnits(alienUnits) !== parsed) {
      return {
        usdcUnits: 0n,
        alienUnits: 0n,
        error: "Unable to quote this amount. Try a slightly different amount.",
      };
    }
    return { usdcUnits: parsed, alienUnits, error: null as string | null };
  }, [amountInput, config, limits]);

  const canSubmitAmount =
    !configLoading &&
    Boolean(config?.paymentRecipient) &&
    amountInput.trim() !== "" &&
    quote.error === null &&
    quote.usdcUnits > 0n;

  const presets = useMemo(() => {
    if (!limits) return [];
    return PRESET_UNITS.filter(
      (units) => units >= limits.minPayout && units <= limits.effectiveMax,
    );
  }, [limits]);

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
              toast.success("Swap complete — USDC sent to your wallet.");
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
        usdcUnits: quote.usdcUnits.toString(),
        payoutAddress: walletAddress,
        ...(testMode ? { test: true } : {}),
      });
    } catch (error) {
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

  const submitLabel = !isConnected
    ? "Connect wallet to swap"
    : starting
      ? "Starting swap…"
      : quote.usdcUnits > 0n && !quote.error
        ? `Sell ${formatUsdc(quote.usdcUnits)} USDC`
        : "Swap ALIEN for USDC";

  return (
    <section className="swap-card" aria-labelledby="swap-card-title">
      <div className="swap-card-head">
        <div>
          <p className="swap-card-kicker">Instant swap</p>
          <h2 id="swap-card-title" className="swap-card-title">
            Sell ALIEN for USDC
          </h2>
        </div>
        <span className="swap-rate-pill">
          1 ALIEN = {config ? config.rate.usdcPerAlien : "0.1001"} USDC
        </span>
      </div>

      {configError && (
        <div className="inline-alert" role="alert">
          <CircleAlert size={16} aria-hidden="true" />
          <p>{configError}</p>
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
            <label className="swap-field-label" htmlFor="swap-usdc-amount">
              You receive
            </label>
            <div className="swap-input-row">
              <input
                id="swap-usdc-amount"
                className="swap-amount-input"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                placeholder="0.00"
                value={amountInput}
                onChange={(event) => {
                  const next = event.target.value.replace(/,/g, "");
                  setAmountInput(next);
                  setFormError(null);
                }}
                disabled={starting}
                aria-invalid={Boolean(
                  amountInput.trim() && quote.error && !formError,
                )}
              />
              <span className="swap-token-pill">
                <span className="swap-token-dot swap-token-dot-usdc">$</span>
                USDC
              </span>
            </div>
          </div>

          <div className="swap-quick-row">
            <div className="swap-presets" aria-label="Quick amounts">
              {presets.map((units) => {
                const value = unitsToInput(units);
                const active = amountInput.trim() === value;
                return (
                  <button
                    key={value}
                    type="button"
                    className={`swap-preset-btn${active ? " is-active" : ""}`}
                    onClick={() => {
                      setAmountInput(value);
                      setFormError(null);
                    }}
                    disabled={starting}
                  >
                    {formatUsdc(units)}
                  </button>
                );
              })}
            </div>
            {limits && limits.effectiveMax >= limits.minPayout && (
              <button
                type="button"
                className="swap-preset-btn swap-preset-max"
                onClick={() => {
                  setAmountInput(unitsToInput(limits.effectiveMax));
                  setFormError(null);
                }}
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

          {(formError || (amountInput.trim() !== "" && quote.error)) && (
            <p className="swap-error" role="alert">
              <CircleAlert size={14} aria-hidden="true" />
              {formError ?? quote.error}
            </p>
          )}

          {config && limits && (
            <div className="swap-limits">
              <p>
                Limits: {formatUsdc(limits.minPayout)} –{" "}
                {formatUsdc(limits.maxTx)} USDC per swap
                {me
                  ? ` · ${formatUsdc(me.quota.remainingUnits)} USDC left on your ${formatUsdc(limits.maxUser)} USDC lifetime limit`
                  : ` · ${formatUsdc(limits.maxUser)} USDC lifetime limit per Alien user`}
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
                or USDC moves.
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
              You approve the ALIEN payment inside Alien. USDC is sent to your
              connected Alien Solana wallet right after payment confirms.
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
  const steps = ["Send ALIEN", "Payment confirmed", "USDC payout", "Complete"];

  const waitingForWebhook =
    isPending && paymentReturned && order.status === "pending";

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
            {formatUsdc(order.usdcUnits)} USDC
          </dd>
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
          Test order: no real ALIEN payment or USDC payout is made.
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
