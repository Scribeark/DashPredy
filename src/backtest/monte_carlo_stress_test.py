"""
Production-Grade Monte Carlo Stress Testing & Ruin Probability Framework for Algorithmic Trading.

Methodologies:
1. Trade Sequence Resampling (Shuffle, IID Bootstrap, and Politis-Romano Stationary Block Bootstrap)
2. Stochastic Adverse Slippage & Latency Jittering
3. Empirical & Analytical Risk of Ruin (RoR)
4. Value at Risk (VaR 95/99) & Conditional Value at Risk (CVaR / Expected Shortfall)
5. Drawdown Duration & Underwater Period Quantiles
"""

from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple, Union
import numpy as np
import pandas as pd


@dataclass
class MonteCarloConfig:
    n_simulations: int = 1000            # Number of simulated equity paths
    ruin_threshold_pct: float = 0.25     # 25% drawdown defines "Ruin"
    initial_capital: float = 100000.0    # Starting portfolio equity
    confidence_level: float = 0.95       # Confidence level for VaR / CVaR / MaxDD
    avg_block_size: int = 10             # Expected block length for Stationary Block Bootstrap
    slippage_jitter_mean_bps: float = 3.0  # Additional adverse slippage in bps
    slippage_jitter_std_bps: float = 2.0   # Jitter standard deviation


@dataclass
class MonteCarloResults:
    ruin_probability: float
    max_drawdown_median: float
    max_drawdown_p95: float
    max_drawdown_p99: float
    max_drawdown_worst: float
    max_drawdown_duration_bars: float
    var_95: float
    cvar_95: float
    var_99: float
    cvar_99: float
    median_terminal_equity: float
    p05_terminal_equity: float
    p95_terminal_equity: float
    all_final_equities: np.ndarray
    all_max_drawdowns: np.ndarray


