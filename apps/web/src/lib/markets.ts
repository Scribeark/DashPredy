export type FeedProvider = "bybit" | "deriv";

export interface MarketInstrument {
  symbol: string;
  label: string;
  assetClass: "CRYPTO" | "TRADFI";
  provider: FeedProvider;
  providerSymbol: string;
  decimals: number;
  pipMultiplier: number;
  defaultVolMin: number;
}

export const MARKETS: MarketInstrument[] = [
  { symbol: "BTCUSDT", label: "Bitcoin Perp", assetClass: "CRYPTO", provider: "bybit", providerSymbol: "BTCUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.001 },
  { symbol: "ETHUSDT", label: "Ethereum Perp", assetClass: "CRYPTO", provider: "bybit", providerSymbol: "ETHUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.01 },
  { symbol: "SOLUSDT", label: "Solana Perp", assetClass: "CRYPTO", provider: "bybit", providerSymbol: "SOLUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "BNBUSDT", label: "BNB Perp", assetClass: "CRYPTO", provider: "bybit", providerSymbol: "BNBUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.01 },
  { symbol: "XRPUSDT", label: "XRP Perp", assetClass: "CRYPTO", provider: "bybit", providerSymbol: "XRPUSDT", decimals: 4, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "XAUTUSDT", label: "Gold 1:1 Perp (Bybit)", assetClass: "TRADFI", provider: "bybit", providerSymbol: "XAUTUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.01 },
  { symbol: "XAUUSD", label: "Spot Gold (MT5 / FX)", assetClass: "TRADFI", provider: "deriv", providerSymbol: "frxXAUUSD", decimals: 2, pipMultiplier: 100, defaultVolMin: 0.01 },
  { symbol: "EURUSD", label: "EUR / USD", assetClass: "TRADFI", provider: "deriv", providerSymbol: "frxEURUSD", decimals: 5, pipMultiplier: 100000, defaultVolMin: 0.01 },
  { symbol: "GBPUSD", label: "GBP / USD", assetClass: "TRADFI", provider: "deriv", providerSymbol: "frxGBPUSD", decimals: 5, pipMultiplier: 100000, defaultVolMin: 0.01 },
  { symbol: "NAS100", label: "US Tech 100 (NAS100)", assetClass: "TRADFI", provider: "deriv", providerSymbol: "OTC_NDX", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.1 },
];

export const STRATEGY_CATALOG = [
  { id: "vol_squeeze_breakout", name: "Volatility Squeeze Breakout", category: "Breakout" },
  { id: "trend_pullback", name: "EMA20 Trend Pullback", category: "Trend" },
  { id: "smc_sweep", name: "SMC Liquidity Sweep", category: "Smart Money" },
  { id: "london_ny_killzone_orb", name: "London / NY Killzone ORB", category: "Session" },
  { id: "vwap_mean_reversion", name: "VWAP ±2σ Mean Reversion", category: "Mean Reversion" },
  { id: "fvg_mitigation_entry", name: "Fair Value Gap Mitigation", category: "Smart Money" },
  { id: "donchian_turtle_breakout", name: "Donchian 20/55 Breakout", category: "Macro Trend" },
  { id: "orderflow_funding_fade", name: "Orderflow / Funding Fade", category: "Contrarian" },
  { id: "mtf_confluence_pullback", name: "Multi-Timeframe Confluence", category: "MTF Trend" },
  { id: "asia_range_sweep", name: "Asia Range London Sweep", category: "Session" },
  { id: "momentum_ignition_vol", name: "Volume Ignition Thrust", category: "Momentum" },
  { id: "custom_user_rule", name: "Custom User Strategy", category: "Custom" },
] as const;

export const SUPPORTED_BROKERS = [
  { id: "BYBIT", name: "Bybit V5", category: "Crypto Exchange", mode: "API Key + Secret (No Withdraw)", status: "Live" },
  { id: "MT5_EA", name: "MetaTrader 5 (FTMO / FundedNext / The5ers / Exness)", category: "Prop Firms & FX", mode: "Non-Custodial MQL5 EA Bridge", status: "Live" },
  { id: "BINANCE", name: "Binance Futures", category: "Crypto Exchange", mode: "Trade-Only API Key", status: "Ready" },
  { id: "OKX", name: "OKX Unified", category: "Crypto Exchange", mode: "API Key + Passphrase", status: "Ready" },
  { id: "CTRADER", name: "cTrader Open API (FTMO / FundingPips)", category: "Prop Firms & FX", mode: "OAuth / Token Bridge", status: "Ready" },
  { id: "DERIV", name: "Deriv (Synthetics & FX)", category: "Multi-Asset Broker", mode: "Deriv API Token", status: "Ready" },
] as const;

export function getMarket(symbol: string): MarketInstrument {
  const clean = symbol.toUpperCase().replace("/", "");
  return (
    MARKETS.find((m) => m.symbol === clean || m.providerSymbol === symbol) ||
    MARKETS[0]
  );
}

export interface CandleBar {
  time: number;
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
