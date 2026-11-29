"""
src/notifications/telegram.py
Telegram Instant Alert Engine + In-App Notification Stream for DashPredy.

Dispatches formatted alerts on:
- Automated trade executions (entry, SL, TP, lot size, AI win probability)
- Realized trade exits (TP, +1.5R Break-Even, Trailing Stop, SL)
- Prop-Firm Circuit-Breaker events (Caution, Soft Halt, Emergency Kill-Switch)
"""

from collections import deque
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import logging
import os
from typing import Deque, Dict, List, Optional
import requests

logger = logging.getLogger(__name__)


@dataclass
class AlertEvent:
    timestamp: str
    category: str  # 'TRADE_OPEN', 'TRADE_CLOSE', 'RISK_SHIELD', 'AI_BLOCK', 'TEST'
    title: str
    message: str
    delivered_telegram: bool

    def to_dict(self) -> Dict:
        return asdict(self)


class TelegramNotifier:
    def __init__(
        self,
        bot_token: Optional[str] = None,
        chat_id: Optional[str] = None,
        notify_ai_blocks: bool = False,
        max_history: int = 100,
        timeout_sec: float = 6.0,
    ):
        self.bot_token = (bot_token if bot_token is not None else os.getenv("TELEGRAM_BOT_TOKEN", "")).strip()
        self.chat_id = (chat_id if chat_id is not None else os.getenv("TELEGRAM_CHAT_ID", "")).strip()
        self.notify_ai_blocks = notify_ai_blocks
        self.timeout_sec = timeout_sec
        self.history: Deque[AlertEvent] = deque(maxlen=max_history)

    @property
    def is_configured(self) -> bool:
        return bool(self.bot_token and self.chat_id)

    def configure(
        self, bot_token: str, chat_id: str, notify_ai_blocks: Optional[bool] = None
    ) -> None:
        self.bot_token = bot_token.strip()
        self.chat_id = chat_id.strip()
        if notify_ai_blocks is not None:
            self.notify_ai_blocks = notify_ai_blocks

    def send_alert(
        self, category: str, title: str, message: str, force_telegram: bool = False
    ) -> AlertEvent:
        now_iso = datetime.now(timezone.utc).isoformat()
        delivered = False

        should_push = force_telegram or (category != "AI_BLOCK" or self.notify_ai_blocks)
        if self.is_configured and should_push:
            url = f"https://api.telegram.org/bot{self.bot_token}/sendMessage"
            text = f"*{title}*\n{message}"
            try:
                resp = requests.post(
                    url,
                    json={
                        "chat_id": self.chat_id,
                        "text": text,
                        "parse_mode": "Markdown",
                        "disable_web_page_preview": True,
                    },
                    timeout=self.timeout_sec,
                )
                delivered = resp.status_code == 200
                if not delivered:
                    logger.warning(f"Telegram send returned {resp.status_code}: {resp.text[:160]}")
            except Exception as exc:
                logger.warning(f"Telegram notification failed: {exc}")

        ev = AlertEvent(
            timestamp=now_iso,
            category=category,
            title=title,
            message=message,
            delivered_telegram=delivered,
        )
        self.history.append(ev)
        return ev

    def notify_execution(self, audit_record: Dict) -> Optional[AlertEvent]:
        status = audit_record.get("status", "")
        sym = audit_record.get("symbol", "")
        direction = audit_record.get("direction", "")
        strat = audit_record.get("strategy", "")

        if status == "EXECUTED":
            wp = (audit_record.get("win_probability") or 0.0) * 100
            er = audit_record.get("expected_r") or 0.0
            msg = (
                f"Symbol: `{sym}` ({direction})\n"
                f"Strategy: `{strat}`\n"
                f"Volume: `{audit_record.get('volume')}` | Entry: `{audit_record.get('entry_price'):.5g}`\n"
                f"SL: `{audit_record.get('sl_price'):.5g}` | TP: `{audit_record.get('tp_price'):.5g}`\n"
                f"AI Gatekeeper: `{wp:.1f}%` win prob (`{er:+.2f}R` EV)\n"
                f"Shield Tier: `{audit_record.get('circuit_breaker_tier')}`"
            )
            return self.send_alert("TRADE_OPEN", f"🟢 Bot Executed {direction} {sym}", msg)

        if status == "BLOCKED_RISK":
            return self.send_alert(
                "RISK_SHIELD",
                f"🛡️ Prop Shield Blocked {sym}",
                f"{audit_record.get('reason')}",
            )

        if status == "BLOCKED_AI":
            return self.send_alert(
                "AI_BLOCK",
                f"🧠 AI Gatekeeper Skipped {sym}",
                f"{audit_record.get('reason')}",
            )
        return None

    def notify_trade_closed(self, closed_trade: Dict) -> AlertEvent:
        sym = closed_trade.get("symbol", "")
        reason = closed_trade.get("exit_reason", "CLOSE")
        pnl = float(closed_trade.get("net_pnl", 0.0))
        rmult = float(closed_trade.get("r_multiple", 0.0))
        icon = "🏆" if pnl > 0 else ("🛡️" if reason == "BE" else "🔴")
        msg = (
            f"Exit Reason: `{reason}`\n"
            f"Entry: `{closed_trade.get('entry_price'):.5g}` -> Exit: `{closed_trade.get('exit_price'):.5g}`\n"
            f"Net P&L: `${pnl:+,.2f}` (`{rmult:+.2f}R`)"
        )
        return self.send_alert("TRADE_CLOSE", f"{icon} Closed {sym} ({reason})", msg)

    def recent_alerts(self, limit: int = 40) -> List[Dict]:
        items = list(self.history)[-limit:]
        items.reverse()
        return [x.to_dict() for x in items]
