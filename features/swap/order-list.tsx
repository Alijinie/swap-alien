"use client";

import { ExternalLink, FlaskConical } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import type { Order } from "@/lib/api";
import { formatDateTime, shortAddress } from "@/lib/format";
import { formatAlien, formatSolUnits, formatUsd } from "@/lib/swap-math";
import {
  orderHasPayout,
  solscanTxUrl,
  statusPresentation,
} from "./order-utils";

interface OrderListProps {
  orders: Order[];
  emptyTitle?: string;
  emptyText?: string;
  onCancel?: (invoice: string) => void;
  cancellingInvoice?: string | null;
  compact?: boolean;
}

function orderPayoutLabel(order: Order): string {
  if (order.solLamports && BigInt(order.solLamports) > 0n) {
    return `${formatSolUnits(order.solLamports)} SOL`;
  }
  return `$${formatUsd(order.usdUnits)} (legacy)`;
}

export function OrderList({
  orders,
  emptyTitle = "No swaps yet",
  emptyText = "Your swaps will appear here once you sell ALIEN for SOL.",
  onCancel,
  cancellingInvoice = null,
  compact = false,
}: OrderListProps) {
  if (orders.length === 0) {
    return (
      <div className="empty-state compact">
        <h3 className="empty-title">{emptyTitle}</h3>
        <p className="empty-text">{emptyText}</p>
      </div>
    );
  }

  return (
    <ul className="order-list">
      {orders.map((order) => {
        const status = statusPresentation(order.status);
        const canCancel = order.status === "pending" && Boolean(onCancel);
        return (
          <li className="order-item" key={order.invoice}>
            <div className="order-item-top">
              <div className="order-item-main">
                <p className="order-item-amounts">
                  <strong>{orderPayoutLabel(order)}</strong>
                  <span>
                    for {formatAlien(order.alienUnits)} ALIEN (≈$
                    {formatUsd(order.usdUnits)})
                  </span>
                </p>
                <p className="order-item-meta">
                  {formatDateTime(order.createdAt)} · Payout to{" "}
                  <span className="mono">{shortAddress(order.payoutAddress)}</span>
                </p>
              </div>
              <div className="order-item-badges">
                {order.isTest && (
                  <Badge tone="accent">
                    <FlaskConical size={11} aria-hidden="true" />
                    Test
                  </Badge>
                )}
                <Badge tone={status.tone}>{status.label}</Badge>
              </div>
            </div>

            {!compact &&
              (order.status === "payout_failed" ||
                order.status === "late_payment" ||
                order.status === "payment_failed") && (
                <p className="order-item-note">{status.description}</p>
              )}

            {(orderHasPayout(order) || canCancel) && (
              <div className="order-item-actions">
                {orderHasPayout(order) && order.payoutTx && (
                  <a
                    className="tx-link"
                    href={solscanTxUrl(order.payoutTx)}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View payout on Solscan
                    <ExternalLink size={12} aria-hidden="true" />
                  </a>
                )}
                {canCancel && onCancel && (
                  <button
                    type="button"
                    className="text-btn text-btn-danger"
                    onClick={() => onCancel(order.invoice)}
                    disabled={cancellingInvoice === order.invoice}
                  >
                    {cancellingInvoice === order.invoice
                      ? "Cancelling…"
                      : "Cancel order"}
                  </button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
