"""
Historical and incremental OHLCV market data collector.
Supports bounded retries with exponential backoff, bulk database upserts,
and local Parquet data-lake persistence.
"""

from datetime import datetime, timezone
import logging
from pathlib import Path
import time
from typing import List, Optional

import ccxt
import polars as pl
from sqlalchemy import text

from src.config import (
    DATA_PROCESSED_DIR,
    DATA_RAW_DIR,
    DEFAULT_EXCHANGE,
    DEFAULT_SYMBOLS,
    DEFAULT_TIMEFRAME,
)
from src.db.models import bulk_upsert_ohlcv, get_engine, init_db

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)


def symbol_to_filename(symbol: str, timeframe: str = "1h") -> str:
    safe_symbol = symbol.replace("/", "_").replace(":", "_")
    return f"{safe_symbol}_{timeframe}.parquet"


class DataCollector:
    def __init__(
        self,
        exchange_id: str = DEFAULT_EXCHANGE,
        db_url: Optional[str] = None,
        raw_dir: Path = DATA_RAW_DIR,
        max_retries: int = 5,
        base_backoff_sec: float = 2.0,
        enable_db: bool = True,
    ):
        exchange_class = getattr(ccxt, exchange_id)
        self.exchange = exchange_class({"enableRateLimit": True})
        self.exchange_id = exchange_id
        self.raw_dir = Path(raw_dir)
        self.raw_dir.mkdir(parents=True, exist_ok=True)
        self.max_retries = max_retries
        self.base_backoff_sec = base_backoff_sec
        self.enable_db = enable_db

        self.engine = None
        if self.enable_db:
            self.engine = get_engine(db_url)
            init_db(self.engine)

    def raw_parquet_path(self, symbol: str, timeframe: str = "1h") -> Path:
        return self.raw_dir / symbol_to_filename(symbol, timeframe)

    def get_latest_timestamp_ms(self, symbol: str, timeframe: str = "1h") -> Optional[int]:
        """Return latest stored candle timestamp in epoch milliseconds, if any."""
        parquet_path = self.raw_parquet_path(symbol, timeframe)
        latest_dt: Optional[datetime] = None

        if parquet_path.exists():
            df = pl.read_parquet(parquet_path, columns=["timestamp"])
            if len(df) > 0:
                ts_max = df["timestamp"].max()
                if isinstance(ts_max, datetime):
                    latest_dt = ts_max if ts_max.tzinfo else ts_max.replace(tzinfo=timezone.utc)

        if latest_dt is None and self.engine is not None:
            query = text(
                """
                SELECT MAX(timestamp) AS max_ts
                FROM ohlcv
                WHERE exchange = :exchange AND symbol = :symbol AND timeframe = :timeframe
                """
            )
            with self.engine.connect() as conn:
                row = conn.execute(
                    query,
                    {"exchange": self.exchange_id, "symbol": symbol, "timeframe": timeframe},
                ).first()
                if row and row[0] is not None:
                    ts_val = row[0]
                    if isinstance(ts_val, str):
                        ts_val = datetime.fromisoformat(ts_val)
                    latest_dt = ts_val if ts_val.tzinfo else ts_val.replace(tzinfo=timezone.utc)

        if latest_dt is None:
            return None
        return int(latest_dt.timestamp() * 1000)

    def seed_raw_from_processed(
        self,
        symbols: Optional[List[str]] = None,
        timeframe: str = DEFAULT_TIMEFRAME,
        processed_dir: Path = DATA_PROCESSED_DIR,
    ) -> None:
        """
        Bootstrap data/raw/*.parquet (and SQL DB) from existing processed Parquet files
        when raw files are not yet present.
        """
        symbols = symbols or DEFAULT_SYMBOLS
        ohlcv_cols = ["symbol", "timestamp", "open", "high", "low", "close", "volume"]

        for sym in symbols:
            raw_path = self.raw_parquet_path(sym, timeframe)
            if raw_path.exists():
                continue

            safe_sym = sym.replace("/", "_")
            legacy_path = Path(processed_dir) / f"{safe_sym}_features.parquet"
            if not legacy_path.exists():
                continue

            df = pl.read_parquet(legacy_path)
            if not all(c in df.columns for c in ohlcv_cols):
                continue

            raw_df = (
                df.select(ohlcv_cols)
                .with_columns(
                    pl.col("timestamp").dt.replace_time_zone("UTC")
                    if df.schema["timestamp"] == pl.Datetime
                    else pl.col("timestamp")
                )
                .unique(subset=["timestamp"], keep="last")
                .sort("timestamp")
            )
            raw_df.write_parquet(raw_path)
            logger.info(f"[{sym}] Seeded {len(raw_df)} raw candles to {raw_path}")

            if self.engine is not None:
                records = [
                    {
                        "exchange": self.exchange_id,
                        "symbol": sym,
                        "timeframe": timeframe,
                        "timestamp": row["timestamp"],
                        "open": float(row["open"]),
                        "high": float(row["high"]),
                        "low": float(row["low"]),
                        "close": float(row["close"]),
                        "volume": float(row["volume"]),
                    }
                    for row in raw_df.to_dicts()
                ]
                inserted = bulk_upsert_ohlcv(self.engine, records)
                logger.info(f"[{sym}] Seeded {inserted} candles into database.")

    def _merge_and_save_parquet(self, symbol: str, timeframe: str, new_records: List[dict]) -> int:
        if not new_records:
            return 0

        new_df = pl.DataFrame(
            [
                {
                    "symbol": r["symbol"],
                    "timestamp": r["timestamp"],
                    "open": r["open"],
                    "high": r["high"],
                    "low": r["low"],
                    "close": r["close"],
                    "volume": r["volume"],
                }
                for r in new_records
            ]
        ).with_columns(pl.col("timestamp").dt.convert_time_zone("UTC"))

        raw_path = self.raw_parquet_path(symbol, timeframe)
        if raw_path.exists():
            existing = pl.read_parquet(raw_path)
            if existing.schema["timestamp"].time_zone is None:
                existing = existing.with_columns(pl.col("timestamp").dt.replace_time_zone("UTC"))
            else:
                existing = existing.with_columns(pl.col("timestamp").dt.convert_time_zone("UTC"))
            combined = (
                pl.concat([existing, new_df], how="vertical_relaxed")
                .unique(subset=["timestamp"], keep="last")
                .sort("timestamp")
            )
        else:
            combined = new_df.unique(subset=["timestamp"], keep="last").sort("timestamp")

        combined.write_parquet(raw_path)
        return len(combined)

    def fetch_historical_ohlcv(
        self,
        symbol: str,
        timeframe: str = DEFAULT_TIMEFRAME,
        since: Optional[int] = None,
        limit: int = 1000,
        save_parquet: bool = True,
    ) -> int:
        """
        Fetch historical/incremental OHLCV candles from exchange and persist cleanly.
        Raises RuntimeError if `max_retries` consecutive errors occur.
        """
        if since is None:
            latest_ms = self.get_latest_timestamp_ms(symbol, timeframe)
            if latest_ms is not None:
                since = latest_ms + 1
            else:
                days_back = 365 * 3
                since = int((datetime.now(timezone.utc).timestamp() - days_back * 86400) * 1000)

        logger.info(f"Starting fetch for {symbol} ({timeframe}) from {self.exchange_id}, since={since}...")

        current_since = since
        total_fetched = 0
        consecutive_errors = 0
        collected_records: List[dict] = []

        while True:
            try:
                ohlcv = self.exchange.fetch_ohlcv(symbol, timeframe, since=current_since, limit=limit)
                consecutive_errors = 0

                if not ohlcv:
                    break

                last_batch_ms = int(ohlcv[-1][0])
                if current_since is not None and last_batch_ms < current_since:
                    break

                batch_records = [
                    {
                        "exchange": self.exchange_id,
                        "symbol": symbol,
                        "timeframe": timeframe,
                        "timestamp": datetime.fromtimestamp(row[0] / 1000.0, tz=timezone.utc),
                        "open": float(row[1]),
                        "high": float(row[2]),
                        "low": float(row[3]),
                        "close": float(row[4]),
                        "volume": float(row[5]),
                    }
                    for row in ohlcv
                ]

                if self.engine is not None:
                    bulk_upsert_ohlcv(self.engine, batch_records)

                collected_records.extend(batch_records)
                total_fetched += len(batch_records)
                last_ts = batch_records[-1]["timestamp"]
                logger.info(
                    f"[{symbol}] Fetched {len(batch_records)} candles (session total: {total_fetched}). "
                    f"Last timestamp: {last_ts.isoformat()}"
                )

                next_since = last_batch_ms + 1
                if next_since <= (current_since or 0) or len(ohlcv) < limit:
                    break

                current_since = next_since
                rate_limit_sec = max((getattr(self.exchange, "rateLimit", 200) or 200) / 1000.0, 0.05)
                time.sleep(rate_limit_sec)

            except Exception as exc:
                consecutive_errors += 1
                logger.error(
                    f"Error fetching {symbol} (attempt {consecutive_errors}/{self.max_retries}): {exc}"
                )
                if consecutive_errors >= self.max_retries:
                    if save_parquet and collected_records:
                        self._merge_and_save_parquet(symbol, timeframe, collected_records)
                    raise RuntimeError(
                        f"Aborted fetching {symbol} after {self.max_retries} consecutive failures."
                    ) from exc

                backoff = self.base_backoff_sec * (2 ** (consecutive_errors - 1))
                time.sleep(backoff)

        if save_parquet and collected_records:
            total_stored = self._merge_and_save_parquet(symbol, timeframe, collected_records)
            logger.info(f"[{symbol}] Parquet updated ({total_stored} total candles).")

        logger.info(f"Finished fetching {symbol}. New/checked candles this run: {total_fetched}")
        return total_fetched


if __name__ == "__main__":
    collector = DataCollector(DEFAULT_EXCHANGE)
    collector.seed_raw_from_processed()
    for sym in DEFAULT_SYMBOLS:
        collector.fetch_historical_ohlcv(sym, DEFAULT_TIMEFRAME)
