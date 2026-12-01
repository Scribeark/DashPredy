import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "DashPredy — Automated AI Trading & Prop-Firm Protection",
    short_name: "DashPredy",
    description:
      "Connect Bybit, MetaTrader 5, and TradingView to automated AI trading bots protected by a Prop-Firm Risk Shield.",
    start_url: "/",
    display: "standalone",
    background_color: "#f4f6fb",
    theme_color: "#2563eb",
    icons: [
      {
        src: "/dashpredy-logo-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/dashpredy-logo.png",
        sizes: "1024x1024",
        type: "image/png",
      },
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
    ],
  };
}
