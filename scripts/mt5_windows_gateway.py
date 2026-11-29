"""
scripts/mt5_windows_gateway.py
Drop-in MetaTrader 5 Microservice Gateway for Windows VPS.

How to deploy for Prop-Firm / Forex / Gold accounts:
1. Rent any lightweight Windows VPS near your broker (London/NY, ~$10/mo).
2. Install MetaTrader 5 terminal (logged into your Demo or Prop Challenge account)
   and Python 3.11+ (`pip install MetaTrader5 fastapi uvicorn pydantic`).
3. Set environment variables:
     MT5_LOGIN=12345678
     MT5_PASSWORD=your_mt5_password
     MT5_SERVER=FTMO-Demo
     MT5_BRIDGE_TOKEN=generate_a_strong_secret
4. Run:
     uvicorn scripts.mt5_windows_gateway:app --host 0.0.0.0 --port 8010
5. Point DashPredy's `MT5BridgeAdapter` to `http://<VPS_IP>:8010`.
"""

import os
from typing import Optional
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel

try:
    import MetaTrader5 as mt5  # Only available on Windows
except ImportError:
    mt5 = None

app = FastAPI(title="DashPredy MT5 Execution Gateway")

BRIDGE_TOKEN = os.getenv("MT5_BRIDGE_TOKEN", "change-me-bridge-secret")


def verify_token(x_bridge_token: str = Header(...)) -> None:
    if x_bridge_token != BRIDGE_TOKEN:
        raise HTTPException(status_code=401, detail="Invalid bridge token")


class OrderPayload(BaseModel):
    symbol: str
    direction: str  # 'BUY' or 'SELL'
    volume: float
    sl: float
    tp: float
    deviation: int = 15
    magic: int = 202611
    comment: str = "DASHPREDY"


class ModifyPayload(BaseModel):
    ticket: int
    sl: Optional[float] = None
    tp: Optional[float] = None


def _ensure_mt5() -> None:
    if mt5 is None:
        raise HTTPException(status_code=503, detail="MetaTrader5 package requires Windows host.")
    if mt5.account_info() is None:
        login = int(os.getenv("MT5_LOGIN", "0"))
        password = os.getenv("MT5_PASSWORD", "")
        server = os.getenv("MT5_SERVER", "")
        ok = mt5.initialize(login=login, password=password, server=server) if login else mt5.initialize()
        if not ok:
            raise HTTPException(status_code=503, detail=f"MT5 init failed: {mt5.last_error()}")


def _resolve_fill_mode(sym_info) -> int:
    mode = sym_info.filling_mode
    if mode & 2:
        return mt5.ORDER_FILLING_IOC
    if mode & 1:
        return mt5.ORDER_FILLING_FOK
    return mt5.ORDER_FILLING_RETURN


@app.get("/account", dependencies=[Depends(verify_token)])
def get_account():
    _ensure_mt5()
    acc = mt5.account_info()
    positions = mt5.positions_get() or []
    return {
        "balance": acc.balance,
        "equity": acc.equity,
        "profit": acc.profit,
        "currency": acc.currency,
        "open_positions_count": len(positions),
    }


@app.get("/symbol/{symbol}", dependencies=[Depends(verify_token)])
def get_symbol(symbol: str):
    _ensure_mt5()
    info = mt5.symbol_info(symbol)
    if info is None:
        raise HTTPException(status_code=404, detail=f"Symbol {symbol} not found")
    if not info.visible:
        mt5.symbol_select(symbol, True)
    return {
        "symbol": symbol,
        "tick_size": info.trade_tick_size,
        "tick_value": info.trade_tick_value,
        "volume_min": info.volume_min,
        "volume_max": info.volume_max,
        "volume_step": info.volume_step,
        "spread_points": info.spread,
    }


@app.get("/positions", dependencies=[Depends(verify_token)])
def get_positions():
    _ensure_mt5()
    positions = mt5.positions_get() or []
    return [
        {
            "ticket": p.ticket,
            "symbol": p.symbol,
            "side": 1 if p.type == mt5.ORDER_TYPE_BUY else -1,
            "volume": p.volume,
            "entry_price": p.price_open,
            "sl": p.sl,
            "tp": p.tp,
            "profit": p.profit,
        }
        for p in positions
    ]


@app.post("/order", dependencies=[Depends(verify_token)])
def place_order(payload: OrderPayload):
    _ensure_mt5()
    info = mt5.symbol_info(payload.symbol)
    if info is None:
        raise HTTPException(status_code=404, detail=f"Unknown symbol {payload.symbol}")
    if not info.visible:
        mt5.symbol_select(payload.symbol, True)

    tick = mt5.symbol_info_tick(payload.symbol)
    is_buy = payload.direction.upper() == "BUY"
    req = {
        "action": mt5.TRADE_ACTION_DEAL,
        "symbol": payload.symbol,
        "volume": payload.volume,
        "type": mt5.ORDER_TYPE_BUY if is_buy else mt5.ORDER_TYPE_SELL,
        "price": tick.ask if is_buy else tick.bid,
        "sl": payload.sl,
        "tp": payload.tp,
        "deviation": payload.deviation,
        "magic": payload.magic,
        "comment": payload.comment,
        "type_time": mt5.ORDER_TIME_GTC,
        "type_filling": _resolve_fill_mode(info),
    }
    res = mt5.order_send(req)
    return {
        "success": res.retcode == mt5.TRADE_RETCODE_DONE,
        "order_id": res.order,
        "volume": res.volume,
        "price": res.price,
        "retcode": res.retcode,
        "comment": res.comment,
    }


@app.post("/modify", dependencies=[Depends(verify_token)])
def modify_position(payload: ModifyPayload):
    _ensure_mt5()
    positions = mt5.positions_get(ticket=payload.ticket)
    if not positions:
        raise HTTPException(status_code=404, detail="Position not found")
    pos = positions[0]
    req = {
        "action": mt5.TRADE_ACTION_SLTP,
        "position": pos.ticket,
        "symbol": pos.symbol,
        "sl": payload.sl if payload.sl is not None else pos.sl,
        "tp": payload.tp if payload.tp is not None else pos.tp,
    }
    res = mt5.order_send(req)
    return {"success": res.retcode == mt5.TRADE_RETCODE_DONE, "retcode": res.retcode}


@app.post("/kill-switch", dependencies=[Depends(verify_token)])
def emergency_kill_switch():
    _ensure_mt5()
    for ord_item in mt5.orders_get() or []:
        mt5.order_send({"action": mt5.TRADE_ACTION_REMOVE, "order": ord_item.ticket})

    closed = 0
    for pos in mt5.positions_get() or []:
        info = mt5.symbol_info(pos.symbol)
        tick = mt5.symbol_info_tick(pos.symbol)
        is_buy = pos.type == mt5.ORDER_TYPE_BUY
        req = {
            "action": mt5.TRADE_ACTION_DEAL,
            "position": pos.ticket,
            "symbol": pos.symbol,
            "volume": pos.volume,
            "type": mt5.ORDER_TYPE_SELL if is_buy else mt5.ORDER_TYPE_BUY,
            "price": tick.bid if is_buy else tick.ask,
            "deviation": 30,
            "magic": pos.magic,
            "comment": "PANIC_KILL_SWITCH",
            "type_time": mt5.ORDER_TIME_GTC,
            "type_filling": _resolve_fill_mode(info),
        }
        res = mt5.order_send(req)
        if res.retcode == mt5.TRADE_RETCODE_DONE:
            closed += 1
    return {"closed_count": closed}
