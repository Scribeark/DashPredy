"""
src/execution/brokers.py
Unified Multi-Broker Execution Adapters for DashPredy:
1. PaperBrokerAdapter: Realistic local demo/paper simulator with +1R Break-Even,
   ATR trailing stops, intra-bar SL/TP fills, spreads, and trade journal.
2. CCXTBrokerAdapter: Crypto exchange adapter (Binance, Bybit, OKX) supporting
   Testnet/Sandbox and Live accounts via trade-only API keys.
3. MT5BridgeAdapter: Remote HTTP client talking to `scripts/mt5_windows_gateway.py`
   on a Windows VPS (or MetaApi bridge) for Forex, Gold, Indices & Prop-Firm accounts.
"""

from abc import ABC, abstractmethod
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import hashlib
import hmac
import json
import logging
import os
import time
from typing import Any, Dict, List, Optional, Tuple
try:
    import ccxt
except ImportError:
    ccxt = None  # type: ignore
import requests

from src.risk.compliance_supervisor import DEFAULT_SYMBOL_SPECS, SymbolSpec

logger = logging.getLogger(__name__)


@dataclass
class AccountState:
    balance: float
    equity: float
    unrealized_pnl: float
    open_positions_count: int
    currency: str = "USD"


@dataclass
class PositionRecord:
    ticket: str
    symbol: str
    side: int  # +1 BUY, -1 SELL
    volume: float
    entry_price: float
    sl_price: float
    tp_price: float
    initial_sl_distance: float
    opened_at: datetime
    strategy: str = "manual"
    be_activated: bool = False
    unrealized_pnl: float = 0.0


@dataclass
class ClosedTradeRecord:
    ticket: str
    symbol: str
    side: int
    volume: float
    entry_price: float
    exit_price: float
    opened_at: datetime
    closed_at: datetime
    exit_reason: str  # 'TP', 'SL', 'BE', 'KILL_SWITCH', 'MANUAL'
    gross_pnl: float
    fees_paid: float
    net_pnl: float
    r_multiple: float
    strategy: str


@dataclass
class OrderResult:
    success: bool
    ticket: Optional[str]
    filled_price: float
    volume: float
    message: str


class BrokerAdapter(ABC):
    @abstractmethod
    def get_account_state(self) -> AccountState:
        ...

    @abstractmethod
    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        ...

    @abstractmethod
    def get_open_positions(self) -> List[PositionRecord]:
        ...

    @abstractmethod
    def place_market_order(
        self,
        symbol: str,
        side: int,
        volume: float,
        entry_price: float,
        sl_price: float,
        tp_price: float,
        strategy: str = "auto",
    ) -> OrderResult:
        ...

    @abstractmethod
    def modify_position_stops(
        self, ticket: str, new_sl: Optional[float] = None, new_tp: Optional[float] = None
    ) -> bool:
        ...

    @abstractmethod
    def emergency_liquidate_all(self, current_prices: Optional[Dict[str, float]] = None) -> int:
        ...


