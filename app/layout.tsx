import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { assetPath } from "@/lib/assets";
import { Providers } from "./providers";
import "./globals.css";

const title = "Swap Alien — Turn ALIEN into Solana SOL";
const description =
  "Sell native Aliencoin for native Solana SOL valued at $0.1001 per ALIEN using live SOL/USD spot pricing. SOL is paid automatically to your Alien Solana wallet after your payment confirms.";

export const metadata: Metadata = {
  title,
  description,
  applicationName: "Swap Alien",
  icons: {
    icon: [{ url: assetPath("logo.svg"), type: "image/svg+xml" }],
  },
  openGraph: {
    title,
    description,
    type: "website",
    siteName: "Swap Alien",
  },
  twitter: {
    card: "summary",
    title,
    description,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  colorScheme: "light dark",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f3f6f1" },
    { media: "(prefers-color-scheme: dark)", color: "#07100c" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
