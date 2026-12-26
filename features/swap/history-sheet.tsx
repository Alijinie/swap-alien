"use client";

import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Sheet } from "@/components/ui/sheet";
import { Spinner } from "@/components/ui/spinner";
import type { MeResponse } from "@/lib/api";
import { formatUsdc } from "@/lib/swap-math";
import { OrderList } from "./order-list";

interface HistorySheetProps {
  open: boolean;
  onClose: () => void;
  me: MeResponse | null;
  authToken: string | undefined;
  meError: string | null;
  onRefresh: () => Promise<void>;
  onCancel: (invoice: string) => void;
  cancellingInvoice: string | null;
}

export function HistorySheet({
  open,
  onClose,
  me,
  authToken,
  meError,
  onRefresh,
  onCancel,
  cancellingInvoice,
}: HistorySheetProps) {
  return (
    <Sheet
      open={open}
      onClose={onClose}
      eyebrow="Your swaps"
      title="Swap history"
      description="Every ALIEN → USDC swap made with your Alien account."
      footer={
        <div className="sheet-actions">
          <Button
            variant="secondary"
            onClick={() => void onRefresh()}
            disabled={!authToken}
          >
            <RefreshCw size={15} aria-hidden="true" />
            Refresh
          </Button>
          <Button onClick={onClose}>Done</Button>
        </div>
      }
    >
      <div className="history-content">
        {!authToken ? (
          <div className="empty-state compact">
            <h3 className="empty-title">Open in Alien to see your swaps</h3>
            <p className="empty-text">
              Swap history is tied to your Alien account.
            </p>
          </div>
        ) : meError && !me ? (
          <div className="inline-alert" role="alert">
            <p>{meError}</p>
          </div>
        ) : !me ? (
          <div className="swap-loading" role="status">
            <Spinner size={20} label="Loading swap history" />
            <p>Loading your swap history…</p>
          </div>
        ) : (
          <>
            <div className="history-quota">
              <div>
                <span className="history-quota-label">Lifetime limit</span>
                <strong>
                  {formatUsdc(me.quota.remainingUnits)} USDC remaining
                </strong>
              </div>
              <span className="history-quota-meta">
                {formatUsdc(me.quota.usedUnits)} USDC used ·{" "}
                {formatUsdc(me.quota.limitUnits)} USDC max
              </span>
            </div>

            <OrderList
              orders={me.orders}
              onCancel={onCancel}
              cancellingInvoice={cancellingInvoice}
              emptyTitle="No swaps yet"
              emptyText="Sell ALIEN for USDC from the swap screen and your orders will show up here."
            />
          </>
        )}
      </div>
    </Sheet>
  );
}
