import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { Toaster } from "sonner";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  variable: "--font-inter",
  display: "swap",
});

const jetbrains = JetBrains_Mono({
  subsets: ["latin"],
  variable: "--font-mono",
  display: "swap",
});

export const metadata: Metadata = {
  title: "DashPredy — Automated AI Trading & Prop-Firm Protection",
  description:
    "Connect Bybit, MetaTrader 5, and TradingView to automated AI trading bots protected by an institutional Prop-Firm Drawdown Shield.",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "DashPredy",
  },
};

export const viewport: Viewport = {
  themeColor: "#090d16",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrains.variable} dark`}>
      <body className="font-sans bg-[#090d16] text-slate-100 min-h-dvh selection:bg-sky-500/30">
        {children}
        <Toaster
          theme="dark"
          position="top-right"
          toastOptions={{
            style: {
              background: "#0e1526",
              border: "1px solid #1e293b",
              color: "#f1f5f9",
            },
          }}
        />
      </body>
    </html>
  );
}
