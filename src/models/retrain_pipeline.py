"""
src/models/retrain_pipeline.py
DashPredy 5-Stage Continuous ML Retraining & Champion-Challenger Promotion Pipeline.

Run manually or weekly inside Docker (`docker compose --profile train run --rm dashpredy-trainer`):
1. Loads latest processed Parquet feature datasets across Crypto & TradFi symbols.
2. Generates candidate setups across all 11 built-in institutional strategies.
3. Simulates intra-bar Triple-Barrier outcomes net of realistic fees & slippage.
4. Evaluates Purged Walk-Forward out-of-sample performance & checks hard promotion gates:
   - Mean Net OOS R > +0.03R
   - Max OOS Drawdown < 12.0%
   - Minimum sample size >= 80 OOS approved trades
5. Writes versioned Challenger artifact + updates `models/registry.json` (and Supabase `model_registry`).
"""

from __future__ import annotations

import json
import logging
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List

import numpy as np
import pandas as pd

from src.config import DATA_PROCESSED_DIR, MODELS_DIR
from src.models.meta_filter import MetaLabelingGatekeeper, simulate_setup_outcomes
from src.strategies.expanded import generate_all_12_setups

logging.basicConfig(level=logging.INFO, format="%(asctime)s [DashPredy-Trainer] %(levelname)s %(message)s")
logger = logging.getLogger("dashpredy.retrain")


@dataclass
class ChallengerReport:
    model_name: str
    asset_family: str
    version: str
    artifact_path: str
    strategies_count: int
    oos_trades: int
    oos_net_r: float
    oos_mean_r: float
    oos_max_dd_pct: float
    win_rate_pct: float
    passed_gate: bool
    gate_reason: str
    trained_at: str


def evaluate_promotion_gate(
    oos_net_r: float,
    oos_trades: int,
    oos_max_dd_pct: float,
    min_trades: int = 80,
    min_mean_r: float = 0.03,
    max_allowed_dd: float = 12.0,
) -> tuple[bool, str]:
    if oos_trades < min_trades:
        return False, f"Insufficient OOS trades ({oos_trades} < {min_trades})"
    mean_r = oos_net_r / max(oos_trades, 1)
    if mean_r < min_mean_r:
        return False, f"OOS expectancy too low ({mean_r:+.4f}R < +{min_mean_r:.2f}R)"
    if oos_max_dd_pct > max_allowed_dd:
        return False, f"OOS Max DD breached ({oos_max_dd_pct:.2f}% > {max_allowed_dd:.1f}%)"
    return True, f"Passed all gates: {oos_trades} OOS trades, {mean_r:+.3f}R/trade, {oos_max_dd_pct:.2f}% Max DD"


def _compute_max_dd_pct(r_series: List[float], risk_pct: float = 0.005) -> float:
    eq = 1.0
    peak = 1.0
    max_dd = 0.0
    for r in r_series:
        eq *= 1.0 + r * risk_pct
        if eq > peak:
            peak = eq
        dd = (peak - eq) / peak * 100.0
        if dd > max_dd:
            max_dd = dd
    return round(max_dd, 2)


def train_challenger_for_family(
    asset_family: str,
    parquet_files: List[Path],
    purge_bars: int = 48,
) -> ChallengerReport:
    version = datetime.now(timezone.utc).strftime("v2.%Y%m%d.%H%M")
    model_name = f"meta_gatekeeper_{asset_family.lower()}"
    artifact_path = MODELS_DIR / f"{model_name}_{version}.joblib"

    all_train_outcomes = []
    all_oos_outcomes = []
    frames: Dict[str, pd.DataFrame] = {}

    for pf in parquet_files:
        if not pf.exists():
            continue
        df = pd.read_parquet(pf).sort_values("timestamp").reset_index(drop=True)
        if len(df) < 300:
            continue
        sym = pf.stem.split("_")[0].upper()
        frames[sym] = df
        split_idx = int(len(df) * 0.72)
        setups = generate_all_12_setups(df, symbol=sym, rr_ratio=2.5)
        outcomes = simulate_setup_outcomes(df, setups)
        for outcome in outcomes:
            if outcome.setup.bar_index < split_idx - purge_bars:
                all_train_outcomes.append((sym, outcome))
            elif outcome.setup.bar_index >= split_idx:
                all_oos_outcomes.append((sym, outcome))

    if len(all_train_outcomes) < 60 or len(all_oos_outcomes) < 20:
        return ChallengerReport(
            model_name=model_name,
            asset_family=asset_family,
            version=version,
            artifact_path=str(artifact_path),
            strategies_count=11,
            oos_trades=len(all_oos_outcomes),
            oos_net_r=0.0,
            oos_mean_r=0.0,
            oos_max_dd_pct=0.0,
            win_rate_pct=0.0,
            passed_gate=False,
            gate_reason="Not enough local Parquet history yet — run data collector first.",
            trained_at=datetime.now(timezone.utc).isoformat(),
        )

    gatekeeper = MetaLabelingGatekeeper(selectivity_quantile=0.88)
    train_df_map = {sym: df for sym, df in frames.items()}
    gatekeeper.fit_multi(train_df_map, all_train_outcomes)

    oos_r: List[float] = []
    for sym, oc in all_oos_outcomes:
        dec = gatekeeper.evaluate_setup(frames[sym], oc.setup)
        if dec.approved:
            oos_r.append(float(oc.net_r))

    oos_trades = len(oos_r)
    oos_net_r = round(float(np.sum(oos_r)), 2) if oos_r else 0.0
    oos_mean_r = round(oos_net_r / max(oos_trades, 1), 4)
    oos_max_dd = _compute_max_dd_pct(oos_r)
    win_rate = round(float(np.mean([1.0 if r > 0 else 0.0 for r in oos_r]) * 100.0), 2) if oos_r else 0.0
    passed, reason = evaluate_promotion_gate(oos_net_r, oos_trades, oos_max_dd)

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    if passed:
        gatekeeper.save(artifact_path)

    return ChallengerReport(
        model_name=model_name,
        asset_family=asset_family,
        version=version,
        artifact_path=str(artifact_path),
        strategies_count=11,
        oos_trades=oos_trades,
        oos_net_r=oos_net_r,
        oos_mean_r=oos_mean_r,
        oos_max_dd_pct=oos_max_dd,
        win_rate_pct=win_rate,
        passed_gate=passed,
        gate_reason=reason,
        trained_at=datetime.now(timezone.utc).isoformat(),
    )


def run_retraining_cycle() -> List[ChallengerReport]:
    crypto_files = sorted(DATA_PROCESSED_DIR.glob("*USDT*_features.parquet"))
    tradfi_files = [
        p for p in sorted(DATA_PROCESSED_DIR.glob("*_features.parquet"))
        if "USDT" not in p.name.upper()
    ]
    reports = [
        train_challenger_for_family("CRYPTO", crypto_files),
        train_challenger_for_family("FX_METALS", tradfi_files),
    ]
    registry_file = MODELS_DIR / "registry.json"
    existing = []
    if registry_file.exists():
        try:
            existing = json.loads(registry_file.read_text())
        except Exception:
            existing = []
    existing.extend([asdict(r) for r in reports])
    registry_file.write_text(json.dumps(existing[-50:], indent=2))
    for r in reports:
        logger.info("[%s %s] passed=%s | %s", r.model_name, r.version, r.passed_gate, r.gate_reason)
    return reports


if __name__ == "__main__":
    run_retraining_cycle()
