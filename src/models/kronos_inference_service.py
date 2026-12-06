"""
src/models/kronos_inference_service.py

Optional standalone FastAPI microservice hosting the official Hugging Face
`NeoQuasar/Kronos-mini` (or `Kronos-small`) candlestick foundation model.
Deployable on Hugging Face Spaces, Modal, or Railway via `Dockerfile.kronos`;
set `KRONOS_API_URL` in DashPredy environment variables to enable live remote calls.
"""

from __future__ import annotations

import os
from typing import List, Optional

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel

app = FastAPI(title="DashPredy K-Line Forecaster (Powered by Kronos)", version="1.0.0")

_PREDICTOR = None


class CandleItem(BaseModel):
    time: int
    open: float
    high: float
    low: float
    close: float
    volume: float = 0.0


class ForecastRequest(BaseModel):
    symbol: str
    side: str
    candles: List[CandleItem]
    pred_len: int = 6


def get_predictor():
    global _PREDICTOR
    if _PREDICTOR is not None:
        return _PREDICTOR
    try:
        from model import Kronos, KronosPredictor, KronosTokenizer  # from shiyu-coder/Kronos

        model_id = os.getenv("KRONOS_MODEL_ID", "NeoQuasar/Kronos-mini")
        tok_id = os.getenv("KRONOS_TOKENIZER_ID", "NeoQuasar/Kronos-Tokenizer-2k")
        hf_token = os.getenv("HF_TOKEN")
        tok = KronosTokenizer.from_pretrained(tok_id, token=hf_token)
        mdl = Kronos.from_pretrained(model_id, token=hf_token)
        _PREDICTOR = KronosPredictor(model=mdl, tokenizer=tok, device=os.getenv("KRONOS_DEVICE", "cpu"))
        return _PREDICTOR
    except Exception as exc:
        raise RuntimeError(f"Kronos model load failed: {exc}") from exc


@app.get("/health")
def health():
    return {
        "ok": True,
        "model": os.getenv("KRONOS_MODEL_ID", "NeoQuasar/Kronos-mini"),
        "tokenizer": os.getenv("KRONOS_TOKENIZER_ID", "NeoQuasar/Kronos-Tokenizer-2k"),
    }


@app.post("/forecast")
def forecast(req: ForecastRequest, authorization: Optional[str] = Header(default=None)):
    expected_token = (os.getenv("KRONOS_SERVICE_SECRET") or "").strip()
    if expected_token and authorization != f"Bearer {expected_token}":
        raise HTTPException(status_code=401, detail="Unauthorized")
    if len(req.candles) < 32:
        raise HTTPException(status_code=400, detail="At least 32 closed candles required")

    import pandas as pd

    predictor = get_predictor()
    df = pd.DataFrame([c.model_dump() for c in req.candles[-256:]])
    x_ts = pd.to_datetime(df["time"], unit="s")
    step_sec = int(max(60, df["time"].iloc[-1] - df["time"].iloc[-2]))
    y_ts = pd.date_range(start=x_ts.iloc[-1] + pd.Timedelta(seconds=step_sec), periods=req.pred_len, freq=f"{step_sec}s")
    pred_df = predictor.predict(df=df[["open", "high", "low", "close", "volume"]], x_timestamp=x_ts, y_timestamp=y_ts, pred_len=req.pred_len)

    last_close = float(df["close"].iloc[-1])
    target_close = float(pred_df["close"].iloc[-1])
    exp_ret_pct = ((target_close - last_close) / max(1e-9, last_close)) * 100.0
    dir_mult = 1.0 if req.side.upper() == "BUY" else -1.0
    aligned_prob = max(0.05, min(0.95, 0.5 + (exp_ret_pct * dir_mult) * 0.12))

    return {
        "ok": True,
        "symbol": req.symbol,
        "source": "kronos-remote",
        "expectedReturnPct": round(exp_ret_pct, 4),
        "alignedProb": round(aligned_prob, 4),
    }
