from datetime import datetime, timezone
import pytest

from src.data.collector import DataCollector
from src.db.models import bulk_upsert_ohlcv, get_engine, init_db
from src.features.pipeline import fetch_raw_data


def test_db_unique_constraint_and_bulk_upsert_deduplication(tmp_path):
    """Duplicate candles must be ignored cleanly via ON CONFLICT DO NOTHING."""
    db_url = f"sqlite:///{tmp_path / 'test.db'}"
    engine = get_engine(db_url)
    init_db(engine)

    ts = datetime(2026, 9, 1, 12, 0, tzinfo=timezone.utc)
    candle = {
        "exchange": "binance",
        "symbol": "BTC/USDT",
        "timeframe": "1h",
        "timestamp": ts,
        "open": 60000.0,
        "high": 60500.0,
        "low": 59800.0,
        "close": 60200.0,
        "volume": 123.4,
    }

    first_insert = bulk_upsert_ohlcv(engine, [candle])
    dup_insert = bulk_upsert_ohlcv(engine, [candle, candle])
    assert first_insert == 1
    assert dup_insert == 0

    df = fetch_raw_data("BTC/USDT", timeframe="1h", engine=engine, raw_dir=tmp_path / "empty_raw")
    assert len(df) == 1
    assert df["close"][0] == 60200.0


def test_fetch_raw_data_parameterized_against_sql_injection(tmp_path):
    """Parameterized query safely handles malicious symbol strings without corrupting tables."""
    db_url = f"sqlite:///{tmp_path / 'safe.db'}"
    engine = get_engine(db_url)
    init_db(engine)

    ts = datetime(2026, 9, 1, 12, 0, tzinfo=timezone.utc)
    bulk_upsert_ohlcv(
        engine,
        [
            {
                "exchange": "binance",
                "symbol": "ETH/USDT",
                "timeframe": "1h",
                "timestamp": ts,
                "open": 3000.0,
                "high": 3050.0,
                "low": 2990.0,
                "close": 3020.0,
                "volume": 500.0,
            }
        ],
    )

    malicious_symbol = "ETH/USDT' OR '1'='1'; DROP TABLE ohlcv;--"
    with pytest.raises(FileNotFoundError):
        fetch_raw_data(malicious_symbol, timeframe="1h", engine=engine, raw_dir=tmp_path / "empty_raw")

    # Table and legitimate data remain intact
    eth_df = fetch_raw_data("ETH/USDT", timeframe="1h", engine=engine, raw_dir=tmp_path / "empty_raw")
    assert len(eth_df) == 1


def test_collector_bounded_retries_prevents_infinite_loop(tmp_path, monkeypatch):
    """Collector raises RuntimeError after max_retries instead of looping forever."""
    collector = DataCollector(
        exchange_id="binance",
        raw_dir=tmp_path / "raw",
        max_retries=3,
        base_backoff_sec=0.01,
        enable_db=False,
    )

    calls = {"count": 0}

    def failing_fetch(*args, **kwargs):
        calls["count"] += 1
        raise ConnectionError("Simulated exchange outage")

    monkeypatch.setattr(collector.exchange, "fetch_ohlcv", failing_fetch)

    with pytest.raises(RuntimeError, match="3 consecutive failures"):
        collector.fetch_historical_ohlcv("BTC/USDT", "1h", since=1700000000000)

    assert calls["count"] == 3
