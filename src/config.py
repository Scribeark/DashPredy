"""
Centralized configuration for DashPredy.
Reads settings from environment variables / .env without hardcoded credentials.
"""

import os
from pathlib import Path
from typing import Dict, List
from urllib.parse import quote_plus
from dotenv import load_dotenv

load_dotenv()

PROJECT_ROOT: Path = Path(__file__).resolve().parent.parent
DATA_DIR: Path = PROJECT_ROOT / "data"
DATA_RAW_DIR: Path = DATA_DIR / "raw"
DATA_PROCESSED_DIR: Path = DATA_DIR / "processed"
MODELS_DIR: Path = PROJECT_ROOT / "models"

DEFAULT_EXCHANGE: str = os.getenv("EXCHANGE_ID", "binance")
DEFAULT_SYMBOLS: List[str] = [
    s.strip()
    for s in os.getenv("SYMBOLS", "BTC/USDT,ETH/USDT,SOL/USDT").split(",")
    if s.strip()
]
TRADFI_SYMBOLS: List[str] = ["XAUUSD", "EURUSD", "NAS100"]
ALL_WATCHED_SYMBOLS: List[str] = DEFAULT_SYMBOLS + TRADFI_SYMBOLS
DEFAULT_TIMEFRAME: str = os.getenv("TIMEFRAME", "1h")


def is_tradfi_symbol(symbol: str) -> bool:
    sym = symbol.upper().strip()
    if sym in {"XAUUSD", "EURUSD", "GBPUSD", "USDJPY", "NAS100", "US30", "SPX500"}:
        return True
    return "/" not in sym

# Annualization factors for 24/7 crypto markets
CRYPTO_PERIODS_PER_YEAR: Dict[str, int] = {
    "1m": 525_600,
    "5m": 105_120,
    "15m": 35_040,
    "30m": 17_520,
    "1h": 8_760,
    "4h": 2_190,
    "1d": 365,
}


def get_database_url() -> str:
    """
    Resolve SQLAlchemy database URL from environment.
    1. Uses DATABASE_URL if explicitly provided.
    2. Uses POSTGRES_* variables if POSTGRES_PASSWORD is set.
    3. Falls back to a local SQLite database under data/dashpredy.db for zero-config local/test runs.
    """
    explicit_url = os.getenv("DATABASE_URL")
    if explicit_url:
        return explicit_url

    pg_password = os.getenv("POSTGRES_PASSWORD")
    if pg_password:
        pg_user = os.getenv("POSTGRES_USER", "dashpredy")
        pg_host = os.getenv("POSTGRES_HOST", "localhost")
        pg_port = os.getenv("POSTGRES_PORT", "5432")
        pg_db = os.getenv("POSTGRES_DB", "dashpredy")
        encoded_pw = quote_plus(pg_password)
        return f"postgresql+psycopg2://{pg_user}:{encoded_pw}@{pg_host}:{pg_port}/{pg_db}"

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    sqlite_path = DATA_DIR / "dashpredy.db"
    return f"sqlite:///{sqlite_path}"
