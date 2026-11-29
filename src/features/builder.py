"""
Multi-Asset Dataset Builder & Leakage-Safe Temporal Splitter.
Combines per-symbol feature Parquet files with explicit asset encoding,
chronological ordering, and timestamp-aligned purge-gap splits.
"""

from datetime import timedelta
import logging
from pathlib import Path
from typing import Dict, Tuple

import polars as pl

from src.config import DATA_PROCESSED_DIR

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)


def build_training_dataset(
    input_dir: str | Path = DATA_PROCESSED_DIR,
    output_file: str | Path = DATA_PROCESSED_DIR / "training_data_v1.parquet",
) -> pl.DataFrame:
    """
    Reads all `*_features.parquet` files, encodes `symbol` deterministically
    (`symbol_id` + one-hot indicator columns), and sorts strictly by `(timestamp, symbol)`
    so time-based slicing never leaks future bars across assets.
    """
    input_path = Path(input_dir)
    parquet_files = sorted(input_path.glob("*_features.parquet"))

    if not parquet_files:
        raise FileNotFoundError(f"No `*_features.parquet` files found in {input_path}")

    dfs = [pl.read_parquet(f) for f in parquet_files]
    combined = pl.concat(dfs, how="vertical_relaxed")

    # Normalize timestamps to UTC if mixed
    ts_dtype = combined.schema.get("timestamp")
    if isinstance(ts_dtype, pl.Datetime) and ts_dtype.time_zone is None:
        combined = combined.with_columns(pl.col("timestamp").dt.replace_time_zone("UTC"))

    # Deterministic symbol encoding
    unique_symbols = sorted(combined["symbol"].unique().to_list())
    symbol_map: Dict[str, int] = {sym: idx for idx, sym in enumerate(unique_symbols)}

    one_hot_exprs = [
        (pl.col("symbol") == sym).cast(pl.Int8).alias(f"sym_{sym.replace('/', '_')}")
        for sym in unique_symbols
    ]
    combined = combined.with_columns(
        [pl.col("symbol").replace_strict(symbol_map, return_dtype=pl.Int16).alias("symbol_id")]
        + one_hot_exprs
    )

    # Sort chronologically across all coins
    combined = combined.sort(["timestamp", "symbol"])

    output_path = Path(output_file)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    combined.write_parquet(output_path)
    logger.info(
        f"Built multi-asset training dataset: {output_path} "
        f"({len(combined)} rows across {unique_symbols})"
    )
    return combined


def chronological_train_test_split(
    df: pl.DataFrame,
    train_ratio: float = 0.80,
    purge_hours: int = 24,
) -> Tuple[pl.DataFrame, pl.DataFrame]:
    """
    Split a multi-asset DataFrame by timestamp (never row index or random shuffle)
    with an explicit `purge_hours` embargo between train end and test start.
    """
    if not (0.05 <= train_ratio <= 0.95):
        raise ValueError(f"train_ratio must be in [0.05, 0.95], got {train_ratio}")
    if purge_hours < 0:
        raise ValueError(f"purge_hours must be >= 0, got {purge_hours}")

    unique_ts = df.select("timestamp").unique().sort("timestamp")["timestamp"]
    if len(unique_ts) < 10:
        raise ValueError("Insufficient distinct timestamps for train/test split.")

    cutoff_idx = int(len(unique_ts) * train_ratio)
    train_end_ts = unique_ts[cutoff_idx - 1]
    test_start_ts = train_end_ts + timedelta(hours=purge_hours)

    train_df = df.filter(pl.col("timestamp") <= train_end_ts).sort(["timestamp", "symbol"])
    test_df = df.filter(pl.col("timestamp") > test_start_ts).sort(["timestamp", "symbol"])
    if len(test_df) == 0:
        raise ValueError(
            f"Test split is empty after applying purge_hours={purge_hours}. "
            "Provide a longer series or smaller train_ratio/purge_hours."
        )
    return train_df, test_df


if __name__ == "__main__":
    build_training_dataset()
