export type FeedProvider = "bybit" | "binance" | "okx" | "kraken" | "deriv" | "yahoo";

export type AssetGroup =
  | "Crypto Majors"
  | "Crypto Alts"
  | "Forex Majors & Crosses"
  | "Metals & Indices";

export interface MarketInstrument {
  symbol: string;
  label: string;
  assetClass: "CRYPTO" | "TRADFI";
  group: AssetGroup;
  provider: FeedProvider;
  providerSymbol: string;
  yahooSymbol?: string;
  decimals: number;
  pipMultiplier: number;
  defaultVolMin: number;
}

export const MARKETS: MarketInstrument[] = [
  // ================= CRYPTO MAJORS (12) =================
  { symbol: "BTCUSDT", label: "Bitcoin", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "BTCUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.001 },
  { symbol: "ETHUSDT", label: "Ethereum", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "ETHUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.01 },
  { symbol: "SOLUSDT", label: "Solana", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "SOLUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "BNBUSDT", label: "BNB", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "BNBUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.01 },
  { symbol: "XRPUSDT", label: "XRP", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "XRPUSDT", decimals: 4, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "ADAUSDT", label: "Cardano", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "ADAUSDT", decimals: 4, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "DOGEUSDT", label: "Dogecoin", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "DOGEUSDT", decimals: 5, pipMultiplier: 1, defaultVolMin: 10 },
  { symbol: "AVAXUSDT", label: "Avalanche", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "AVAXUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "LINKUSDT", label: "Chainlink", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "LINKUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "SUIUSDT", label: "Sui", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "SUIUSDT", decimals: 4, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "TONUSDT", label: "Toncoin", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "TONUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "LTCUSDT", label: "Litecoin", assetClass: "CRYPTO", group: "Crypto Majors", provider: "bybit", providerSymbol: "LTCUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.1 },

  // ================= CRYPTO ALTS (16) =================
  { symbol: "DOTUSDT", label: "Polkadot", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "DOTUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "NEARUSDT", label: "NEAR Protocol", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "NEARUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "ARBUSDT", label: "Arbitrum", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "ARBUSDT", decimals: 4, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "OPUSDT", label: "Optimism", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "OPUSDT", decimals: 4, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "APTUSDT", label: "Aptos", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "APTUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "UNIUSDT", label: "Uniswap", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "UNIUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "AAVEUSDT", label: "Aave", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "AAVEUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.01 },
  { symbol: "INJUSDT", label: "Injective", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "INJUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "RENDERUSDT", label: "Render", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "RENDERUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "TAOUSDT", label: "Bittensor", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "TAOUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.01 },
  { symbol: "1000PEPEUSDT", label: "Pepe (1000x)", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "1000PEPEUSDT", decimals: 5, pipMultiplier: 1, defaultVolMin: 10 },
  { symbol: "WIFUSDT", label: "dogwifhat", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "WIFUSDT", decimals: 4, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "ATOMUSDT", label: "Cosmos", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "ATOMUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "FILUSDT", label: "Filecoin", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "FILUSDT", decimals: 3, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "FETUSDT", label: "Fetch.ai (ASI)", assetClass: "CRYPTO", group: "Crypto Alts", provider: "bybit", providerSymbol: "FETUSDT", decimals: 4, pipMultiplier: 1, defaultVolMin: 1 },
  { symbol: "XAUTUSDT", label: "Tether Gold Perp", assetClass: "TRADFI", group: "Metals & Indices", provider: "bybit", providerSymbol: "XAUTUSDT", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.01 },

  // ================= FOREX MAJORS & CROSSES (10) =================
  { symbol: "EURUSD", label: "Euro / US Dollar", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxEURUSD", yahooSymbol: "EURUSD=X", decimals: 5, pipMultiplier: 100000, defaultVolMin: 0.01 },
  { symbol: "GBPUSD", label: "British Pound / US Dollar", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxGBPUSD", yahooSymbol: "GBPUSD=X", decimals: 5, pipMultiplier: 100000, defaultVolMin: 0.01 },
  { symbol: "USDJPY", label: "US Dollar / Japanese Yen", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxUSDJPY", yahooSymbol: "USDJPY=X", decimals: 3, pipMultiplier: 1000, defaultVolMin: 0.01 },
  { symbol: "USDCHF", label: "US Dollar / Swiss Franc", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxUSDCHF", yahooSymbol: "USDCHF=X", decimals: 5, pipMultiplier: 100000, defaultVolMin: 0.01 },
  { symbol: "AUDUSD", label: "Australian Dollar / USD", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxAUDUSD", yahooSymbol: "AUDUSD=X", decimals: 5, pipMultiplier: 100000, defaultVolMin: 0.01 },
  { symbol: "USDCAD", label: "US Dollar / Canadian Dollar", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxUSDCAD", yahooSymbol: "USDCAD=X", decimals: 5, pipMultiplier: 100000, defaultVolMin: 0.01 },
  { symbol: "NZDUSD", label: "New Zealand Dollar / USD", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxNZDUSD", yahooSymbol: "NZDUSD=X", decimals: 5, pipMultiplier: 100000, defaultVolMin: 0.01 },
  { symbol: "EURGBP", label: "Euro / British Pound", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxEURGBP", yahooSymbol: "EURGBP=X", decimals: 5, pipMultiplier: 100000, defaultVolMin: 0.01 },
  { symbol: "EURJPY", label: "Euro / Japanese Yen", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxEURJPY", yahooSymbol: "EURJPY=X", decimals: 3, pipMultiplier: 1000, defaultVolMin: 0.01 },
  { symbol: "GBPJPY", label: "British Pound / Japanese Yen", assetClass: "TRADFI", group: "Forex Majors & Crosses", provider: "deriv", providerSymbol: "frxGBPJPY", yahooSymbol: "GBPJPY=X", decimals: 3, pipMultiplier: 1000, defaultVolMin: 0.01 },

  // ================= METALS & INDICES (6) =================
  { symbol: "XAUUSD", label: "Spot Gold (XAU/USD)", assetClass: "TRADFI", group: "Metals & Indices", provider: "deriv", providerSymbol: "frxXAUUSD", yahooSymbol: "GC=F", decimals: 2, pipMultiplier: 100, defaultVolMin: 0.01 },
  { symbol: "XAGUSD", label: "Spot Silver (XAG/USD)", assetClass: "TRADFI", group: "Metals & Indices", provider: "deriv", providerSymbol: "frxXAGUSD", yahooSymbol: "SI=F", decimals: 3, pipMultiplier: 100, defaultVolMin: 0.01 },
  { symbol: "NAS100", label: "US Tech 100 (NASDAQ)", assetClass: "TRADFI", group: "Metals & Indices", provider: "deriv", providerSymbol: "OTC_NDX", yahooSymbol: "NQ=F", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "US30", label: "US Wall Street 30 (Dow)", assetClass: "TRADFI", group: "Metals & Indices", provider: "deriv", providerSymbol: "OTC_DJI", yahooSymbol: "YM=F", decimals: 1, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "SPX500", label: "S&P 500 Index", assetClass: "TRADFI", group: "Metals & Indices", provider: "deriv", providerSymbol: "OTC_SPC", yahooSymbol: "ES=F", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.1 },
  { symbol: "USOIL", label: "WTI Crude Oil", assetClass: "TRADFI", group: "Metals & Indices", provider: "yahoo", providerSymbol: "CL=F", yahooSymbol: "CL=F", decimals: 2, pipMultiplier: 1, defaultVolMin: 0.1 },
];

export interface StrategyMeta {
  id: string;
  name: string;
  category: "Smart Money" | "Breakout" | "Trend" | "Mean Reversion" | "Session" | "Momentum";
  timeframe: string;
  summary: string;
  bestFor: string;
  defaultRR: number;
  defaultActive: boolean;
}

export const STRATEGY_CATALOG: StrategyMeta[] = [
  {
    id: "smc_sweep",
    name: "SMC Liquidity Sweep",
    category: "Smart Money",
    timeframe: "15m / 1h",
    summary: "Detects stop-hunts beyond 20-bar highs/lows that immediately reclaim inside structure.",
    bestFor: "Crypto Majors, Gold, FX",
    defaultRR: 2.5,
    defaultActive: true,
  },
  {
    id: "fvg_mitigation_entry",
    name: "Fair Value Gap (FVG) Mitigation",
    category: "Smart Money",
    timeframe: "15m / 1h",
    summary: "Enters on retracements into unmitigated 3-candle price imbalances aligned with HTF bias.",
    bestFor: "BTC, ETH, XAUUSD, NAS100",
    defaultRR: 2.5,
    defaultActive: true,
  },
  {
    id: "bos_retest",
    name: "Break of Structure (BOS) Retest",
    category: "Smart Money",
    timeframe: "15m / 1h",
    summary: "Confirms a clean structural break and enters on the first controlled pullback retest.",
    bestFor: "All Markets",
    defaultRR: 2.4,
    defaultActive: true,
  },
  {
    id: "order_block_reclaim",
    name: "Order Block Reclaim",
    category: "Smart Money",
    timeframe: "15m / 4h",
    summary: "Targets the last opposing institutional candle before impulsive displacement.",
    bestFor: "Forex & Crypto Majors",
    defaultRR: 2.8,
    defaultActive: true,
  },
  {
    id: "vol_squeeze_breakout",
    name: "Volatility Squeeze Breakout",
    category: "Breakout",
    timeframe: "15m / 1h",
    summary: "Fires when Bollinger/ATR volatility compresses under 72% baseline and breaks with momentum.",
    bestFor: "Crypto Perps, NAS100",
    defaultRR: 2.6,
    defaultActive: true,
  },
  {
    id: "donchian_turtle_breakout",
    name: "Donchian 20/55 Channel Breakout",
    category: "Breakout",
    timeframe: "1h / 4h",
    summary: "Classic macro trend breakout above/below the 20-bar channel confirmed by trend slope.",
    bestFor: "Trending Alts & Metals",
    defaultRR: 3.0,
    defaultActive: true,
  },
  {
    id: "atr_expansion_breakout",
    name: "ATR Volatility Expansion",
    category: "Breakout",
    timeframe: "15m / 1h",
    summary: "Captures wide-range expansion candles exceeding 1.8× ATR14 in trend direction.",
    bestFor: "SOL, AVAX, Gold",
    defaultRR: 2.2,
    defaultActive: false,
  },
  {
    id: "trend_pullback",
    name: "EMA20 Trend Pullback",
    category: "Trend",
    timeframe: "15m / 1h",
    summary: "Buys/sells controlled retracements to dynamic EMA20 inside confirmed EMA20/50 trends.",
    bestFor: "All Trending Markets",
    defaultRR: 2.5,
    defaultActive: true,
  },
  {
    id: "ema_ribbon_continuation",
    name: "EMA Ribbon Alignment (9/21/55)",
    category: "Trend",
    timeframe: "15m / 1h",
    summary: "Requires full stacked EMA 9 > 21 > 55 alignment with fresh momentum candle close.",
    bestFor: "Crypto Majors & Indices",
    defaultRR: 2.4,
    defaultActive: true,
  },
  {
    id: "supertrend_confluence",
    name: "Supertrend + ATR Confluence",
    category: "Trend",
    timeframe: "15m / 1h",
    summary: "Triggers on ATR trailing-band flips confirmed by EMA50 slope and non-overbought RSI.",
    bestFor: "Crypto Alts & Oil",
    defaultRR: 2.5,
    defaultActive: false,
  },
  {
    id: "mtf_confluence_pullback",
    name: "Multi-Timeframe Structure Pullback",
    category: "Trend",
    timeframe: "15m + 1h",
    summary: "Aligns lower-timeframe pullback triggers strictly with higher-timeframe EMA50/100 bias.",
    bestFor: "Prop-Firm FX & Gold",
    defaultRR: 2.6,
    defaultActive: true,
  },
  {
    id: "vwap_mean_reversion",
    name: "VWAP ±2σ Mean Reversion",
    category: "Mean Reversion",
    timeframe: "5m / 15m",
    summary: "Fades statistically stretched ±2σ excursions with RSI exhaustion and reversal close.",
    bestFor: "Ranging FX & Majors",
    defaultRR: 2.0,
    defaultActive: true,
  },
  {
    id: "keltner_reversion",
    name: "Keltner Channel Snap-Back",
    category: "Mean Reversion",
    timeframe: "15m / 1h",
    summary: "Captures mean-reversion closes back inside the 2.2× ATR Keltner envelope.",
    bestFor: "EURUSD, GBPUSD, Range Markets",
    defaultRR: 2.0,
    defaultActive: false,
  },
  {
    id: "rsi_divergence_reversal",
    name: "RSI Bull/Bear Divergence",
    category: "Momentum",
    timeframe: "15m / 1h",
    summary: "Identifies price making new swing extremes while RSI fails to confirm momentum.",
    bestFor: "Reversal Turns on Crypto & FX",
    defaultRR: 2.5,
    defaultActive: true,
  },
  {
    id: "momentum_ignition_vol",
    name: "Volume Ignition Thrust",
    category: "Momentum",
    timeframe: "5m / 15m",
    summary: "Fires on sudden relative volume surges (>1.8× average) with strong directional body close.",
    bestFor: "Crypto Alts & Breakouts",
    defaultRR: 2.3,
    defaultActive: true,
  },
  {
    id: "london_ny_killzone_orb",
    name: "London / NY Killzone ORB",
    category: "Session",
    timeframe: "5m / 15m",
    summary: "Trades opening-range breakouts during peak London (07–10 UTC) and NY (12–15 UTC) liquidity.",
    bestFor: "XAUUSD, EURUSD, GBPUSD, NAS100",
    defaultRR: 2.5,
    defaultActive: true,
  },
  {
    id: "asia_range_sweep",
    name: "Asia Range Sweep Reversal",
    category: "Session",
    timeframe: "15m",
    summary: "Targets false breaks of the Asian session high/low that reverse sharply into London open.",
    bestFor: "EURUSD, GBPUSD, XAUUSD, BTC",
    defaultRR: 2.5,
    defaultActive: false,
  },
  {
    id: "orderflow_funding_fade",
    name: "Momentum Flush & Reclaim",
    category: "Momentum",
    timeframe: "15m / 1h",
    summary: "Contrarian snap-back entry after panic wick flushes (>2.2× ATR) with immediate buyer absorption.",
    bestFor: "Crypto Perpetuals",
    defaultRR: 2.4,
    defaultActive: false,
  },
];

export interface BrokerDirectoryItem {
  id: string;
  name: string;
  category: "Crypto Exchanges" | "Forex, CFD & Prop Firms" | "Local Docker / Webhook Bridge";
  feedSupport: FeedProvider | "mt5" | "webhook";
  connectionType: "api_key" | "api_passphrase" | "mt5_ea" | "oauth_token" | "docker_bridge";
  mode: string;
  status: "Live Feed + Execution" | "Live Feed + API Vault" | "EA Bridge Ready" | "Local Docker Only";
  note?: string;
}

export const SUPPORTED_BROKERS: BrokerDirectoryItem[] = [
  // Crypto Exchanges
  {
    id: "BYBIT",
    name: "Bybit",
    category: "Crypto Exchanges",
    feedSupport: "bybit",
    connectionType: "api_key",
    mode: "Trade-only API Key + Secret",
    status: "Live Feed + Execution",
  },
  {
    id: "BINANCE",
    name: "Binance Futures & Spot",
    category: "Crypto Exchanges",
    feedSupport: "binance",
    connectionType: "api_key",
    mode: "Trade-only API Key + Secret",
    status: "Live Feed + API Vault",
  },
  {
    id: "OKX",
    name: "OKX Unified",
    category: "Crypto Exchanges",
    feedSupport: "okx",
    connectionType: "api_passphrase",
    mode: "API Key + Secret + Passphrase",
    status: "Live Feed + API Vault",
  },
  {
    id: "KRAKEN",
    name: "Kraken Pro / Futures",
    category: "Crypto Exchanges",
    feedSupport: "kraken",
    connectionType: "api_key",
    mode: "Trade-only API Key + Secret",
    status: "Live Feed + API Vault",
  },
  {
    id: "BITGET",
    name: "Bitget",
    category: "Crypto Exchanges",
    feedSupport: "bybit",
    connectionType: "api_passphrase",
    mode: "API Key + Secret + Passphrase",
    status: "Live Feed + API Vault",
  },
  {
    id: "KUCOIN",
    name: "KuCoin Futures",
    category: "Crypto Exchanges",
    feedSupport: "bybit",
    connectionType: "api_passphrase",
    mode: "API Key + Secret + Passphrase",
    status: "Live Feed + API Vault",
  },
  {
    id: "COINBASE",
    name: "Coinbase Advanced",
    category: "Crypto Exchanges",
    feedSupport: "kraken",
    connectionType: "api_key",
    mode: "CDP API Key + Private Key",
    status: "Live Feed + API Vault",
  },
  {
    id: "GATEIO",
    name: "Gate.io",
    category: "Crypto Exchanges",
    feedSupport: "bybit",
    connectionType: "api_key",
    mode: "APIv4 Key + Secret",
    status: "Live Feed + API Vault",
  },
  {
    id: "MEXC",
    name: "MEXC",
    category: "Crypto Exchanges",
    feedSupport: "bybit",
    connectionType: "api_key",
    mode: "Trade-only API Key + Secret",
    status: "Live Feed + API Vault",
  },

  // Forex, CFD & Prop Firms
  {
    id: "MT5_EA",
    name: "MetaTrader 5 (MT5 FX & CFD Bridge)",
    category: "Forex, CFD & Prop Firms",
    feedSupport: "mt5",
    connectionType: "mt5_ea",
    mode: "Non-custodial MQL5 EA Bridge",
    status: "EA Bridge Ready",
  },
  {
    id: "MT4_EA",
    name: "MetaTrader 4 (IC Markets / Pepperstone / XM)",
    category: "Forex, CFD & Prop Firms",
    feedSupport: "mt5",
    connectionType: "mt5_ea",
    mode: "MQL4 Signal Bridge + Webhook",
    status: "EA Bridge Ready",
  },
  {
    id: "CTRADER",
    name: "cTrader Open API",
    category: "Forex, CFD & Prop Firms",
    feedSupport: "deriv",
    connectionType: "oauth_token",
    mode: "cTrader Open API Token",
    status: "Live Feed + API Vault",
  },
  {
    id: "OANDA",
    name: "OANDA FX & CFDs",
    category: "Forex, CFD & Prop Firms",
    feedSupport: "deriv",
    connectionType: "oauth_token",
    mode: "OANDA v20 API Token + Account ID",
    status: "Live Feed + API Vault",
  },
  {
    id: "DERIV",
    name: "Deriv (FX, Gold & Synthetics)",
    category: "Forex, CFD & Prop Firms",
    feedSupport: "deriv",
    connectionType: "oauth_token",
    mode: "Deriv API Token",
    status: "Live Feed + API Vault",
  },
  {
    id: "TRADELOCKER",
    name: "TradeLocker (Prop Firms)",
    category: "Forex, CFD & Prop Firms",
    feedSupport: "deriv",
    connectionType: "api_key",
    mode: "TradeLocker API / Webhook",
    status: "Live Feed + API Vault",
  },

  // IQ Option
  {
    id: "IQ_OPTION",
    name: "IQ Option",
    category: "Forex, CFD & Prop Firms",
    feedSupport: "deriv",
    connectionType: "oauth_token",
    mode: "API Token (Forex, Crypto, Metals, Indices & CFDs)",
    status: "Live Feed + Execution",
    note: "Direct live execution across Forex, Crypto, Metals, Indices, and CFDs on IQ Option.",
  },
];

export const DATA_FEED_SOURCES = [
  { id: "auto", label: "Auto (Active Broker Feed)", subtitle: "Matches your connected brokerage automatically" },
  { id: "bybit", label: "Bybit Live Feed", subtitle: "Perpetuals & Spot klines" },
  { id: "binance", label: "Binance Live Feed", subtitle: "Binance Futures & Spot klines" },
  { id: "okx", label: "OKX Live Feed", subtitle: "OKX V5 Swap & Spot candles" },
  { id: "kraken", label: "Kraken Live Feed", subtitle: "Kraken Spot OHLC feed" },
  { id: "deriv", label: "FX & Metals Live Feed", subtitle: "Spot Forex, Gold, Silver, Indices" },
] as const;

export function getMarket(symbol: string): MarketInstrument {
  const clean = symbol.toUpperCase().replace("/", "");
  return (
    MARKETS.find((m) => m.symbol === clean || m.providerSymbol === symbol) ||
    MARKETS[0]
  );
}

const IQ_OPTION_CRYPTO_SYMBOLS = new Set([
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "ADAUSDT",
  "DOGEUSDT",
  "AVAXUSDT",
  "LINKUSDT",
  "LTCUSDT",
  "DOTUSDT",
  "NEARUSDT",
  "ATOMUSDT",
  "UNIUSDT",
]);

const CRYPTO_ONLY_BROKERS = new Set([
  "BINANCE",
  "OKX",
  "KRAKEN",
  "BITGET",
  "KUCOIN",
  "COINBASE",
  "GATEIO",
  "MEXC",
]);

const TRADFI_ONLY_BROKERS = new Set(["OANDA"]);

/**
 * Filters DashPredy's instrument catalog down to ONLY the markets accessible
 * on the user's currently active connected brokerage.
 */
export function getMarketsForBroker(brokerType?: string | null): MarketInstrument[] {
  const type = String(brokerType || "").toUpperCase();
  if (!type || type === "PAPER") return MARKETS;

  if (type === "BYBIT") {
    // Bybit linear perpetuals + Bybit Tether Gold perp (no TradFi FX/indices)
    return MARKETS.filter((m) => m.provider === "bybit");
  }

  if (type === "IQ_OPTION") {
    // IQ Option MCP: prioritize Forex Majors/Crosses & Metals/Indices first, followed by IQ Crypto CFDs
    const tradfi = MARKETS.filter(
      (m) => m.assetClass === "TRADFI" && m.symbol !== "XAUTUSDT"
    );
    const iqCrypto = MARKETS.filter((m) => IQ_OPTION_CRYPTO_SYMBOLS.has(m.symbol));
    return [...tradfi, ...iqCrypto];
  }

  if (CRYPTO_ONLY_BROKERS.has(type)) {
    return MARKETS.filter((m) => m.assetClass === "CRYPTO");
  }

  if (TRADFI_ONLY_BROKERS.has(type)) {
    return MARKETS.filter((m) => m.assetClass === "TRADFI" && m.symbol !== "XAUTUSDT");
  }

  // MT5 / MT4 / Deriv / cTrader / TradeLocker support FX, Metals, Indices & Crypto CFDs
  return MARKETS.filter((m) => m.symbol !== "XAUTUSDT");
}

export function getDefaultFeedForBroker(brokerType?: string | null): FeedProvider | "auto" {
  const type = String(brokerType || "").toUpperCase();
  if (type === "BYBIT" || type === "BITGET" || type === "KUCOIN" || type === "GATEIO" || type === "MEXC") {
    return "bybit";
  }
  if (type === "BINANCE") return "binance";
  if (type === "OKX") return "okx";
  if (type === "KRAKEN" || type === "COINBASE") return "kraken";
  if (
    type === "IQ_OPTION" ||
    type === "DERIV" ||
    type === "OANDA" ||
    type === "MT5_EA" ||
    type === "MT4_EA" ||
    type === "CTRADER" ||
    type === "TRADELOCKER"
  ) {
    return "deriv";
  }
  return "auto";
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
  { id: "5", label: "5m", bybit: "5", binance: "5m", okx: "5m", kraken: 5, derivSec: 300 },
  { id: "15", label: "15m", bybit: "15", binance: "15m", okx: "15m", kraken: 15, derivSec: 900 },
  { id: "60", label: "1h", bybit: "60", binance: "1h", okx: "1H", kraken: 60, derivSec: 3600 },
  { id: "120", label: "2h", bybit: "120", binance: "2h", okx: "2H", kraken: 120, derivSec: 7200 },
  { id: "240", label: "4h", bybit: "240", binance: "4h", okx: "4H", kraken: 240, derivSec: 14400 },
  { id: "D", label: "1D", bybit: "D", binance: "1d", okx: "1D", kraken: 1440, derivSec: 86400 },
  { id: "W", label: "1W", bybit: "W", binance: "1w", okx: "1W", kraken: 10080, derivSec: 604800 },
] as const;

export type TimeframeId = (typeof TIMEFRAMES)[number]["id"];

export function formatTimeframeLabel(tf: string): string {
  const clean = String(tf || "15").trim();
  const found = TIMEFRAMES.find(
    (t) => t.id.toLowerCase() === clean.toLowerCase() || t.label.toLowerCase() === clean.toLowerCase()
  );
  if (found) return found.label;
  if (clean === "1") return "1m";
  return clean;
}

export function formatBrokerDisplayName(label?: string | null, brokerType?: string | null): string {
  const raw = String(label || "").trim();
  const type = String(brokerType || "").toUpperCase();
  if (type === "IQ_OPTION" || /iq\s*option/i.test(raw)) {
    return "IQ Option";
  }
  const cleaned = raw.replace(/\s*\([^)]*MCP[^)]*\)/gi, "").replace(/\bMCP\b/gi, "").trim();
  return cleaned || raw || brokerType || "Broker";
}
