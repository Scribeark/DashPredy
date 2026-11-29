# DashPredy

Mobile-first crypto & multi-asset trading intelligence engine providing **24h Big-Move Forecasts**, **Causal Market Mood Classification**, **Volatility-Adjusted Position Sizing & Risk Guardrails**, **Microstructure / SMC Pattern Scanning**, and **Walk-Forward Strategy Backtesting**.

## Architecture

- `src/config.py`: Environment-driven configuration (`DATABASE_URL`, `POSTGRES_*`, local SQLite fallback).
- `src/db/models.py`: SQLAlchemy `OHLCV` schema with composite uniqueness constraints and dialect-aware bulk upserts (`ON CONFLICT DO NOTHING`).
- `src/data/collector.py`: Incremental `ccxt` OHLCV collector with bounded exponential-backoff retries and dual Parquet (`data/raw/`) + SQL persistence.
- `src/features/pipeline.py`: Unified causal feature pipeline combining technical ratios, microstructure/SMC indicators (`microstructure.py`), Fixed-Window Fractional Differentiation (`fracdiff.py`), and directional + 24h big-move targets.
- `src/features/labeling.py`: Triple-Barrier meta-labeling with intra-bar high/low barrier checks, strictly causal EWM volatility, and fractional Kelly sizing.
- `src/features/builder.py`: Multi-asset dataset builder with deterministic symbol encoding and purge-gap chronological train/test splits.
- `src/backtest/`: Walk-forward optimization (`8,760` hourly crypto annualization, `24`-bar purge gap), Stationary Block Bootstrap Monte Carlo stress testing, Almgren-Chriss execution simulation, and Probabilistic/Deflated Sharpe Ratio metrics.
- `src/models/drift_detector.py`: PSI, Kolmogorov-Smirnov, and CUSUM drift monitoring.

## Quickstart

```bash
source venv/bin/activate
pip install -r requirements.txt

# 1. Seed / fetch latest hourly OHLCV candles
python -m src.data.collector

# 2. Build unified features & targets per asset
python -m src.features.pipeline

# 3. Assemble multi-asset training dataset
python -m src.features.builder

# 4. Run test suite
pytest -v
```
