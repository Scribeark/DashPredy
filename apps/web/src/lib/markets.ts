export type FeedProvider = "bybit" | "deriv";

export interface MarketInstrument {
  symbol: string;
  label: string;
  assetClass: "CRYPTO" | "TRADFI";
  provider: FeedProvider;
  providerSymbol: string;
  decimals: number;
  pipMultiplier: number; // Dollar PnL per 1.0 unit per 1.0 price move
  defaultVolMin: number;
}

export const MARKETS: MarketInstrument[] = [
  {
    symbol: "BTCUSDT",
    label: "Bitcoin Perp",
    assetClass: "CRYPTO",
    provider: "bybit",
    providerSymbol: "BTCUSDT",
    decimals: 2,
    pipMultiplier: 1,
    defaultVolMin: 0.001,
  },
  {
    symbol: "ETHUSDT",
    label: "Ethereum Perp",
    assetClass: "CRYPTO",
    provider: "bybit",
    providerSymbol: "ETHUSDT",
    decimals: 2,
    pipMultiplier: 1,
    defaultVolMin: 0.01,
  },
  {
    symbol: "SOLUSDT",
    label: "Solana Perp",
    assetClass: "CRYPTO",
    provider: "bybit",
    providerSymbol: "SOLUSDT",
    decimals: 3,
    pipMultiplier: 1,
    defaultVolMin: 0.1,
  },
  {
    symbol: "XAUTUSDT",
    label: "Gold 1:1 Perp (Bybit)",
    assetClass: "TRADFI",
    provider: "bybit",
    providerSymbol: "XAUTUSDT",
    decimals: 2,
    pipMultiplier: 1,
    defaultVolMin: 0.01,
  },
  {
    symbol: "XAUUSD",
    label: "Spot Gold (Deriv Live)",
    assetClass: "TRADFI",
    provider: "deriv",
    providerSymbol: "frxXAUUSD",
    decimals: 2,
    pipMultiplier: 100, // 1 standard lot = 100 oz
    defaultVolMin: 0.01,
  },
  {
    symbol: "EURUSD",
    label: "EUR / USD (Deriv Live)",
    assetClass: "TRADFI",
    provider: "deriv",
    providerSymbol: "frxEURUSD",
    decimals: 5,
    pipMultiplier: 100000, // 1 standard lot = 100k units
    defaultVolMin: 0.01,
  },
  {
    symbol: "GBPUSD",
    label: "GBP / USD (Deriv Live)",
    assetClass: "TRADFI",
    provider: "deriv",
    providerSymbol: "frxGBPUSD",
    decimals: 5,
    pipMultiplier: 100000,
    defaultVolMin: 0.01,
  },
  {
    symbol: "NAS100",
    label: "US Tech 100 (Deriv Live)",
    assetClass: "TRADFI",
    provider: "deriv",
    providerSymbol: "OTC_NDX",
    decimals: 2,
    pipMultiplier: 1,
    defaultVolMin: 0.1,
  },
];

export function getMarket(symbol: string): MarketInstrument {
  const clean = symbol.toUpperCase().replace("/", "");
  return (
    MARKETS.find((m) => m.symbol === clean || m.providerSymbol === symbol) ||
    MARKETS[0]
  );
}

export interface CandleBar {
  time: number; // Unix seconds
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export const TIMEFRAMES = [
  { id: "1", label: "1m", bybit: "1", derivSec: 60 },
  { id: "5", label: "5m", bybit: "5", derivSec: 300 },
  { id: "15", label: "15m", bybit: "15", derivSec: 900 },
  { id: "60", label: "1h", bybit: "60", derivSec: 3600 },
  { id: "240", label: "4h", bybit: "240", derivSec: 14400 },
] as const;

export type TimeframeId = (typeof TIMEFRAMES)[number]["id"];
