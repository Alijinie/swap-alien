import type { Order, OrderStatus } from "@/lib/api";

export type BadgeTone =
  | "neutral"
  | "success"
  | "warning"
  | "danger"
  | "accent"
  | "info";

export function statusPresentation(status: OrderStatus): {
  label: string;
  tone: BadgeTone;
  description: string;
} {
  switch (status) {
    case "pending":
      return {
        label: "Awaiting payment",
        tone: "warning",
        description:
          "Complete the ALIEN payment in Alien. The order expires automatically if you don't pay in time.",
      };
    case "paid":
      return {
        label: "Payment confirmed",
        tone: "info",
        description:
          "Your ALIEN payment is confirmed. We're sending your USDC payout now.",
      };
    case "payout_submitted":
      return {
        label: "Sending USDC",
        tone: "info",
        description:
          "Your USDC payout is on Solana and waiting for confirmation.",
      };
    case "completed":
      return {
        label: "Completed",
        tone: "success",
        description: "USDC has been sent to your Alien Solana wallet.",
      };
    case "cancelled":
      return {
        label: "Cancelled",
        tone: "neutral",
        description: "You cancelled this order. No payment was taken.",
      };
    case "expired":
      return {
        label: "Expired",
        tone: "neutral",
        description:
          "The payment window expired before payment arrived. Start a new swap if you'd still like to sell.",
      };
    case "payment_failed":
      return {
        label: "Payment failed",
        tone: "danger",
        description:
          "The ALIEN payment failed on-chain, so no USDC payout was made.",
      };
    case "payout_failed":
      return {
        label: "Payout delayed",
        tone: "danger",
        description:
          "Your payment was received, but the automatic USDC payout failed. An admin can retry the payout; you will not be asked to pay again.",
      };
    case "late_payment":
      return {
        label: "Late payment",
        tone: "danger",
        description:
          "Your payment arrived after the order expired. An admin will review it and either send your USDC or refund it.",
      };
    default:
      return {
        label: "Unknown",
        tone: "neutral",
        description: "",
      };
  }
}

export function isTerminalOrderStatus(status: OrderStatus): boolean {
  return (
    status === "completed" ||
    status === "cancelled" ||
    status === "expired" ||
    status === "payment_failed" ||
    status === "payout_failed" ||
    status === "late_payment"
  );
}

export function isPollingOrderStatus(status: OrderStatus): boolean {
  return (
    status === "pending" ||
    status === "paid" ||
    status === "payout_submitted"
  );
}

export function solscanTxUrl(signature: string): string {
  return `https://solscan.io/tx/${encodeURIComponent(signature)}`;
}

export function solscanAccountUrl(address: string): string {
  return `https://solscan.io/account/${encodeURIComponent(address)}`;
}

export function orderHasPayout(order: Order): boolean {
  return Boolean(order.payoutTx && order.status === "completed");
}
