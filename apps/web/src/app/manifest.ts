import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "DashPredy AI Trading & Prop Shield",
    short_name: "DashPredy",
    description:
      "Institutional AI Meta-Filter, Live Multi-Asset Execution, Prop-Firm Shield & TradingView Webhook Terminal",
    start_url: "/",
    display: "standalone",
    background_color: "#090d16",
    theme_color: "#090d16",
    icons: [
      {
        src: "/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
    ],
  };
}
