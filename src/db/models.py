"""
SQLAlchemy database models and bulk-upsert helpers for DashPredy.
"""

from typing import Dict, Iterable, List, Optional
from sqlalchemy import (
    Column,
    DateTime,
    Float,
    Index,
    Integer,
    String,
    UniqueConstraint,
    create_engine,
)
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.engine import Engine
from sqlalchemy.orm import declarative_base, sessionmaker

from src.config import get_database_url

Base = declarative_base()


class OHLCV(Base):
    __tablename__ = "ohlcv"
    __table_args__ = (
        UniqueConstraint(
            "exchange",
            "symbol",
            "timeframe",
            "timestamp",
            name="uq_ohlcv_candle",
        ),
        Index("ix_ohlcv_symbol_tf_ts", "symbol", "timeframe", "timestamp"),
    )

    id = Column(Integer, primary_key=True, autoincrement=True)
    exchange = Column(String, nullable=False, index=True)
    symbol = Column(String, nullable=False, index=True)
    timeframe = Column(String, nullable=False, index=True)
    timestamp = Column(DateTime(timezone=True), nullable=False, index=True)
    open = Column(Float, nullable=False)
    high = Column(Float, nullable=False)
    low = Column(Float, nullable=False)
    close = Column(Float, nullable=False)
    volume = Column(Float, nullable=False)


def get_engine(db_url: Optional[str] = None) -> Engine:
    resolved_url = db_url or get_database_url()
    return create_engine(resolved_url, future=True)


def init_db(engine: Engine) -> None:
    Base.metadata.create_all(engine)


def get_session(engine: Engine):
    Session = sessionmaker(bind=engine, future=True)
    return Session()


def bulk_upsert_ohlcv(
    engine: Engine,
    records: Iterable[Dict],
    batch_size: int = 500,
) -> int:
    """
    Insert OHLCV records in batches, ignoring duplicates via ON CONFLICT DO NOTHING
    for PostgreSQL and SQLite (with safe fallback for other dialects).
    Returns number of rows inserted (or attempted when rowcount is driver-unavailable).
    """
    rows: List[Dict] = list(records)
    if not rows:
        return 0

    dialect = engine.dialect.name
    inserted_total = 0

    with engine.begin() as conn:
        for start in range(0, len(rows), batch_size):
            chunk = rows[start : start + batch_size]
            if dialect == "postgresql":
                stmt = pg_insert(OHLCV).values(chunk).on_conflict_do_nothing(
                    constraint="uq_ohlcv_candle"
                )
                res = conn.execute(stmt)
                inserted_total += max(res.rowcount or 0, 0)
            elif dialect == "sqlite":
                stmt = sqlite_insert(OHLCV).values(chunk).on_conflict_do_nothing(
                    index_elements=["exchange", "symbol", "timeframe", "timestamp"]
                )
                res = conn.execute(stmt)
                inserted_total += max(res.rowcount or 0, 0)
            else:
                conn.execute(OHLCV.__table__.insert(), chunk)
                inserted_total += len(chunk)

    return inserted_total
