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
import { formatUsd } from "@/lib/swap-math";
import { HistorySheet } from "./history-sheet";
import { OrderList } from "./order-list";
import { SwapCard } from "./swap-card";

const STEPS = [
  {
    number: "01",
    Icon: Wallet,
    title: "Pick your SOL amount",
    text: "Choose how much SOL you want (or pick a USD preset). We quote the exact ALIEN at $0.1001 per ALIEN using live SOL/USD spot pricing.",
  },
  {
    number: "02",
    Icon: ShieldCheck,
    title: "Pay ALIEN in Alien",
    text: "Approve the native Aliencoin payment inside Alien. The payment is verified by a signed webhook before any SOL moves.",
  },
  {
    number: "03",
    Icon: ArrowRight,
    title: "Receive native SOL on Solana",
    text: "The treasury's wrapped SOL is atomically unwrapped via delegate allowance and sent as native SOL to your connected Alien Solana wallet.",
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

  const refreshConfig = useCallback(async () => {
    try {
      const data = await fetchConfig();
      setConfig(data);
      setConfigError(null);
    } catch (error) {
      setConfigError(
        error instanceof ApiError
          ? error.message
          : "Couldn't refresh swap settings.",
      );
    }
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

  const maxPerSwap = config?.maxUsdPerTx ?? "1";
  const maxPerUser = config?.maxUsdPerUser ?? "1";
  const rateUsd = config?.rate.usdPerAlien ?? "0.1001";
  const solUsdDisplay = config?.rate.solUsdDisplay;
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
                  Aliencoin → Solana SOL
                </span>
                <h1 id="hero-title" className="hero-title">
                  Turn ALIEN into{" "}
                  <span className="text-gradient">Solana SOL.</span>
                </h1>
                <p className="hero-lede">
                  Sell native Aliencoin for native Solana SOL valued at $
                  {rateUsd} per ALIEN
                  {solUsdDisplay ? ` (live SOL = $${solUsdDisplay})` : ""}. SOL
                  lands in your connected Alien Solana wallet right after your
                  payment confirms.
                </p>

                <ul className="hero-points" aria-label="Highlights">
                  <li>
                    <Check size={15} aria-hidden="true" />
                    ${rateUsd} per ALIEN with live SOL/USD rate
                  </li>
                  <li>
                    <Check size={15} aria-hidden="true" />
                    Up to ${maxPerSwap} equivalent per swap
                  </li>
                  <li>
                    <Check size={15} aria-hidden="true" />
                    ${maxPerUser} lifetime limit per Alien ID
                  </li>
                </ul>

                <div className="swap-hero-note">
                  <ShieldCheck size={16} aria-hidden="true" />
                  <p>
                    Payments are signed in Alien. The treasury keeps custody in
                    wrapped SOL (wSOL) with an SPL Token delegate that unwraps
                    atomically to send native SOL.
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
                onRefreshConfig={refreshConfig}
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
                        ${formatUsd(activeMe.quota.remainingUnits)} remaining
                      </strong>{" "}
                      of ${formatUsd(activeMe.quota.limitUnits)}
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
                  Three steps from ALIEN to SOL.
                </h2>
                <p className="section-lede">
                  Swap Alien credits the exact ALIEN amount to the provider
                  address. Once the Alien payment webhook confirms the payment,
                  the worker unwraps treasury wSOL and sends native SOL to your
                  wallet automatically.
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
                  ALIEN is valued at ${rateUsd} per ALIEN and converted to SOL
                  at the live SOL/USD spot rate when you create an order. Each
                  swap is limited to ${maxPerSwap} equivalent and each Alien ID
                  has a ${maxPerUser} lifetime limit.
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
          Built for Alien on Solana mainnet. ${rateUsd} per ALIEN (live SOL/USD)
          · max ${maxPerSwap} per swap · ${maxPerUser} lifetime per Alien ID.
          Treasury:{" "}
          {config?.treasuryOwner ??
            "FtL6v99sDn627cB7GUzg5Xke7SdawmSw8ELErxKYXWBb"}
          .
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