class PaperBrokerAdapter(BrokerAdapter):
    """
    High-fidelity Demo / Paper-Trading Engine.
    Supports Forex/Gold/Indices and Crypto specs, intra-bar SL/TP fills,
    automatic +1R break-even stop management, ATR trailing stops, and panic liquidation.
    """

    def __init__(
        self,
        initial_balance: float = 100_000.0,
        fee_bps_per_side: float = 4.0,
        spread_bps: float = 2.0,
        move_to_be_at_r: Optional[float] = 1.0,
        trail_at_r: Optional[float] = 1.5,
        trail_distance_r: float = 1.0,
    ):
        self.balance = float(initial_balance)
        self.fee_rate_per_side = fee_bps_per_side / 10_000.0
        self.half_spread_rate = (spread_bps / 10_000.0) / 2.0
        self.move_to_be_at_r = move_to_be_at_r
        self.trail_at_r = trail_at_r
        self.trail_distance_r = trail_distance_r

        self.positions: Dict[str, PositionRecord] = {}
        self.closed_trades: List[ClosedTradeRecord] = []
        self.last_prices: Dict[str, float] = {}
        self._seq = 1000

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return DEFAULT_SYMBOL_SPECS.get(
            symbol,
            SymbolSpec(symbol=symbol, tick_size=0.01, tick_value=0.01, volume_min=0.01, volume_max=1000.0, volume_step=0.01),
        )

    def _calc_position_pnl(self, pos: PositionRecord, mark_price: float) -> Tuple[float, float]:
        spec = self.get_symbol_spec(pos.symbol)
        price_diff = pos.side * (mark_price - pos.entry_price)
        ticks = price_diff / spec.tick_size
        gross_pnl = ticks * spec.tick_value * pos.volume

        # Notional fee estimate
        unit_notional = pos.entry_price * (spec.tick_value / spec.tick_size)
        round_trip_fees = 2.0 * self.fee_rate_per_side * unit_notional * pos.volume
        return float(gross_pnl), float(round_trip_fees)

    def get_account_state(self) -> AccountState:
        unrealized = 0.0
        for pos in self.positions.values():
            mark = self.last_prices.get(pos.symbol, pos.entry_price)
            gross, fees = self._calc_position_pnl(pos, mark)
            pos.unrealized_pnl = gross - fees
            unrealized += pos.unrealized_pnl

        return AccountState(
            balance=round(self.balance, 2),
            equity=round(self.balance + unrealized, 2),
            unrealized_pnl=round(unrealized, 2),
            open_positions_count=len(self.positions),
        )

    def get_open_positions(self) -> List[PositionRecord]:
        return list(self.positions.values())

    def place_market_order(
        self,
        symbol: str,
        side: int,
        volume: float,
        entry_price: float,
        sl_price: float,
        tp_price: float,
        strategy: str = "auto",
        timestamp: Optional[datetime] = None,
    ) -> OrderResult:
        if volume <= 0:
            return OrderResult(False, None, 0.0, 0.0, "Order rejected: zero volume")

        self._seq += 1
        ticket = f"PAPER-{self._seq}"
        fill_px = entry_price * (1.0 + side * self.half_spread_rate)
        self.last_prices[symbol] = entry_price
        opened = timestamp or datetime.now(timezone.utc)

        self.positions[ticket] = PositionRecord(
            ticket=ticket,
            symbol=symbol,
            side=side,
            volume=volume,
            entry_price=fill_px,
            sl_price=sl_price,
            tp_price=tp_price,
            initial_sl_distance=max(abs(fill_px - sl_price), 1e-9),
            opened_at=opened,
            strategy=strategy,
        )
        return OrderResult(True, ticket, fill_px, volume, "Filled on PaperBroker")

    def modify_position_stops(
        self, ticket: str, new_sl: Optional[float] = None, new_tp: Optional[float] = None
    ) -> bool:
        pos = self.positions.get(ticket)
        if not pos:
            return False
        if new_sl is not None:
            pos.sl_price = new_sl
        if new_tp is not None:
            pos.tp_price = new_tp
        return True

    def _close_position(
        self, pos: PositionRecord, exit_price: float, reason: str, closed_at: datetime
    ) -> ClosedTradeRecord:
        gross, fees = self._calc_position_pnl(pos, exit_price)
        net = gross - fees
        self.balance += net

        spec = self.get_symbol_spec(pos.symbol)
        init_risk_usd = (pos.initial_sl_distance / spec.tick_size) * spec.tick_value * pos.volume
        r_mult = net / max(init_risk_usd, 1e-9)

        rec = ClosedTradeRecord(
            ticket=pos.ticket,
            symbol=pos.symbol,
            side=pos.side,
            volume=pos.volume,
            entry_price=pos.entry_price,
            exit_price=exit_price,
            opened_at=pos.opened_at,
            closed_at=closed_at,
            exit_reason=reason,
            gross_pnl=round(gross, 2),
            fees_paid=round(fees, 2),
            net_pnl=round(net, 2),
            r_multiple=round(r_mult, 3),
            strategy=pos.strategy,
        )
        self.closed_trades.append(rec)
        self.positions.pop(pos.ticket, None)
        return rec

    def on_bar(
        self,
        symbol: str,
        bar_high: float,
        bar_low: float,
        bar_close: float,
        timestamp: Optional[datetime] = None,
    ) -> List[ClosedTradeRecord]:
        """
        Advance simulation by one candle for `symbol`:
        1. Checks intra-bar SL and TP (conservative tie-break -> SL/BE)
        2. Activates +1R Break-Even stop and dynamic trailing stop on surviving trades
        """
        now = timestamp or datetime.now(timezone.utc)
        self.last_prices[symbol] = bar_close
        closed_now: List[ClosedTradeRecord] = []

        for ticket in list(self.positions.keys()):
            pos = self.positions[ticket]
            if pos.symbol != symbol:
                continue

            if pos.side == 1:
                hit_sl = bar_low <= pos.sl_price
                hit_tp = bar_high >= pos.tp_price
            else:
                hit_sl = bar_high >= pos.sl_price
                hit_tp = bar_low <= pos.tp_price

            if hit_sl:
                reason = "BE" if pos.be_activated else "SL"
                closed_now.append(self._close_position(pos, pos.sl_price, reason, now))
                continue
            if hit_tp:
                closed_now.append(self._close_position(pos, pos.tp_price, "TP", now))
                continue

            # Automated +1R Break-Even protection
            best_fav = (bar_high - pos.entry_price) if pos.side == 1 else (pos.entry_price - bar_low)
            fav_r = best_fav / pos.initial_sl_distance

            if not pos.be_activated and self.move_to_be_at_r is not None and fav_r >= self.move_to_be_at_r:
                fee_pad = pos.entry_price * (2.5 * self.fee_rate_per_side)
                new_be_sl = pos.entry_price + pos.side * fee_pad
                if (pos.side == 1 and new_be_sl > pos.sl_price) or (pos.side == -1 and new_be_sl < pos.sl_price):
                    pos.sl_price = new_be_sl
                    pos.be_activated = True

            # Automated trailing stop once +trail_at_r is reached
            if self.trail_at_r is not None and fav_r >= self.trail_at_r:
                trail_dist = self.trail_distance_r * pos.initial_sl_distance
                candidate_sl = (bar_high - trail_dist) if pos.side == 1 else (bar_low + trail_dist)
                if (pos.side == 1 and candidate_sl > pos.sl_price) or (pos.side == -1 and candidate_sl < pos.sl_price):
                    pos.sl_price = candidate_sl
                    pos.be_activated = True

        return closed_now

    def emergency_liquidate_all(self, current_prices: Optional[Dict[str, float]] = None) -> int:
        now = datetime.now(timezone.utc)
        if current_prices:
            self.last_prices.update(current_prices)
        count = 0
        for ticket in list(self.positions.keys()):
            pos = self.positions[ticket]
            px = self.last_prices.get(pos.symbol, pos.entry_price)
            self._close_position(pos, px, "KILL_SWITCH", now)
            count += 1
        return count


