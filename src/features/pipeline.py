"""
Unified Feature & Target Engineering Pipeline for DashPredy.
Wires together:
1. Baseline & scale-free technical indicators (Polars)
2. Microstructure, SMC (FVGs, Liquidity Sweeps), and causal Market Regime
3. Fixed-Window Fractional Differentiation (FFD)
4. Directional & Big-Move (24h volatility expansion) targets
"""

import logging
from pathlib import Path
from typing import List, Optional

import numpy as np
import pandas as pd
import polars as pl
from sqlalchemy import text
from sqlalchemy.engine import Engine

from src.config import (
    DATA_PROCESSED_DIR,
    DATA_RAW_DIR,
    DEFAULT_SYMBOLS,
    DEFAULT_TIMEFRAME,
)
from src.data.collector import symbol_to_filename
from src.db.models import get_engine
from src.features.fracdiff import FractionalDifferentiator
from src.features.microstructure import MicrostructureFeatureEngine

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)


def fetch_raw_data(
    symbol: str,
    timeframe: str = DEFAULT_TIMEFRAME,
    engine: Optional[Engine] = None,
    raw_dir: Path = DATA_RAW_DIR,
) -> pl.DataFrame:
    """
    Load raw OHLCV data for `symbol` from local Parquet lake if present,
    otherwise query SQL database using parameterized statements (never f-strings).
    """
    raw_parquet = Path(raw_dir) / symbol_to_filename(symbol, timeframe)
    if raw_parquet.exists():
        logger.info(f"[{symbol}] Loading raw OHLCV from {raw_parquet}...")
        return pl.read_parquet(raw_parquet).sort("timestamp")

    if engine is None:
        engine = get_engine()

    logger.info(f"[{symbol}] Fetching raw OHLCV from database...")
    stmt = text(
        """
        SELECT symbol, timestamp, open, high, low, close, volume
        FROM ohlcv
        WHERE symbol = :symbol AND timeframe = :timeframe
        ORDER BY timestamp ASC
        """
    )
    with engine.connect() as conn:
        rows = conn.execute(stmt, {"symbol": symbol, "timeframe": timeframe}).mappings().all()

    if not rows:
        raise FileNotFoundError(
            f"No OHLCV data found for {symbol} ({timeframe}) in {raw_parquet} or database."
        )
    return pl.DataFrame([dict(r) for r in rows]).sort("timestamp")


def calculate_technical_features(df: pl.DataFrame) -> pl.DataFrame:
    """Calculate baseline and scale-free technical features using strictly causal Polars ops."""
    df = df.sort("timestamp")

    # 1. Moving Averages
    df = df.with_columns(
        [
            pl.col("close").rolling_mean(window_size=20).alias("sma_20"),
            pl.col("close").rolling_mean(window_size=50).alias("sma_50"),
            pl.col("close").ewm_mean(span=20, adjust=False).alias("ema_20"),
        ]
    )

    # 2. RSI (14 period, Wilder's smoothing)
    df = df.with_columns((pl.col("close") - pl.col("close").shift(1)).alias("_change"))
    df = df.with_columns(
        [
            pl.when(pl.col("_change") > 0).then(pl.col("_change")).otherwise(0.0).alias("_gain"),
            pl.when(pl.col("_change") < 0).then(pl.col("_change").abs()).otherwise(0.0).alias("_loss"),
        ]
    )
    df = df.with_columns(
        [
            pl.col("_gain").ewm_mean(alpha=1 / 14, adjust=False).alias("_avg_gain"),
            pl.col("_loss").ewm_mean(alpha=1 / 14, adjust=False).alias("_avg_loss"),
        ]
    )
    df = df.with_columns(
        (100.0 - (100.0 / (1.0 + (pl.col("_avg_gain") / (pl.col("_avg_loss") + 1e-12))))).alias("rsi_14")
    )

    # 3. ATR (14 period)
    df = df.with_columns(
        [
            (pl.col("high") - pl.col("low")).alias("_tr1"),
            (pl.col("high") - pl.col("close").shift(1)).abs().alias("_tr2"),
            (pl.col("low") - pl.col("close").shift(1)).abs().alias("_tr3"),
        ]
    )
    df = df.with_columns(pl.max_horizontal(["_tr1", "_tr2", "_tr3"]).alias("_true_range"))
    df = df.with_columns(
        pl.col("_true_range").ewm_mean(alpha=1 / 14, adjust=False).alias("atr_14")
    )

    # 4. Volume Change (24 periods)
    df = df.with_columns(
        ((pl.col("volume") - pl.col("volume").shift(24)) / (pl.col("volume").shift(24) + 1e-12)).alias(
            "vol_change_24h"
        )
    )

    # 5. Scale-free price-relative ratios & causal multi-horizon returns
    df = df.with_columns(
        [
            (pl.col("close") / pl.col("sma_20") - 1.0).alias("dist_sma_20"),
            (pl.col("close") / pl.col("sma_50") - 1.0).alias("dist_sma_50"),
            (pl.col("close") / pl.col("ema_20") - 1.0).alias("dist_ema_20"),
            (pl.col("atr_14") / pl.col("close")).alias("atr_pct"),
            (pl.col("close") / pl.col("close").shift(1) - 1.0).alias("ret_1h"),
            (pl.col("close") / pl.col("close").shift(4) - 1.0).alias("ret_4h"),
            (pl.col("close") / pl.col("close").shift(24) - 1.0).alias("ret_24h"),
        ]
    )

    df = df.drop(["_change", "_gain", "_loss", "_avg_gain", "_avg_loss", "_tr1", "_tr2", "_tr3", "_true_range"])
    return df


