# DashPredy — 3-Layer AI Trading Bot, Prop-Firm Shield & Mobile PWA

DashPredy is an automated multi-asset trading, AI meta-filtering, and prop-firm risk-compliance platform supporting **Gold (`XAUUSD`)**, **Forex (`EURUSD`)**, **Indices (`NAS100`)**, and **Crypto (`BTC/USDT`, `ETH/USDT`, `SOL/USDT`)**, with native bridges for **TradingView Webhooks**, **MetaTrader 5 (MT5)**, **CCXT Crypto Exchanges**, and a **24/7 Live Paper-Trading Engine**.

## Launch the Mobile-First PWA & Bot Server

```bash
source venv/bin/activate
uvicorn src.api.app:app --host 0.0.0.0 --port 8000
```

Open **`http://localhost:8000`** on desktop or **`http://<your-mac-ip>:8000`** on your iPhone/Android browser (tap *Share -> Add to Home Screen* to install as a standalone app).

## Key Modules

- **Layer 1 — Automated Setup Strategies** (`src/strategies/setups.py`): Volatility Squeeze Breakout, EMA20 Trend Pullback, and SMC Liquidity Sweep scanners + `resolve_stops_for_signal()` auto-SL/TP calculator for TradingView webhooks.
- **Layer 2 — Multi-Asset AI Meta-Labeling Gatekeeper** (`src/models/meta_filter.py`): Dedicated Crypto (`models/meta_gatekeeper_v1.joblib`) and Prop-Firm TradFi (`models/meta_gatekeeper_tradfi_v1.joblib`) LightGBM Classifier + Expected-`R` Regressor models trained via purged walk-forward validation.
- **Layer 3 — Prop-Firm & Personal Risk Shield** (`src/risk/`): `FTMO`, `FundedNext`, `The5ers`, and `Personal_Growth` presets enforcing `00:00` high-water-mark equity rollover baselines, 4-tier drawdown circuit breakers, high-impact USD/EUR news blackouts, Friday weekend curfew, and exact lot sizing.
- **24/7 Live Paper-Trading Daemon & Telegram Alerts** (`src/execution/live_runner.py`, `src/notifications/telegram.py`): Continuous multi-market scanner with `+1.5R` Break-Even & trailing stops plus instant Telegram push alerts.
- **MT5 & Crypto Bridges** (`src/execution/brokers.py`, `scripts/mt5_windows_gateway.py`): Connect MT5 on a Windows VPS or Binance/Bybit/OKX Testnet & Live accounts.

## Data Refresh & Walk-Forward Retraining

```bash
source venv/bin/activate

# Refresh Crypto (Binance) & TradFi (XAUUSD, EURUSD, NAS100) 1h candles
python -m src.data.collector
python -m src.data.forex_collector

# Rebuild unified features & run test suite
python -m src.features.pipeline
pytest -v
```
