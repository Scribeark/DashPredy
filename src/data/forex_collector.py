"""
src/data/forex_collector.py
Historical & Live Incremental 1h Collector for Gold (XAUUSD), Forex (EURUSD),
and US Indices (NAS100) via Yahoo Finance Chart JSON feeds (no API key required).
Persists to `data/raw/{SYMBOL}_1h.parquet` and SQL `ohlcv` table.
"""

from datetime import datetime, timezone
import logging
from pathlib import Path
from typing import Dict, List, Optional

import polars as pl
import requests

from src.config import DATA_RAW_DIR
from src.data.collector import symbol_to_filename
from src.db.models import bulk_upsert_ohlcv, get_engine, init_db

logger = logging.getLogger(__name__)

YAHOO_TICKER_MAP: Dict[str, str] = {
    "XAUUSD": "GC=F",
    "EURUSD": "EURUSD=X",
    "GBPUSD": "GBPUSD=X",
    "NAS100": "NQ=F",
    "US30": "YM=F",
}

TRADFI_SYMBOLS: List[str] = ["XAUUSD", "EURUSD", "NAS100"]


class ForexDataCollector:
    BASE_URL = "https://query1.finance.yahoo.com/v8/finance/chart/{ticker}"

    def __init__(
        self,
        raw_dir: Path = DATA_RAW_DIR,
        db_url: Optional[str] = None,
        enable_db: bool = True,
        timeout_sec: float = 15.0,
    ):
        self.raw_dir = Path(raw_dir)
        self.raw_dir.mkdir(parents=True, exist_ok=True)
        self.timeout_sec = timeout_sec
        self.session = requests.Session()
        self.session.headers.update({"User-Agent": "Mozilla/5.0 (Macintosh; DashPredy/1.0)"})

        self.engine = None
        if enable_db:
            self.engine = get_engine(db_url)
            init_db(self.engine)

    def raw_parquet_path(self, symbol: str, timeframe: str = "1h") -> Path:
        return self.raw_dir / symbol_to_filename(symbol, timeframe)

    def fetch_symbol_ohlcv(
        self,
        symbol: str,
        range_str: str = "729d",
        interval: str = "1h",
        save_parquet: bool = True,
    ) -> pl.DataFrame:
        """
        Fetch hourly OHLCV candles for `symbol` (e.g. 'XAUUSD', 'EURUSD', 'NAS100'),
        clean missing/weekend placeholders, merge into Parquet, and upsert to SQL.
        """
        ticker = YAHOO_TICKER_MAP.get(symbol.upper(), symbol)
        url = self.BASE_URL.format(ticker=ticker)
        resp = self.session.get(
            url, params={"interval": interval, "range": range_str}, timeout=self.timeout_sec
        )
        resp.raise_for_status()
        payload = resp.json()

        results = payload.get("chart", {}).get("result")
        if not results:
            raise RuntimeError(f"Empty chart response for {symbol} ({ticker}): {payload}")

        res0 = results[0]
        timestamps = res0.get("timestamp") or []
        quote = (res0.get("indicators", {}).get("quote") or [{}])[0]
        opens = quote.get("open") or []
        highs = quote.get("high") or []
        lows = quote.get("low") or []
        closes = quote.get("close") or []
        volumes = quote.get("volume") or [0.0] * len(timestamps)

        records: List[dict] = []
        for ts, o, h, l, c, v in zip(timestamps, opens, highs, lows, closes, volumes):
            if o is None or h is None or l is None or c is None:
                continue
            if c <= 0 or h <= 0 or l <= 0:
                continue
            dt = datetime.fromtimestamp(int(ts), tz=timezone.utc).replace(
                minute=0, second=0, microsecond=0
            )
            vol_val = float(v) if v is not None and v > 0 else float(abs(h - l) * 1000.0 + 1.0)
            records.append(
                {
                    "exchange": "yahoo_fx",
                    "symbol": symbol.upper(),
                    "timeframe": interval,
                    "timestamp": dt,
                    "open": float(o),
                    "high": float(h),
                    "low": float(l),
                    "close": float(c),
                    "volume": vol_val,
                }
            )

        if not records:
            raise RuntimeError(f"No valid OHLCV bars parsed for {symbol}")

        if self.engine is not None:
            bulk_upsert_ohlcv(self.engine, records)

        new_df = (
            pl.DataFrame(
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
                    for r in records
                ]
            )
            .with_columns(pl.col("timestamp").dt.convert_time_zone("UTC"))
            .unique(subset=["timestamp"], keep="last")
            .sort("timestamp")
        )

        raw_path = self.raw_parquet_path(symbol.upper(), interval)
        if save_parquet:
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
                combined = new_df
            combined.write_parquet(raw_path)
            logger.info(f"[{symbol}] Saved {len(combined)} total 1h bars to {raw_path}")
            return combined

        return new_df


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
    collector = ForexDataCollector()
    for sym in TRADFI_SYMBOLS:
        collector.fetch_symbol_ohlcv(sym, range_str="729d", interval="1h")