def calculate_target(
    df: pl.DataFrame,
    forward_periods: int = 4,
    threshold: float = 0.01,
) -> pl.DataFrame:
    """
    Calculate directional forward return target (lookahead strictly confined to target columns).
    """
    df = df.sort("timestamp")
    future_col = f"future_close_{forward_periods}h"

    df = df.with_columns(pl.col("close").shift(-forward_periods).alias(future_col))
    df = df.with_columns(
        ((pl.col(future_col) - pl.col("close")) / pl.col("close")).alias("forward_return")
    )
    df = df.with_columns(
        pl.when(pl.col("forward_return").is_null())
        .then(None)
        .when(pl.col("forward_return") > threshold)
        .then(1)
        .otherwise(0)
        .alias("target")
    )
    return df


def calculate_big_move_target(
    df: pl.DataFrame,
    horizon_bars: int = 24,
    move_threshold: float = 0.03,
) -> pl.DataFrame:
    """
    Calculate 24h Big-Move / Volatility Expansion targets for DashPredy's Big-Move Forecast:
    - `future_max_excursion_24h`: max(|max_high - close|, |min_low - close|) / close over t+1..t+horizon
    - `big_move_24h`: 1 if `future_max_excursion_24h` >= `move_threshold` (default 3%), else 0
    """
    df = df.sort("timestamp")

    # Reverse-roll-reverse to get strictly forward window [t+1, t+horizon_bars]
    fwd_high = (
        pl.col("high")
        .shift(-1)
        .reverse()
        .rolling_max(window_size=horizon_bars)
        .reverse()
    )
    fwd_low = (
        pl.col("low")
        .shift(-1)
        .reverse()
        .rolling_min(window_size=horizon_bars)
        .reverse()
    )

    df = df.with_columns([fwd_high.alias("_fwd_high"), fwd_low.alias("_fwd_low")])
    df = df.with_columns(
        (
            pl.max_horizontal(
                [
                    (pl.col("_fwd_high") - pl.col("close")).abs(),
                    (pl.col("close") - pl.col("_fwd_low")).abs(),
                ]
            )
            / pl.col("close")
        ).alias("future_max_excursion_24h")
    )
    df = df.with_columns(
        pl.when(pl.col("future_max_excursion_24h").is_null())
        .then(None)
        .when(pl.col("future_max_excursion_24h") >= move_threshold)
        .then(1)
        .otherwise(0)
        .alias("big_move_24h")
    )
    return df.drop(["_fwd_high", "_fwd_low"])


def build_unified_features(
    df: pl.DataFrame,
    fracdiff_d: float = 0.40,
    fracdiff_threshold: float = 1e-3,
    include_targets: bool = True,
    drop_nulls: bool = True,
) -> pl.DataFrame:
    """
    Full unified feature engineering pipeline combining:
    - Technical & scale-free indicators
    - Microstructure, FVGs, Liquidity Sweeps & causal Market Regime
    - Fixed-Window Fractional Differentiation on log(close)
    - Optional directional (4h) and Big-Move (24h) targets
    """
    df = calculate_technical_features(df)

    # Compute microstructure & fracdiff on aligned pandas view
    pdf = df.select(["open", "high", "low", "close", "volume"]).to_pandas()
    micro_df = MicrostructureFeatureEngine.compute_all(pdf)

    log_close = pd.Series(np.log(pdf["close"].to_numpy(dtype=np.float64)), index=pdf.index, name="log_close")
    ffd = FractionalDifferentiator(threshold=fracdiff_threshold)
    if len(log_close) > len(ffd.get_weights(fracdiff_d)):
        fd_series = ffd.transform(log_close, d=fracdiff_d)
        micro_df[fd_series.name] = fd_series.reindex(pdf.index)
    else:
        micro_df[f"log_close_fracdiff_{fracdiff_d:.2f}"] = np.nan

    df = df.hstack(pl.from_pandas(micro_df))

    if include_targets:
        df = calculate_target(df, forward_periods=4, threshold=0.01)
        df = calculate_big_move_target(df, horizon_bars=24, move_threshold=0.03)

    if drop_nulls:
        df = df.drop_nulls()

    return df


def run_pipeline(
    symbols: Optional[List[str]] = None,
    timeframe: str = DEFAULT_TIMEFRAME,
    output_dir: Path = DATA_PROCESSED_DIR,
    raw_dir: Path = DATA_RAW_DIR,
) -> List[Path]:
    output_dir = Path(output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    symbols = symbols or DEFAULT_SYMBOLS

    saved_paths: List[Path] = []
    for symbol in symbols:
        raw_df = fetch_raw_data(symbol, timeframe=timeframe, raw_dir=raw_dir)
        feat_df = build_unified_features(raw_df, include_targets=True, drop_nulls=True)

        safe_symbol = symbol.replace("/", "_")
        output_path = output_dir / f"{safe_symbol}_features.parquet"
        feat_df.write_parquet(output_path)
        saved_paths.append(output_path)
        logger.info(f"[{symbol}] Unified pipeline complete. Saved {len(feat_df)} rows to {output_path}")

    return saved_paths


if __name__ == "__main__":
    run_pipeline()