class MonteCarloStressTester:
    """
    Simulates thousands of synthetic market histories to stress-test trading strategies.
    """

    def __init__(self, config: Optional[MonteCarloConfig] = None):
        self.config = config or MonteCarloConfig()

    def stationary_block_bootstrap(self, returns: np.ndarray, n_samples: int) -> np.ndarray:
        """
        Politis & Romano (1994) Stationary Block Bootstrap.
        Samples contiguous blocks whose lengths are geometrically distributed with parameter p = 1 / avg_block_size.
        Preserves autocorrelation and volatility clustering without boundary artifacts.
        """
        n = len(returns)
        if n == 0:
            return np.array([])

        p = 1.0 / max(self.config.avg_block_size, 1)
        simulated_returns = np.empty(n_samples)
        
        idx = np.random.randint(0, n)
        for i in range(n_samples):
            # With probability p, start a new random block; otherwise continue sequentially
            if np.random.rand() < p:
                idx = np.random.randint(0, n)
            else:
                idx = (idx + 1) % n
            simulated_returns[i] = returns[idx]

        return simulated_returns

    def apply_slippage_jitter(self, trade_returns: np.ndarray) -> np.ndarray:
        """
        Injects stochastic adverse slippage penalty (in basis points) into returns.
        Simulates unexpected latency spikes, widened bid-ask spreads, and flash liquidations.
        """
        # Adverse slippage penalty is always non-negative against the trader (strictly degrades return)
        jitter_bps = np.maximum(
            0.0,
            np.random.normal(
                loc=self.config.slippage_jitter_mean_bps,
                scale=self.config.slippage_jitter_std_bps,
                size=len(trade_returns)
            )
        )
        jitter_pct = jitter_bps / 10000.0
        return trade_returns - jitter_pct

    def compute_drawdown_series(self, equity_curve: np.ndarray) -> Tuple[np.ndarray, float, int]:
        """
        Computes the drawdown array, peak-to-trough max drawdown, and maximum drawdown duration (in bars).
        """
        running_max = np.maximum.accumulate(equity_curve)
        # Avoid division by zero
        running_max[running_max == 0] = 1e-6
        drawdowns = (running_max - equity_curve) / running_max
        max_dd = float(np.max(drawdowns))

        # Calculate max duration underwater
        is_underwater = drawdowns > 1e-5
        max_duration = 0
        current_duration = 0
        for uw in is_underwater:
            if uw:
                current_duration += 1
                if current_duration > max_duration:
                    max_duration = current_duration
            else:
                current_duration = 0

        return drawdowns, max_dd, max_duration

    def run_simulation(
        self,
        trade_returns: Union[np.ndarray, List[float], pd.Series],
        method: str = "stationary_block"  # 'stationary_block', 'iid_bootstrap', 'shuffle'
    ) -> MonteCarloResults:
        """
        Executes N Monte Carlo simulations of the strategy equity path.
        """
        if isinstance(trade_returns, (list, pd.Series)):
            returns = np.array(trade_returns, dtype=np.float64)
        else:
            returns = trade_returns.astype(np.float64)

        n_trades = len(returns)
        if n_trades == 0:
            raise ValueError("trade_returns must contain at least one trade.")

        n_sims = self.config.n_simulations
        init_cap = self.config.initial_capital
        ruin_dd_limit = self.config.ruin_threshold_pct

        ruin_count = 0
        max_dds = np.empty(n_sims)
        max_durations = np.empty(n_sims)
        final_equities = np.empty(n_sims)

        for s in range(n_sims):
            # 1. Resample trade sequence
            if method == "stationary_block":
                sim_rets = self.stationary_block_bootstrap(returns, n_trades)
            elif method == "iid_bootstrap":
                sim_rets = np.random.choice(returns, size=n_trades, replace=True)
            elif method == "shuffle":
                sim_rets = np.random.permutation(returns)
            else:
                raise ValueError(f"Unknown resampling method: {method}")

            # 2. Apply adverse slippage jittering
            jittered_rets = self.apply_slippage_jitter(sim_rets)

            # 3. Construct compounding equity path
            # Multiplicative compounding: E_t = E_0 * prod(1 + r_i)
            # Add floor at 0 to prevent negative capital
            equity_curve = init_cap * np.cumprod(np.maximum(0.0, 1.0 + jittered_rets))
            equity_curve = np.insert(equity_curve, 0, init_cap)

            # 4. Compute drawdowns
            _, max_dd, max_dur = self.compute_drawdown_series(equity_curve)
            max_dds[s] = max_dd
            max_durations[s] = max_dur
            final_equities[s] = equity_curve[-1]

            # 5. Check if ruined
            if max_dd >= ruin_dd_limit or equity_curve[-1] <= init_cap * (1.0 - ruin_dd_limit):
                ruin_count += 1

        # Calculate statistics
        ruin_prob = ruin_count / n_sims

        # Terminal percentage returns
        terminal_returns = (final_equities - init_cap) / init_cap
        # VaR and CVaR calculations on terminal returns
        # VaR_alpha is negative percentile
        var_95 = -float(np.percentile(terminal_returns, 5))
        cvar_95_slice = terminal_returns[terminal_returns <= -var_95]
        cvar_95 = -float(np.mean(cvar_95_slice)) if len(cvar_95_slice) > 0 else var_95

        var_99 = -float(np.percentile(terminal_returns, 1))
        cvar_99_slice = terminal_returns[terminal_returns <= -var_99]
        cvar_99 = -float(np.mean(cvar_99_slice)) if len(cvar_99_slice) > 0 else var_99

        return MonteCarloResults(
            ruin_probability=ruin_prob,
            max_drawdown_median=float(np.median(max_dds)),
            max_drawdown_p95=float(np.percentile(max_dds, 95)),
            max_drawdown_p99=float(np.percentile(max_dds, 99)),
            max_drawdown_worst=float(np.max(max_dds)),
            max_drawdown_duration_bars=float(np.median(max_durations)),
            var_95=var_95,
            cvar_95=cvar_95,
            var_99=var_99,
            cvar_99=cvar_99,
            median_terminal_equity=float(np.median(final_equities)),
            p05_terminal_equity=float(np.percentile(final_equities, 5)),
            p95_terminal_equity=float(np.percentile(final_equities, 95)),
            all_final_equities=final_equities,
            all_max_drawdowns=max_dds
        )
