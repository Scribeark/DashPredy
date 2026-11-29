"""
src/risk/news_filter.py
High-Impact Economic News Blackout Filter for Prop-Firm & Retail Protection.
Blocks trade execution around Tier-1 macro releases (CPI, NFP, FOMC, Rate Decisions).
"""

from datetime import datetime, timedelta, timezone
import logging
from typing import Dict, List, Optional, Tuple
import requests

logger = logging.getLogger(__name__)


class EconomicNewsFilter:
    CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"

    def __init__(self, pre_buffer_mins: int = 10, post_buffer_mins: int = 10):
        self.pre_buffer = timedelta(minutes=pre_buffer_mins)
        self.post_buffer = timedelta(minutes=post_buffer_mins)
        self.cached_events: List[Dict] = []
        self.last_fetch: Optional[datetime] = None

    def set_events(self, events: List[Dict]) -> None:
        """Inject custom or historical high-impact events (each dict: title, country, time_utc)."""
        normalized = []
        for ev in events:
            t = ev["time_utc"]
            if isinstance(t, str):
                t = datetime.fromisoformat(t)
            if t.tzinfo is None:
                t = t.replace(tzinfo=timezone.utc)
            else:
                t = t.astimezone(timezone.utc)
            normalized.append(
                {
                    "title": ev.get("title", "Economic Release"),
                    "country": ev.get("country", "USD").upper(),
                    "time_utc": t,
                }
            )
        self.cached_events = normalized

    def refresh_calendar(self, timeout: float = 8.0) -> int:
        """Fetch this week's high-impact economic calendar from ForexFactory JSON feed."""
        try:
            resp = requests.get(self.CALENDAR_URL, timeout=timeout)
            if resp.status_code == 200:
                raw_data = resp.json()
                parsed = []
                for ev in raw_data:
                    if ev.get("impact") == "High" and ev.get("date"):
                        ev_time = datetime.fromisoformat(ev["date"]).astimezone(timezone.utc)
                        parsed.append(
                            {
                                "title": ev.get("title", "High Impact Event"),
                                "country": str(ev.get("country", "USD")).upper(),
                                "time_utc": ev_time,
                            }
                        )
                self.cached_events = parsed
                self.last_fetch = datetime.now(timezone.utc)
                logger.info(f"Loaded {len(self.cached_events)} high-impact economic events.")
                return len(self.cached_events)
        except Exception as exc:
            logger.warning(f"News calendar refresh skipped/failed: {exc}")
        return 0

    @staticmethod
    def extract_relevant_currencies(symbol: str) -> List[str]:
        sym = symbol.upper()
        currencies = []
        for cur in ("USD", "EUR", "GBP", "JPY", "AUD", "CAD", "NZD", "CHF"):
            if cur in sym:
                currencies.append(cur)
        # Gold, US indices, and USDT-quoted crypto react strongly to Tier-1 USD macro news
        if any(tag in sym for tag in ("XAU", "GOLD", "NAS", "US30", "SPX", "USDT", "BTC", "ETH", "SOL")):
            if "USD" not in currencies:
                currencies.append("USD")
        return currencies

    def check_blackout(
        self, symbol: str, current_utc: Optional[datetime] = None
    ) -> Tuple[bool, str]:
        """Return (is_blackout_active, reason)."""
        now_utc = current_utc or datetime.now(timezone.utc)
        if now_utc.tzinfo is None:
            now_utc = now_utc.replace(tzinfo=timezone.utc)

        relevant = set(self.extract_relevant_currencies(symbol))
        for ev in self.cached_events:
            if ev["country"] in relevant:
                start_w = ev["time_utc"] - self.pre_buffer
                end_w = ev["time_utc"] + self.post_buffer
                if start_w <= now_utc <= end_w:
                    reason = (
                        f"High-impact {ev['country']} news blackout: '{ev['title']}' "
                        f"at {ev['time_utc'].strftime('%Y-%m-%d %H:%M UTC')}"
                    )
                    return True, reason
        return False, "CLEAR"