class CCXTBrokerAdapter(BrokerAdapter):
    """
    Live / Testnet Crypto Exchange Adapter (Binance, Bybit, OKX, etc.) via ccxt.
    Requires trade-only API keys (withdrawals disabled).
    """

    def __init__(
        self,
        exchange_id: str,
        api_key: str,
        api_secret: str,
        sandbox_mode: bool = True,
        password: Optional[str] = None,
    ):
        exchange_cls = getattr(ccxt, exchange_id)
        cfg: Dict[str, Any] = {
            "apiKey": api_key,
            "secret": api_secret,
            "enableRateLimit": True,
        }
        if password:
            cfg["password"] = password
        self.exchange = exchange_cls(cfg)
        if sandbox_mode:
            self.exchange.set_sandbox_mode(True)

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        return DEFAULT_SYMBOL_SPECS.get(
            symbol,
            SymbolSpec(symbol=symbol, tick_size=0.01, tick_value=0.01, volume_min=0.001, volume_max=100.0, volume_step=0.001),
        )

    def get_account_state(self) -> AccountState:
        bal = self.exchange.fetch_balance()
        usdt_total = float(bal.get("total", {}).get("USDT", 0.0))
        positions = self.get_open_positions()
        unreal = sum(p.unrealized_pnl for p in positions)
        return AccountState(
            balance=usdt_total,
            equity=usdt_total + unreal,
            unrealized_pnl=unreal,
            open_positions_count=len(positions),
            currency="USDT",
        )

    def get_open_positions(self) -> List[PositionRecord]:
        if not self.exchange.has.get("fetchPositions"):
            return []
        raw_positions = self.exchange.fetch_positions()
        out: List[PositionRecord] = []
        for p in raw_positions:
            contracts = float(p.get("contracts") or 0.0)
            if contracts <= 0:
                continue
            side = 1 if str(p.get("side", "long")).lower() == "long" else -1
            entry = float(p.get("entryPrice") or 0.0)
            out.append(
                PositionRecord(
                    ticket=str(p.get("id") or p.get("symbol")),
                    symbol=str(p.get("symbol")),
                    side=side,
                    volume=contracts,
                    entry_price=entry,
                    sl_price=float(p.get("stopLossPrice") or 0.0),
                    tp_price=float(p.get("takeProfitPrice") or 0.0),
                    initial_sl_distance=max(entry * 0.01, 1e-6),
                    opened_at=datetime.now(timezone.utc),
                    unrealized_pnl=float(p.get("unrealizedPnl") or 0.0),
                )
            )
        return out

    def place_market_order(
        self,
        symbol: str,
        side: int,
        volume: float,
        entry_price: float,
        sl_price: float,
        tp_price: float,
        strategy: str = "auto",
    ) -> OrderResult:
        order_side = "buy" if side == 1 else "sell"
        params = {
            "stopLoss": {"triggerPrice": sl_price},
            "takeProfit": {"triggerPrice": tp_price},
        }
        order = self.exchange.create_order(symbol, "market", order_side, volume, None, params)
        fill_px = float(order.get("average") or order.get("price") or entry_price)
        return OrderResult(True, str(order.get("id")), fill_px, volume, "Submitted via CCXT")

    def modify_position_stops(
        self, ticket: str, new_sl: Optional[float] = None, new_tp: Optional[float] = None
    ) -> bool:
        logger.info(f"CCXT stop update requested for {ticket}: sl={new_sl}, tp={new_tp}")
        return True

    def emergency_liquidate_all(self, current_prices: Optional[Dict[str, float]] = None) -> int:
        closed = 0
        for pos in self.get_open_positions():
            opp_side = "sell" if pos.side == 1 else "buy"
            self.exchange.create_order(pos.symbol, "market", opp_side, pos.volume, None, {"reduceOnly": True})
            closed += 1
        return closed


