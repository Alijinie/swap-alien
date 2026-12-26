"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { useAlien, useBackButton, useClose } from "@alien-id/miniapps-react";
import {
  ArrowRight,
  Check,
  CircleAlert,
  History as HistoryIcon,
  Settings,
  ShieldCheck,
  Sparkles,
  Wallet,
} from "lucide-react";
import Image from "next/image";
import toast from "react-hot-toast";
import { AdminPanel } from "@/features/admin/admin-panel";
import { WalletButton } from "@/features/wallet/wallet-button";
import { WalletSheet } from "@/features/wallet/wallet-sheet";
import { useWallet } from "@/features/wallet/wallet-provider";
import {
  ApiError,
  cancelOrderRequest,
  fetchConfig,
  fetchMe,
  type MeResponse,
  type SwapConfig,
} from "@/lib/api";
import { assetPath } from "@/lib/assets";
import { publicConfig, validatePublicConfig } from "@/lib/env";
import { formatUsdc } from "@/lib/swap-math";
import { HistorySheet } from "./history-sheet";
import { OrderList } from "./order-list";
import { SwapCard } from "./swap-card";

const STEPS = [
  {
    number: "01",
    Icon: Wallet,
    title: "Pick your USDC amount",
    text: "Choose how much USDC you want. We calculate the exact ALIEN needed at the fixed 0.1001 USDC per ALIEN rate.",
  },
  {
    number: "02",
    Icon: ShieldCheck,
    title: "Pay ALIEN in Alien",
    text: "Approve the native Aliencoin payment inside Alien. The payment is verified by a signed webhook before any USDC moves.",
  },
  {
    number: "03",
    Icon: ArrowRight,
    title: "Receive USDC on Solana",
    text: "USDC is sent from the treasury to your connected Alien Solana wallet, usually confirming within seconds.",
  },
];