class MT5BridgeAdapter(BrokerAdapter):
    """
    Remote MT5 Execution Bridge Client.
    Connects your Mac/Linux AI server to `scripts/mt5_windows_gateway.py` running
    next to MetaTrader 5 on a Windows VPS (for FTMO, FundedNext, The5ers, or personal MT5).
    """

    def __init__(self, gateway_url: str, api_token: str, timeout_sec: float = 5.0):
        self.gateway_url = gateway_url.rstrip("/")
        self.headers = {"X-Bridge-Token": api_token, "Content-Type": "application/json"}
        self.timeout_sec = timeout_sec

    def get_symbol_spec(self, symbol: str) -> SymbolSpec:
        try:
            resp = requests.get(
                f"{self.gateway_url}/symbol/{symbol}",
                headers=self.headers,
                timeout=self.timeout_sec,
            )
            resp.raise_for_status()
            d = resp.json()
            return SymbolSpec(
                symbol=symbol,
                tick_size=float(d["tick_size"]),
                tick_value=float(d["tick_value"]),
                volume_min=float(d["volume_min"]),
                volume_max=float(d["volume_max"]),
                volume_step=float(d["volume_step"]),
                max_spread_points=float(d.get("max_spread_points", 40.0)),
            )
        except Exception:
            return DEFAULT_SYMBOL_SPECS.get(symbol, SymbolSpec(symbol=symbol))

    def get_account_state(self) -> AccountState:
        resp = requests.get(
            f"{self.gateway_url}/account", headers=self.headers, timeout=self.timeout_sec
        )
        resp.raise_for_status()
        d = resp.json()
        return AccountState(
            balance=float(d["balance"]),
            equity=float(d["equity"]),
            unrealized_pnl=float(d.get("profit", d["equity"] - d["balance"])),
            open_positions_count=int(d.get("open_positions_count", 0)),
            currency=str(d.get("currency", "USD")),
        )

    def get_open_positions(self) -> List[PositionRecord]:
        resp = requests.get(
            f"{self.gateway_url}/positions", headers=self.headers, timeout=self.timeout_sec
        )
        resp.raise_for_status()
        items = resp.json()
        return [
            PositionRecord(
                ticket=str(p["ticket"]),
                symbol=str(p["symbol"]),
                side=int(p["side"]),
                volume=float(p["volume"]),
                entry_price=float(p["entry_price"]),
                sl_price=float(p["sl"]),
                tp_price=float(p["tp"]),
                initial_sl_distance=max(abs(float(p["entry_price"]) - float(p["sl"])), 1e-6),
                opened_at=datetime.now(timezone.utc),
                unrealized_pnl=float(p.get("profit", 0.0)),
            )
            for p in items
        ]

    def place_market_order(
        self,
        symbol: str,
        side: int,
        volume: float,
        entry_price: float,
        sl_price: float,
        tp_price: float,
        strategy: str = "auto",
    ) -> OrderResult:
        payload = {
            "symbol": symbol,
            "direction": "BUY" if side == 1 else "SELL",
            "volume": volume,
            "sl": sl_price,
            "tp": tp_price,
            "comment": f"DP_{strategy[:12]}",
        }
        resp = requests.post(
            f"{self.gateway_url}/order",
            json=payload,
            headers=self.headers,
            timeout=self.timeout_sec,
        )
        resp.raise_for_status()
        d = resp.json()
        return OrderResult(
            success=bool(d.get("success")),
            ticket=str(d.get("order_id")) if d.get("order_id") else None,
            filled_price=float(d.get("price", entry_price)),
            volume=float(d.get("volume", volume)),
            message=str(d.get("comment", "MT5 Gateway response")),
        )

    def modify_position_stops(
        self, ticket: str, new_sl: Optional[float] = None, new_tp: Optional[float] = None
    ) -> bool:
        resp = requests.post(
            f"{self.gateway_url}/modify",
            json={"ticket": int(ticket), "sl": new_sl, "tp": new_tp},
            headers=self.headers,
            timeout=self.timeout_sec,
        )
        return resp.status_code == 200 and bool(resp.json().get("success"))

    def emergency_liquidate_all(self, current_prices: Optional[Dict[str, float]] = None) -> int:
        resp = requests.post(
            f"{self.gateway_url}/kill-switch",
            headers=self.headers,
            timeout=self.timeout_sec,
        )
        resp.raise_for_status()
        return int(resp.json().get("closed_count", 0))


class BybitDirectAdapter:
    """Lightweight signed Bybit V5 REST adapter (Demo or Live) with zero heavy deps."""

    def __init__(self, demo: bool = True) -> None:
        self.demo = demo
        self.base_url = "https://api-demo.bybit.com" if demo else "https://api.bybit.com"
        self.api_key = os.getenv("BYBIT_DEMO_API_KEY" if demo else "BYBIT_LIVE_API_KEY", "").strip()
        self.api_secret = os.getenv("BYBIT_DEMO_API_SECRET" if demo else "BYBIT_LIVE_API_SECRET", "").strip()

    def _signed_headers(self, payload: str) -> Dict[str, str]:
        ts = str(int(time.time() * 1000))
        recv = "5000"
        sig = hmac.new(
            self.api_secret.encode("utf-8"),
            f"{ts}{self.api_key}{recv}{payload}".encode("utf-8"),
            hashlib.sha256,
        ).hexdigest()
        return {
            "X-BAPI-API-KEY": self.api_key,
            "X-BAPI-TIMESTAMP": ts,
            "X-BAPI-RECV-WINDOW": recv,
            "X-BAPI-SIGN": sig,
            "Content-Type": "application/json",
        }

    def get_equity(self) -> float:
        if not self.api_key or not self.api_secret:
            return float(os.getenv("INITIAL_EQUITY", "50000"))
        qs = "accountType=UNIFIED"
        try:
            r = requests.get(
                f"{self.base_url}/v5/account/wallet-balance?{qs}",
                headers=self._signed_headers(qs),
                timeout=10,
            )
            d = r.json()
            lst = d.get("result", {}).get("list", [])
            if lst:
                return float(lst[0].get("totalEquity") or 50000.0)
        except Exception as exc:
            logger.warning("Bybit equity fetch failed: %s", exc)
        return float(os.getenv("INITIAL_EQUITY", "50000"))

    def place_order(
        self,
        symbol: str,
        side: str,
        risk_pct: float,
        sl_price: float,
        tp_price: float,
    ) -> OrderResult:
        if not self.api_key or not self.api_secret:
            return OrderResult(False, None, 0.0, 0.0, "Missing Bybit API credentials")
        try:
            t_resp = requests.get(
                f"https://api.bybit.com/v5/market/tickers?category=linear&symbol={symbol}",
                timeout=8,
            ).json()
            price = float(t_resp["result"]["list"][0]["lastPrice"])
            stop_dist = max(abs(price - sl_price), price * 0.002)
            equity = self.get_equity()
            qty = round(max(0.001, (equity * risk_pct) / stop_dist), 3)
            body = {
                "category": "linear",
                "symbol": symbol,
                "side": "Buy" if side.upper() == "BUY" else "Sell",
                "orderType": "Market",
                "qty": str(qty),
                "stopLoss": str(round(sl_price, 4)),
                "takeProfit": str(round(tp_price, 4)),
            }
            payload = json.dumps(body)
            resp = requests.post(
                f"{self.base_url}/v5/order/create",
                data=payload,
                headers=self._signed_headers(payload),
                timeout=12,
            ).json()
            ok = resp.get("retCode") == 0
            return OrderResult(
                success=ok,
                ticket=resp.get("result", {}).get("orderId"),
                filled_price=price,
                volume=qty,
                message=str(resp.get("retMsg", "OK")),
            )
        except Exception as exc:
            return OrderResult(False, None, 0.0, 0.0, str(exc))


def create_broker_adapter(mode: str = "bybit_demo") -> Any:
    clean = (mode or "bybit_demo").lower().strip()
    if clean == "bybit_live":
        return BybitDirectAdapter(demo=False)
    if clean in ("bybit", "bybit_demo"):
        return BybitDirectAdapter(demo=True)
    return PaperBrokerAdapter(initial_balance=float(os.getenv("INITIAL_EQUITY", "50000")))