export function SwapApp() {
  const { authToken, isBridgeAvailable } = useAlien();
  const { address, isConnected, connect } = useWallet();
  const { close } = useClose();

  const [config, setConfig] = useState<SwapConfig | null>(null);
  const [configLoading, setConfigLoading] = useState(true);
  const [configError, setConfigError] = useState<string | null>(null);

  const [me, setMe] = useState<MeResponse | null>(null);
  const [meError, setMeError] = useState<string | null>(null);

  const [view, setView] = useState<"swap" | "admin">("swap");
  const [sheet, setSheet] = useState<"wallet" | "history" | null>(null);
  const [cancellingInvoice, setCancellingInvoice] = useState<string | null>(
    null,
  );

  const configValidation = useMemo(() => validatePublicConfig(), []);

  useEffect(() => {
    const controller = new AbortController();
    fetchConfig(controller.signal)
      .then((data) => {
        setConfig(data);
        setConfigError(null);
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        setConfigError(
          error instanceof ApiError
            ? error.message
            : "Couldn't load swap settings. Check your connection and try again.",
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) setConfigLoading(false);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!authToken) return;
    let cancelled = false;
    fetchMe(authToken)
      .then((data) => {
        if (cancelled) return;
        setMe(data);
        setMeError(null);
        setView((previous) =>
          previous === "admin" && !data.isAdmin ? "swap" : previous,
        );
      })
      .catch((error) => {
        if (cancelled) return;
        setMeError(
          error instanceof ApiError
            ? error.message
            : "Couldn't load your swap account.",
        );
      });
    return () => {
      cancelled = true;
    };
  }, [authToken]);

  const refreshMe = useCallback(async () => {
    if (!authToken) return;
    try {
      const data = await fetchMe(authToken);
      setMe(data);
      setMeError(null);
      setView((previous) =>
        previous === "admin" && !data.isAdmin ? "swap" : previous,
      );
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        setMeError(
          "Your Alien session expired. Reopen the mini app from Alien to continue.",
        );
      } else {
        setMeError(
          error instanceof Error
            ? error.message
            : "Couldn't refresh your swap account.",
        );
      }
    }
  }, [authToken]);

  const handleCancelFromList = useCallback(
    async (invoice: string) => {
      if (!authToken) return;
      setCancellingInvoice(invoice);
      try {
        await cancelOrderRequest(authToken, invoice);
        toast.success("Order cancelled.");
      } catch (error) {
        toast.error(
          error instanceof ApiError
            ? error.message
            : "Couldn't cancel the order. Please try again.",
        );
      } finally {
        setCancellingInvoice(null);
        await refreshMe();
      }
    },
    [authToken, refreshMe],
  );

  const handleRequireWallet = useCallback(() => {
    if (!isBridgeAvailable) {
      setSheet("wallet");
      return;
    }
    if (!isConnected) {
      void connect();
      return;
    }
    setSheet("wallet");
  }, [connect, isBridgeAvailable, isConnected]);

  const handleBack = () => {
    if (sheet) {
      setSheet(null);
      return;
    }
    if (view === "admin") {
      setView("swap");
      return;
    }
    close();
  };

  const { show: showBackButton, hide: hideBackButton } =
    useBackButton(handleBack);

  useEffect(() => {
    if (!isBridgeAvailable) return;
    showBackButton();
    return () => hideBackButton();
  }, [hideBackButton, isBridgeAvailable, showBackButton]);

  const activeMe = authToken ? me : null;
  const isAdmin = Boolean(activeMe?.isAdmin);
  const isAdminView = view === "admin" && isAdmin && Boolean(authToken);

  const maxPerSwap = config?.maxUsdcPerTx ?? "1";
  const maxPerUser = config?.maxUsdcPerUser ?? "1";
  const rate = config?.rate.usdcPerAlien ?? "0.1001";
  const recentOrders = activeMe ? activeMe.orders.slice(0, 4) : [];

  return (
    <>
      <a className="skip-link" href="#main-content">
        Skip to content
      </a>

      <header className="site-header">
        <div className="header-inner">
          <a
            className="brand"
            href={assetPath("")}
            aria-label="Swap Alien home"
            onClick={(event) => {
              if (isAdminView) {
                event.preventDefault();
                setView("swap");
              }
            }}
          >
            <Image
              src={assetPath("logo.svg")}
              alt=""
              width={36}
              height={36}
              priority
            />
            <span className="brand-text">
              Swap<span className="brand-accent">Alien</span>
            </span>
          </a>

          <div className="header-actions">
            {isAdmin && (
              <button
                type="button"
                className="history-trigger"
                onClick={() =>
                  setView((previous) =>
                    previous === "admin" ? "swap" : "admin",
                  )
                }
                aria-pressed={isAdminView}
              >
                <Settings size={17} aria-hidden="true" />
                <span className="history-label">
                  {isAdminView ? "Swap" : "Admin"}
                </span>
              </button>
            )}
            <button
              type="button"
              className="history-trigger"
              onClick={() => setSheet("history")}
              aria-label={`Swap history${activeMe ? `, ${activeMe.orders.length} orders` : ""}`}
            >
              <HistoryIcon size={18} aria-hidden="true" />
              <span className="history-label">History</span>
              {activeMe && activeMe.orders.length > 0 && (
                <span className="header-count">{activeMe.orders.length}</span>
              )}
            </button>
            <WalletButton onOpen={() => setSheet("wallet")} />
          </div>
        </div>
      </header>

      <main id="main-content" className="page-shell">
        {!configValidation.valid && (
          <div className="config-banner" role="alert">
            <CircleAlert size={20} aria-hidden="true" />
            <div>
              <p className="config-banner-title">Swap Alien needs configuration</p>
              <p className="config-banner-text">
                {configValidation.errors.join(" ")}
              </p>
            </div>
          </div>
        )}

        {meError && (
          <div className="inline-alert" role="alert">
            <CircleAlert size={16} aria-hidden="true" />
            <p>{meError}</p>
          </div>
        )}

        {isAdminView && authToken ? (
          <AdminPanel
            authToken={authToken}
            onBack={() => setView("swap")}
            onRefreshMe={refreshMe}
          />
        ) : (
          <>
            <section className="hero swap-hero" aria-labelledby="hero-title">
              <div className="hero-copy">
                <span className="eyebrow-pill">
                  <Sparkles size={14} aria-hidden="true" />
                  Aliencoin → Solana USDC
                </span>
                <h1 id="hero-title" className="hero-title">
                  Turn ALIEN into{" "}
                  <span className="text-gradient">Solana USDC.</span>
                </h1>
                <p className="hero-lede">
                  Sell native Aliencoin for mainnet USDC at a fixed {rate} USDC
                  per ALIEN. USDC lands in your connected Alien Solana wallet
                  right after your payment confirms.
                </p>

                <ul className="hero-points" aria-label="Highlights">
                  <li>
                    <Check size={15} aria-hidden="true" />
                    Fixed {rate} USDC per ALIEN
                  </li>
                  <li>
                    <Check size={15} aria-hidden="true" />
                    Up to {maxPerSwap} USDC per swap
                  </li>
                  <li>
                    <Check size={15} aria-hidden="true" />
                    {maxPerUser} USDC lifetime limit per Alien ID
                  </li>
                </ul>

                <div className="swap-hero-note">
                  <ShieldCheck size={16} aria-hidden="true" />
                  <p>
                    Payments are signed in Alien. USDC is paid from a treasury
                    using an SPL Token delegate, so your wallet never shares
                    keys.
                  </p>
                </div>
              </div>

              <SwapCard
                config={config}
                configLoading={configLoading}
                configError={configError}
                me={activeMe}
                authToken={authToken}
                isBridgeAvailable={isBridgeAvailable}
                isConnected={isConnected}
                walletAddress={address}
                onRequireWallet={handleRequireWallet}
                onRefreshMe={refreshMe}
              />
            </section>

            {activeMe && recentOrders.length > 0 && (
              <section
                className="workspace swap-activity"
                aria-labelledby="recent-title"
              >
                <div className="section-heading-row">
                  <div>
                    <p className="section-kicker">Activity</p>
                    <h2 id="recent-title" className="section-title">
                      Recent swaps
                    </h2>
                  </div>
                  <button
                    type="button"
                    className="refresh-btn"
                    onClick={() => setSheet("history")}
                  >
                    View all
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>
                </div>
                <div className="swap-activity-card">
                  {activeMe && (
                    <p className="swap-activity-quota">
                      Lifetime limit:{" "}
                      <strong>
                        {formatUsdc(activeMe.quota.remainingUnits)} USDC
                        remaining
                      </strong>{" "}
                      of {formatUsdc(activeMe.quota.limitUnits)} USDC
                    </p>
                  )}
                  <OrderList
                    orders={recentOrders}
                    onCancel={(invoice) => void handleCancelFromList(invoice)}
                    cancellingInvoice={cancellingInvoice}
                    compact
                  />
                </div>
              </section>
            )}

            <section className="how-section" aria-labelledby="how-title">
              <div className="how-heading">
                <p className="section-kicker">How it works</p>
                <h2 id="how-title" className="section-title">
                  Three steps from ALIEN to USDC.
                </h2>
                <p className="section-lede">
                  Swap Alien credits the exact ALIEN amount to the provider
                  address. Once the Alien payment webhook confirms the payment,
                  the worker sends USDC to your wallet automatically.
                </p>
              </div>

              <ol className="how-grid">
                {STEPS.map(({ number, Icon, title, text }) => (
                  <li className="how-card" key={number}>
                    <div className="how-card-top">
                      <span className="how-icon" aria-hidden="true">
                        <Icon size={21} strokeWidth={2} />
                      </span>
                      <span className="how-number" aria-hidden="true">
                        {number}
                      </span>
                    </div>
                    <h3 className="how-title">{title}</h3>
                    <p className="how-text">{text}</p>
                  </li>
                ))}
              </ol>

              <div className="how-note">
                <ArrowRight size={16} aria-hidden="true" />
                <p>
                  The rate is fixed at {rate} USDC per ALIEN. Each swap is
                  limited to {maxPerSwap} USDC and each Alien ID has a{" "}
                  {maxPerUser} USDC lifetime limit. Payouts are SPL Token USDC
                  on Solana mainnet.
                </p>
              </div>
            </section>
          </>
        )}
      </main>

      <footer className="site-footer">
        <div className="footer-brand">
          <span className="footer-mark" aria-hidden="true">
            A
          </span>
          <span>Swap Alien</span>
        </div>
        <p className="footer-text">
          Built for Alien on Solana mainnet. {rate} USDC per ALIEN · max{" "}
          {maxPerSwap} USDC per swap · {maxPerUser} USDC lifetime per Alien ID.
          USDC mint: {config?.usdcMint ?? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"}.
        </p>
      </footer>

      <WalletSheet open={sheet === "wallet"} onClose={() => setSheet(null)} />
      <HistorySheet
        open={sheet === "history"}
        onClose={() => setSheet(null)}
        me={activeMe}
        authToken={authToken}
        meError={meError}
        onRefresh={refreshMe}
        onCancel={(invoice) => void handleCancelFromList(invoice)}
        cancellingInvoice={cancellingInvoice}
      />

      {!isBridgeAvailable && !authToken && (
        <a
          className="swap-outside-link sr-only"
          href={publicConfig.deeplink}
          target="_blank"
          rel="noopener noreferrer"
        >
          Open Swap Alien in Alien
        </a>
      )}
    </>
  );
}
