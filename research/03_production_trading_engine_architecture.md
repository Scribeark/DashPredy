# Production-Grade Automated Trading Engine: Architecture & Engineering Specification

## Executive Summary & System Overview

Building a robust, institutional-grade automated trading engine capable of managing personal capital across **Cryptocurrency, Forex, and Equities**, while concurrently operating on **Proprietary Trading Firm (Prop Firm)** accounts, requires resolving four core engineering tensions:
1. **Heterogeneous Broker Interfacing:** Unifying synchronous legacy Windows-based protocols (MetaTrader 5), asynchronous REST/WebSocket crypto exchanges (CCXT), complex desktop API gateways (Interactive Brokers TWS/Gateway), and cloud-native REST APIs (Alpaca) into a single, polymorphic execution interface.
2. **Zero-Duplicate Idempotency:** Guaranteeing that transient network disconnects, exchange timeouts, and process crashes never result in double executions or untracked "orphan" fills.
3. **Quantitative Capital Protection:** Enforcing mathematical capital preservation via **Fractional Kelly Criterion**, **Dynamic Volatility Targeting**, and **Portfolio Value-at-Risk (VaR / CVaR)**, while strictly adhering to prop firm daily/trailing drawdown constraints.
4. **Fault-Tolerant Operations:** Ensuring continuous uptime across hybrid cloud/VPS infrastructure, automated "dead man's switch" watchdogs, interactive bidirectional mobile control (Telegram/Discord), and granular time-series auditing via TimescaleDB.

---

## 1. High-Level Architectural Blueprint

```mermaid
flowchart TB
    subgraph MarketDataLayer ["Market Data Ingestion Layer"]
        MD_MT5["MT5 Feed (Forex/Indices)"]
        MD_CCXT["CCXT Pro WS (Binance/Bybit/OKX)"]
        MD_IBKR["IBKR Gateway (Equities/Futures)"]
        MD_ALPACA["Alpaca WS (Equities/Crypto)"]
    end

    subgraph MessagingBus ["Decoupled Event Bus"]
        ZMQ["ZeroMQ IPC / Inproc\n(Sub-millisecond Market Ticks & Signals)"]
        REDIS["Redis Streams\n(Durable Event Log & Cross-Service State)"]
    end

    subgraph StrategyAndRisk ["Intelligence & Gatekeeping Layer"]
        STRAT["Strategy Engine\n(Multi-Timeframe Bar Aggregators & Alphas)"]
        RISK["Pre-Trade Risk Engine & Capital Allocator\n- Fractional Kelly Sizing\n- Volatility Targeting (10-12%)\n- Portfolio VaR/CVaR Gatekeeper\n- Prop Firm Drawdown Sentinel"]
    end

    subgraph ExecutionCore ["Execution & State Management Core"]
        OSM["Idempotent Order State Machine\n(ULID / UUIDv7 Tracking & Reconciliation)"]
        ROUTER["Smart Order Router (SOR)"]
    end

    subgraph BrokerGateways ["Unified Broker Gateway Adapters"]
        GW_MT5["MT5 Gateway (Wine / Windows VPS)"]
        GW_CCXT["CCXT Gateway (Spot & Perps)"]
        GW_IBKR["IBKR Gateway (ib_insync / Headless TWS)"]
        GW_ALPACA["Alpaca Gateway (Cloud REST / WS)"]
    end

    subgraph PersistenceAndOps ["Persistence, Observability & Control"]
        TSDB[("TimescaleDB / PostgreSQL\n(Hypertables: Orders, Fills, Ticks)")]
        PROM["Prometheus + Grafana Dashboard"]
        BOT["Telegram / Discord Ops Bot\n(/status, /pause, /panic_close, /pnl)"]
        WATCHDOG["Dead Man's Switch Watchdog"]
    end

    MD_MT5 --> ZMQ
    MD_CCXT --> ZMQ
    MD_IBKR --> ZMQ
    MD_ALPACA --> ZMQ

    ZMQ --> STRAT
    STRAT -->|SignalEvent| REDIS
    REDIS --> RISK
    RISK -->|ApprovedOrderEvent| OSM
    OSM --> ROUTER
    ROUTER --> GW_MT5
    ROUTER --> GW_CCXT
    ROUTER --> GW_IBKR
    ROUTER --> GW_ALPACA

    GW_MT5 -.->|Fills / State Updates| OSM
    GW_CCXT -.->|Fills / State Updates| OSM
    GW_IBKR -.->|Fills / State Updates| OSM
    GW_ALPACA -.->|Fills / State Updates| OSM

    OSM -->|Audited State Transitions| TSDB
    OSM -.-> PROM
    BOT <-->|Authorized Ops Controls| OSM
    WATCHDOG -.->|Heartbeat Ping / Panic Trigger| OSM
```

---

## 2. Multi-Broker & Multi-Asset Execution Architecture

### 2.1 Unified Broker Abstraction Layer (Python Protocol & ABC)

To prevent strategies from coupling to exchange-specific quirks, the execution engine exposes an asynchronous polymorphic interface: `IBrokerGateway`.

```python
"""
Unified Broker Abstraction Layer (Core Domain Models & Gateway Protocol)
File: src/execution/broker_gateway.py
"""

from __future__ import annotations
import abc
import enum
from dataclasses import dataclass, field
from datetime import datetime
from decimal import Decimal
from typing import AsyncIterator, Dict, List, Optional, Set, Any


class AssetClass(str, enum.Enum):
    CRYPTO_SPOT = "CRYPTO_SPOT"
    CRYPTO_PERP = "CRYPTO_PERP"
    FOREX = "FOREX"
    EQUITY = "EQUITY"
    INDEX = "INDEX"
    COMMODITY = "COMMODITY"


class OrderSide(str, enum.Enum):
    BUY = "BUY"
    SELL = "SELL"


class OrderType(str, enum.Enum):
    MARKET = "MARKET"
    LIMIT = "LIMIT"
    STOP_LOSS = "STOP_LOSS"
    STOP_LIMIT = "STOP_LIMIT"
    TRAILING_STOP = "TRAILING_STOP"


class TimeInForce(str, enum.Enum):
    GTC = "GTC"  # Good Till Cancelled
    IOC = "IOC"  # Immediate or Cancel
    FOK = "FOK"  # Fill or Kill
    DAY = "DAY"  # Day Order


class OrderState(str, enum.Enum):
    PENDING_CREATION = "PENDING_CREATION"
    PENDING_SUBMIT = "PENDING_SUBMIT"
    SUBMITTED = "SUBMITTED"
    PARTIALLY_FILLED = "PARTIALLY_FILLED"
    FILLED = "FILLED"
    PENDING_CANCEL = "PENDING_CANCEL"
    CANCELLED = "CANCELLED"
    REJECTED = "REJECTED"
    EXPIRED = "EXPIRED"


@dataclass(frozen=True)
class Instrument:
    symbol: str               # e.g., "BTC/USDT", "EURUSD", "AAPL"
    broker_symbol: str        # e.g., "BTCUSDT", "EURUSD", "AAPL"
    asset_class: AssetClass
    base_currency: str        # e.g., "BTC", "EUR"
    quote_currency: str       # e.g., "USDT", "USD"
    min_quantity: Decimal
    step_size: Decimal        # Lot step or share increment
    price_tick_size: Decimal  # Minimum price tick
    contract_multiplier: Decimal = Decimal("1.0")  # e.g. 100,000 for standard FX lot


@dataclass(frozen=True)
class OrderRequest:
    client_order_id: str      # Idempotent unique token (UUIDv7/ULID)
    strategy_id: str
    account_id: str
    instrument: Instrument
    side: OrderSide
    order_type: OrderType
    quantity: Decimal
    price: Optional[Decimal] = None
    stop_price: Optional[Decimal] = None
    time_in_force: TimeInForce = TimeInForce.GTC
    reduce_only: bool = False
    metadata: Dict[str, Any] = field(default_factory=dict)


@dataclass
class Fill:
    fill_id: str
    client_order_id: str
    broker_order_id: str
    timestamp: datetime
    price: Decimal
    quantity: Decimal
    fee: Decimal
    fee_currency: str


@dataclass
class OrderResponse:
    client_order_id: str
    broker_order_id: Optional[str]
    state: OrderState
    message: str
    timestamp: datetime
    submitted_price: Optional[Decimal] = None
    filled_quantity: Decimal = Decimal("0")
    remaining_quantity: Decimal = Decimal("0")
    average_fill_price: Optional[Decimal] = None


@dataclass
class Position:
    account_id: str
    instrument: Instrument
    side: OrderSide
    quantity: Decimal
    entry_price: Decimal
    current_price: Decimal
    unrealized_pnl: Decimal
    realized_pnl: Decimal
    liquidation_price: Optional[Decimal] = None
    leverage: Decimal = Decimal("1.0")
    updated_at: datetime = field(default_factory=datetime.utcnow)


@dataclass
class AccountBalance:
    account_id: str
    broker_name: str
    total_equity: Decimal
    available_margin: Decimal
    used_margin: Decimal
    margin_ratio: Decimal
    currency: str
    unrealized_pnl: Decimal
    timestamp: datetime = field(default_factory=datetime.utcnow)


class IBrokerGateway(abc.ABC):
    """Unified Broker Abstract Base Class."""

    @property
    @abc.abstractmethod
    def broker_name(self) -> str:
        """Name of the broker adapter."""
        pass

    @abc.abstractmethod
    async def connect(self) -> None:
        """Establish network connection, authenticate, and initialize streams."""
        pass

    @abc.abstractmethod
    async def disconnect(self) -> None:
        """Gracefully terminate gateway connections."""
        pass

    @abc.abstractmethod
    async def submit_order(self, request: OrderRequest) -> OrderResponse:
        """Idempotently transmit an order to the broker."""
        pass

    @abc.abstractmethod
    async def cancel_order(self, client_order_id: str, broker_order_id: Optional[str] = None) -> OrderResponse:
        """Request order cancellation."""
        pass

    @abc.abstractmethod
    async def modify_order(
        self,
        client_order_id: str,
        new_quantity: Optional[Decimal] = None,
        new_price: Optional[Decimal] = None,
        broker_order_id: Optional[str] = None
    ) -> OrderResponse:
        """Amend an active order."""
        pass

    @abc.abstractmethod
    async def get_order_status(self, client_order_id: str, broker_order_id: Optional[str] = None) -> OrderResponse:
        """Query state of a specific order."""
        pass

    @abc.abstractmethod
    async def get_open_orders(self) -> List[OrderResponse]:
        """Fetch all currently active uncompleted orders."""
        pass

    @abc.abstractmethod
    async def get_positions(self) -> List[Position]:
        """Query current open portfolio positions."""
        pass

    @abc.abstractmethod
    async def get_account_balance(self) -> AccountBalance:
        """Query account equity, margin, and collateral."""
        pass

    @abc.abstractmethod
    async def stream_order_updates(self) -> AsyncIterator[OrderResponse]:
        """Yield real-time order state changes and execution fills."""
        pass
```

---

### 2.2 Deep Dive into Broker-Specific Implementations & Nuances

| Broker / Adapter | Asset Classes | Connection Model | Idempotency / Order Tagging | Critical Quirks & Engineering Workarounds |
| :--- | :--- | :--- | :--- | :--- |
| **MetaTrader 5 (MT5)** | Forex, Indices, CFDs, Commodities | Synchronous C-Python library (`MetaTrader5`), Windows-only IPC | Ticket Number (`order`), Magic Number (`magic`), Client Order Comment (`comment` up to 31 chars) | • Requires Windows OS or Docker Wine with virtual display.<br>• Python API calls (`order_send`) are blocking synchronous C-calls; must be wrapped inside `asyncio.to_thread` or an isolated process worker.<br>• Lot sizing: 1.0 standard lot = 100,000 units. Must query `symbol_info.trade_contract_size` and normalize.<br>• Execution filling modes vary by broker: `ORDER_FILLING_RETURN`, `ORDER_FILLING_IOC`, or `ORDER_FILLING_FOK`. Passing an unsupported filling mode results in instant rejection (`RET_STOPS_INVALID` or `RET_INVALID_FILL`). Slippage deviation must be set explicitly. |
| **CCXT Pro** (Binance, Bybit, OKX) | Crypto Spot, USDT-M / Coin-M Perps | Async WebSockets (`ccxt.pro`) + REST Fallback | `clientOrderId` (exchange-specific length & characters, e.g., max 36 chars alphanumeric) | • Strict API rate limiting (IP & account weight buckets); require token-bucket rate limiters.<br>• Clock drift: Exchanges reject requests if local timestamp drifts $>1000\text{ms}$ (`-1021 INVALID_TIMESTAMP`). Continuous NTP synchronization required.<br>• Dual position mode (Hedge Mode vs One-Way Mode): Perpetual futures orders must supply `positionSide: LONG|SHORT` when hedge mode is enabled.<br>• Precision rules: Price and amount must be rounded to `priceTick` and `lotStep` decimals using string math to avoid IEEE floating-point errors. |
| **Interactive Brokers (IBKR)** | Global Equities, Futures, Options, FX | `ib_insync` (async wrapper over TWS API socket) or Client Portal REST API | `clientOrderId` mapped via `order.orderRef` or `order.orderId` / `order.permId` | • TWS / IB Gateway mandatory daily restart (~23:45 EST) causes connection dropouts; requires headless Docker (`ib-gateway-docker`) with health-check and auto-reauthentication.<br>• Ambiguous contracts: Requesting "AAPL" or "MSFT" requires exact specification of `secType="STK"`, `exchange="SMART"`, `currency="USD"`, `primaryExchange="NASDAQ"`, or distinct `conId`.<br>• Execution tracking: Order ID is session-scoped, while `permId` is permanent across sessions. |
| **Alpaca** | US Equities, Crypto Spot | Cloud-native Async REST + WebSockets (SSE) | Native `client_order_id` (UUID string up to 128 chars) | • Pattern Day Trader (PDT) rule: Accounts under \$25,000 equity are limited to 3 day trades in a rolling 5-day window. Gateway must track day-trade count.<br>• Market hours: Pre-market and after-hours trading requires explicit `extended_hours=True` and `time_in_force=DAY`. Market orders during closed hours are rejected. |

---

### 2.3 Robust Order State Machine & Idempotency Guarantee

#### Deterministic Idempotent Token Generation
To prevent double execution when requests time out or retry:
$$\text{client\_order\_id} = \text{UUIDv7}\left(\text{Timestamp}, \text{NodeID}, \text{SHA256}(\text{StrategyID} + \text{Symbol} + \text{BarTimestamp} + \text{Action} + \text{Sequence})\right)$$
Using **UUIDv7** or **ULID** ensures:
1. **Monotonic time-ordering** for optimal B-Tree index performance in PostgreSQL/TimescaleDB.
2. **Deterministic idempotency:** If the risk engine restarts and replays a signal from the current bar, the generated `client_order_id` is identical, allowing the broker adapter or state store to detect duplicates and reject re-submission.

```mermaid
stateDiagram-v2
    [*] --> PENDING_CREATION: Risk Engine Approves Signal
    PENDING_CREATION --> PENDING_SUBMIT: Assigned Client Order ID
    PENDING_SUBMIT --> SUBMITTED: Broker Acknowledged (REST / WS Ack)
    PENDING_SUBMIT --> REJECTED: Broker Immediate Error / Pre-check Failed
    
    SUBMITTED --> PARTIALLY_FILLED: Partial Execution Report
    SUBMITTED --> FILLED: Full Execution Report
    SUBMITTED --> PENDING_CANCEL: User / Watchdog / Strategy Cancel Req
    SUBMITTED --> REJECTED: Broker Late Rejection
    SUBMITTED --> EXPIRED: Time-In-Force (IOC/FOK/DAY) Expired
    
    PARTIALLY_FILLED --> PARTIALLY_FILLED: Subsequent Partial Fill
    PARTIALLY_FILLED --> FILLED: Remaining Qty Filled
    PARTIALLY_FILLED --> PENDING_CANCEL: User Cancel Req for Remainder
    PARTIALLY_FILLED --> EXPIRED: Remainder Expired
    
    PENDING_CANCEL --> CANCELLED: Broker Confirms Cancellation
    PENDING_CANCEL --> FILLED: In-flight Fill beats Cancellation (Race Condition)
    PENDING_CANCEL --> PARTIALLY_FILLED: Partial Fill beats Cancellation
    
    FILLED --> [*]
    CANCELLED --> [*]
    REJECTED --> [*]
    EXPIRED --> [*]
```

#### Race Condition Handling & Periodic State Reconciliation
1. **In-Flight Fill vs. Cancel Race:** When a cancel request is transmitted while an execution fill is already in flight on the exchange matching engine, the broker may return `OrderFilled` before processing the cancel. The state machine transitions `PENDING_CANCEL` $\to$ `FILLED` cleanly without raising an exception.
2. **WebSocket Early Fill vs. REST Submit Ack:** In high-speed crypto markets, an execution fill event on WebSocket may arrive *before* the HTTP POST response acknowledging order submission. The state machine transitions gracefully: if state is `PENDING_SUBMIT` and a `Fill` arrives, it records the fill, updates `filled_quantity`, and sets state to `FILLED` (or `PARTIALLY_FILLED`), subsequently treating the late REST Ack as a no-op.
3. **Periodic Reconciler Loop:** Every 15 seconds, a background reconciler calls `get_open_orders()` and `get_positions()` from each broker, executing a symmetric set difference against the internal state cache. Any discrepancies trigger an alert and reconcile local state to broker ground truth.

---

### 2.4 Decoupled Event-Driven Messaging Pipeline

```
[ Market Ingestion Worker ]
       │
       ▼ (ZeroMQ IPC / TCP: pub/sub, sub-50µs latency)
[ Strategy Alpha Worker ]
       │
       ▼ (Redis Stream: "stream:signals", consumer groups)
[ Pre-Trade Risk Engine & Capital Allocator ]
       │
       ▼ (Redis Stream: "stream:orders:approved", ack-based delivery)
[ Execution Engine / Order State Machine ]
       │
       ▼ (Asynchronous Gateway Protocol)
[ Broker Exchange Endpoints (MT5 / CCXT / IBKR / Alpaca) ]
```

* **ZeroMQ (IPC / Inproc):** Ideal for high-throughput market data (L1/L2 order book ticks) to collocated strategy alpha workers on the same machine, eliminating broker serialization overhead.
* **Redis Streams (`XADD`, `XREADGROUP`, `XACK`):** Used between Strategy, Risk Engine, and Execution Engine. Provides durability, at-least-once delivery guarantees, consumer group horizontal scaling, and replayability in disaster recovery.

---

## 3. Personal Capital Risk Management & Capital Allocation

### 3.1 Fractional Kelly Criterion for Position Sizing

The classical Kelly Criterion maximizes the expected logarithmic growth rate of wealth:
$$G(f) = \mathbb{E}[\ln(1 + f R)]$$

For discrete binary outcomes with win probability $p$, loss probability $q = 1 - p$, and payoff ratio $b = \frac{\overline{\text{Win}}}{\overline{\text{Loss}}}$:
$$f^* = \frac{p \cdot b - q}{b} = p - \frac{1 - p}{b}$$

For continuous return distributions with expected return $\mu$ and return variance $\sigma^2$:
$$f^* = \frac{\mu - r_f}{\sigma^2}$$

#### Why Full Kelly is Fatal for Real-World Portfolios
1. **Parameter Estimation Uncertainty:** Historical win rate $\hat{p}$ and payoff $\hat{b}$ are stochastic estimators with non-zero standard errors. An overestimation of $p$ by only $5\%$ under Full Kelly leads to overleveraging into the *negative growth zone*, causing guaranteed capital erosion.
2. **Fat Tails & Non-Gaussian Shocks:** Asset returns (especially crypto and forex during geopolitical black-swans) exhibit heavy excess kurtosis. Full Kelly assumes Gaussian/independent outcomes and incurs drawdowns $> 60\%$ with probability $> 30\%$.

#### Fractional Kelly Implementation
We deploy **Quarter-Kelly ($0.25 f^*$)** or **Half-Kelly ($0.50 f^*$)** with empirical rolling Bayesian shrinkage:

```python
"""
Fractional Kelly Position Sizing Module
File: src/risk/kelly_sizer.py
"""

import numpy as np
from dataclasses import dataclass
from typing import List, Optional


@dataclass
class KellyParameters:
    fraction: float = 0.25          # Quarter-Kelly default
    max_position_fraction: float = 0.05  # Max 5% of equity per trade
    min_trades_required: int = 30   # Minimum sample size before Kelly unlocks
    prior_win_rate: float = 0.50    # Bayesian prior (conservative 50%)
    prior_weight: int = 10          # Weight given to prior distribution


class FractionalKellySizer:
    def __init__(self, params: Optional[KellyParameters] = None):
        self.params = params or KellyParameters()

    def calculate_sizing_fraction(self, trade_pnl_returns: List[float]) -> float:
        """
        Calculates optimal fraction of account equity to risk based on rolling PnL returns.
        trade_pnl_returns: List of return percentages per trade (e.g., [0.02, -0.01, 0.035, -0.01])
        """
        n = len(trade_pnl_returns)
        if n < self.params.min_trades_required:
            # Fallback to base flat risk (e.g. 1%) during warm-up phase
            return 0.01

        wins = [r for r in trade_pnl_returns if r > 0]
        losses = [abs(r) for r in trade_pnl_returns if r < 0]

        if not losses or not wins:
            return 0.01

        # Bayesian smoothed win rate (Laplace smoothing with prior)
        empirical_wins = len(wins)
        smoothed_win_rate = (empirical_wins + self.params.prior_weight * self.params.prior_win_rate) / (
            n + self.params.prior_weight
        )

        avg_win = float(np.mean(wins))
        avg_loss = float(np.mean(losses))

        if avg_loss <= 1e-8:
            return 0.01

        payoff_ratio = avg_win / avg_loss

        # Full Kelly Formula: f* = (p * b - q) / b
        q = 1.0 - smoothed_win_rate
        full_kelly = (smoothed_win_rate * payoff_ratio - q) / payoff_ratio

        if full_kelly <= 0:
            # Negative edge detected; halt or zero sizing
            return 0.0

        # Scale by fractional multiplier (Quarter-Kelly)
        optimal_fraction = full_kelly * self.params.fraction

        # Bound by absolute hard maximum risk limit
        return float(min(optimal_fraction, self.params.max_position_fraction))
```

---

### 3.2 Dynamic Volatility Targeting Framework

Volatility targeting dynamically scales overall portfolio exposure inversely to current market volatility to maintain a stationary risk profile:
$$\sigma_{\text{target}} = \text{Constant Annualized Volatility (e.g., } 10\% - 12\% \text{)}$$

#### Leverage Scaling Model
At time $t$, portfolio return volatility $\hat{\sigma}_t$ is estimated using an **Exponentially Weighted Moving Average (EWMA)** ($\lambda = 0.94$) or **GARCH(1,1)**:
$$\hat{\sigma}_{t,\text{ann}} = \sqrt{252} \cdot \sqrt{\lambda \hat{\sigma}_{t-1}^2 + (1 - \lambda) r_{t-1}^2}$$

The portfolio leverage scaler $L_t$ is determined by:
$$L_t = \min\left(L_{\max}, \frac{\sigma_{\text{target}}}{\hat{\sigma}_{t,\text{ann}}}\right)$$

#### Prop Firm Specific Volatility Dampening
Prop firm accounts impose hard drawdown thresholds:
* **Max Daily Loss Ceiling:** e.g., $5.0\%$ of starting daily balance.
* **Max Trailing Drawdown Ceiling:** e.g., $10.0\%$ from the high-water mark.

To prevent sudden breach of prop firm rules during high-volatility regimes, we introduce a **Drawdown Dampening Coefficient** $\kappa_t \in [0, 1]$:
$$\kappa_t = \max\left(0, \frac{\text{MaxDD}_{\text{limit}} - \text{CurrentDD}_t}{\text{MaxDD}_{\text{limit}}}\right)^\gamma \quad (\text{typically } \gamma = 1.5)$$
$$\text{Effective Leverage } L_t^* = L_t \cdot \kappa_t$$
As the account approaches the drawdown ceiling, the allowed volatility and position size shrink exponentially to zero, preventing account liquidation.

---

### 3.3 Portfolio Correlation Matrix & Value at Risk (VaR / CVaR)

Cross-asset automated systems often suffer from **hidden cross-market contagion** (e.g., Bitcoin crashing causing high-beta Tech stocks to dump simultaneously while USD rallies).

#### Covariance Matrix & Portfolio Variance
Let $w = [w_1, w_2, \dots, w_k]^T$ be the portfolio asset weights, and $\mathbf{\Sigma}$ be the **Ledoit-Wolf Shrinkage Covariance Matrix** of asset returns. The portfolio standard deviation is:
$$\sigma_p = \sqrt{w^T \mathbf{\Sigma} w}$$

#### Parametric & Cornish-Fisher VaR
Under standard normality at confidence level $\alpha$ (e.g., $\alpha = 0.99$, $Z_{0.99} = 2.326$):
$$\text{VaR}_\alpha = \sigma_p \cdot Z_\alpha \cdot \sqrt{\Delta t}$$

To account for skewness $S$ and excess kurtosis $K$ in crypto and forex, the **Cornish-Fisher expansion** adjusts the critical value:
$$\tilde{Z}_\alpha = Z_\alpha + \frac{1}{6}(Z_\alpha^2 - 1)S + \frac{1}{24}(Z_\alpha^3 - 3Z_\alpha)K - \frac{1}{36}(2Z_\alpha^3 - 5Z_\alpha)S^2$$
$$\text{VaR}_{\text{CF}, \alpha} = \sigma_p \cdot \tilde{Z}_\alpha \cdot \sqrt{\Delta t}$$

#### Conditional Value at Risk (CVaR / Expected Shortfall)
CVaR measures the expected loss conditional on the loss exceeding the VaR threshold:
$$\text{CVaR}_\alpha = \mathbb{E}[L \mid L \ge \text{VaR}_\alpha] = \sigma_p \cdot \frac{\phi(Z_\alpha)}{1 - \alpha} \cdot \sqrt{\Delta t}$$
where $\phi(\cdot)$ is the standard normal probability density function.

**Pre-Trade Gatekeeper Rule:**
Before any order $i$ of size $\Delta w_i$ is approved:
1. Compute the marginal CVaR: $\Delta \text{CVaR} = \text{CVaR}(w + \Delta w) - \text{CVaR}(w)$.
2. If $\text{CVaR}(w + \Delta w) > \text{CVaR}_{\text{budget}}$, the order is either **scaled down** to meet the budget or **rejected**.

---

### 3.4 Capital Tiering & Segregation Architecture

To insulate core savings from speculative tail-risk, capital is partitioned into three distinct operational tiers:

```
┌────────────────────────────────────────────────────────────────────────┐
│                   TOTAL CAPITAL POOL ($100%)                          │
└────────────────────────────────────────────────────────────────────────┘
                                    │
       ┌────────────────────────────┼───────────────────────────┐
       ▼                            ▼                           ▼
┌───────────────────────┐ ┌───────────────────────┐ ┌──────────────────────┐
│ TIER 1: CORE TREASURY │ │ TIER 2: SYSTEMATIC    │ │ TIER 3: TACTICAL &   │
│ (60% - 70%)           │ │ ALPHA CORE (25% - 35%)│ │ PROP FIRM (5% - 10%) │
│                       │ │                       │ │                      │
│ • Low-beta spot       │ │ • Multi-asset trend   │ │ • High-turnover      │
│ • Short-term T-bills  │ │   following           │ │   arbitrage          │
│ • Staking / Lending   │ │ • Statistical mean-   │ │ • Prop firm account  │
│ • 0x leverage         │ │   reversion           │ │   evaluation fees    │
│ • Offline cold/custody│ │ • Vol-targeted 10-12% │ │ • 1:100 leverage on  │
│                       │ │ • Isolated sub-accts  │ │   external capital   │
└───────────────────────┘ └───────────────────────┘ └──────────────────────┘
```

* **Tier 1 (Core Treasury - 60-70%):** Cold-storage or high-yield custody. Never pledged as trading margin. Provides balance-sheet stability.
* **Tier 2 (Systematic Alpha - 25-35%):** Deployed across personal accounts (IBKR, CCXT) with conservative 1x-2x leverage, running volatility-targeted automated strategies.
* **Tier 3 (Tactical / Prop Firm Sandbox - 5-10%):** High-asymmetry allocation. Used to purchase prop firm challenge accounts ($100k-$400k evaluation challenges). Personal risk is strictly capped at the evaluation fee (\$500-\$1,500), while unlocking \$100k+ of tradeable broker purchasing power.

---

## 4. Operational Resilience, Deployment & Monitoring

### 4.1 Cloud vs VPS Infrastructure Matrix

| Criteria | Cloud Provider (AWS / GCP) | Colocated Financial VPS (Equinix LD4 / NY4) | Recommended Hybrid Architecture |
| :--- | :--- | :--- | :--- |
| **Primary Strength** | Managed databases, global redundancy, IAM, object storage, auto-scaling. | Ultra-low network latency to retail forex brokers & MT5 servers ($<1.5\text{ms}$). | **Central Control Plane on AWS/GCP**, with **Execution Agents on Financial VPS**. |
| **MT5 Compatibility** | Complex (Requires Windows Server EC2 or Wine Docker). Higher cost. | Native Windows Server support with pre-optimized direct cross-connects to brokers. | Run MT5 execution bridge nodes on dedicated London (LD4) or New York (NY4) VPS. |
| **Network Latency** | 20ms - 80ms to retail broker trading servers. | 0.5ms - 2ms direct cross-connect via fiber. | Critical for prop firm news slippage avoidance. |
| **Failover / HA** | Multi-AZ standby, automated container failover (ECS / K8s). | Manual or script-driven failover. | Dual-node Active-Passive configuration with distributed leader election. |

---

### 4.2 High Availability, Failover & Dead Man's Switch

```mermaid
sequenceDiagram
    autonumber
    participant Strategy as Strategy Process
    participant Watchdog as Dead Man's Watchdog
    participant Broker as Broker Gateway (MT5 / CCXT / IBKR)
    participant Ops as Telegram / Discord Bot

    loop Every 5 Seconds
        Strategy->>Watchdog: Heartbeat Ping (Timestamp, State Hash)
        Watchdog-->>Strategy: Heartbeat Ack
    end

    Note over Strategy: Strategy Crashes / OS Freeze / Net Split
    
    Watchdog->>Watchdog: Heartbeat Missed > 15s Threshold!
    Watchdog->>Ops: ALERT: Heartbeat lost! Triggering Panic Failsafe!
    Watchdog->>Broker: EMERGENCY PANIC ACTION: Cancel All Open Orders
    Watchdog->>Broker: Flatten/Hedge At-Risk Positions (Configurable)
    Broker-->>Watchdog: Confirmation of Cancellation
    Watchdog->>Ops: SYSTEM LOCKED. All orders purged. Waiting for manual reset.
```

* **Distributed Mutual Exclusion (Active-Passive):** Using Redis Distributed Locks (`Redlock`) with a 10-second TTL. The active execution worker continuously renews the lease. If the active worker crashes, the standby worker acquires the lock within 10 seconds and initializes reconciliation.
* **Dead Man's Switch:** An isolated daemon running independently of the strategy engine. If the strategy heartbeat is interrupted for $> 15$ seconds, the watchdog directly interfaces with the broker APIs to cancel all active orders.

---

### 4.3 Interactive Bidirectional Telegram & Discord Bot

The operations bot provides real-time alerts and interactive operational control via signed, role-based commands:

```
┌──────────────────────────────────────────────────────────┐
│                   TELEGRAM / DISCORD BOT                 │
├──────────────────────────────────────────────────────────┤
│ Commands:                                                │
│  /status       - Engine health, latency, active brokers  │
│  /positions    - Open positions, unrealized PnL, leverage│
│  /pnl          - Realized daily & weekly performance     │
│  /risk         - Current portfolio VaR, CVaR, & vol target│
│  /pause        - Halt new signal execution (keep pos)    │
│  /resume       - Resume automated signal processing      │
│  /panic_close  - EMERGENCY: Cancel orders & close all pos │
└──────────────────────────────────────────────────────────┘
```

#### Security & Authentication Architecture
* **Strict Whitelist:** Commands accepted exclusively from designated admin Telegram User IDs / Discord Snowflake IDs.
* **Two-Step Destructive Action Confirmation:** Destructive commands like `/panic_close` generate an ephemeral confirmation inline button: `[Confirm Liquidation]` which expires in 15 seconds.
* **Audit Trail:** Every issued bot command is timestamped, cryptographically logged, and recorded in the PostgreSQL audit log.

---

### 4.4 Auditing, Persistent Event Logging & Database Schema

The persistence layer uses **PostgreSQL with TimescaleDB extension** to handle high-frequency time-series events (ticks, fills, equity snapshots) alongside relational tables (accounts, orders, trades).

```sql
-- Production Database Schema for Automated Trading Engine
-- Engine: PostgreSQL 16+ with TimescaleDB

CREATE EXTENSION IF NOT EXISTS timescaledb;

-- 1. Accounts Table (Personal & Prop Firm accounts)
CREATE TABLE accounts (
    account_id VARCHAR(64) PRIMARY KEY,
    broker_name VARCHAR(32) NOT NULL,
    account_type VARCHAR(32) NOT NULL, -- 'PERSONAL_MARGIN', 'PROP_FIRM_EVAL', 'PROP_FIRM_FUNDED'
    currency VARCHAR(10) NOT NULL DEFAULT 'USD',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    max_daily_loss_limit NUMERIC(18, 4),
    max_total_drawdown_limit NUMERIC(18, 4),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Instruments Definition
CREATE TABLE instruments (
    symbol VARCHAR(32) PRIMARY KEY,
    asset_class VARCHAR(32) NOT NULL,
    base_currency VARCHAR(10) NOT NULL,
    quote_currency VARCHAR(10) NOT NULL,
    tick_size NUMERIC(18, 8) NOT NULL,
    lot_step NUMERIC(18, 8) NOT NULL,
    contract_multiplier NUMERIC(18, 4) NOT NULL DEFAULT 1.0,
    is_tradable BOOLEAN NOT NULL DEFAULT TRUE
);

-- 3. Idempotent Orders Table
CREATE TABLE orders (
    client_order_id UUID PRIMARY KEY,
    broker_order_id VARCHAR(128),
    account_id VARCHAR(64) NOT NULL REFERENCES accounts(account_id),
    strategy_id VARCHAR(64) NOT NULL,
    symbol VARCHAR(32) NOT NULL REFERENCES instruments(symbol),
    side VARCHAR(10) NOT NULL,        -- 'BUY', 'SELL'
    order_type VARCHAR(20) NOT NULL,  -- 'MARKET', 'LIMIT', 'STOP_LOSS'
    quantity NUMERIC(18, 8) NOT NULL,
    price NUMERIC(18, 8),
    stop_price NUMERIC(18, 8),
    time_in_force VARCHAR(10) NOT NULL DEFAULT 'GTC',
    current_state VARCHAR(32) NOT NULL, -- 'PENDING_SUBMIT', 'FILLED', etc.
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_orders_account_state ON orders(account_id, current_state);
CREATE INDEX idx_orders_strategy ON orders(strategy_id);

-- 4. Order State History (Audit Log)
CREATE TABLE order_state_transitions (
    transition_id BIGSERIAL PRIMARY KEY,
    client_order_id UUID NOT NULL REFERENCES orders(client_order_id),
    from_state VARCHAR(32) NOT NULL,
    to_state VARCHAR(32) NOT NULL,
    reason TEXT,
    timestamp TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX idx_state_transitions_order ON order_state_transitions(client_order_id, timestamp);

-- 5. Execution Fills Table (TimescaleDB Hypertable)
CREATE TABLE fills (
    fill_time TIMESTAMPTZ NOT NULL,
    fill_id VARCHAR(128) NOT NULL,
    client_order_id UUID NOT NULL REFERENCES orders(client_order_id),
    broker_order_id VARCHAR(128),
    symbol VARCHAR(32) NOT NULL,
    side VARCHAR(10) NOT NULL,
    price NUMERIC(18, 8) NOT NULL,
    quantity NUMERIC(18, 8) NOT NULL,
    fee NUMERIC(18, 8) NOT NULL DEFAULT 0,
    fee_currency VARCHAR(10),
    PRIMARY KEY (fill_time, fill_id)
);

SELECT create_hypertable('fills', 'fill_time');

-- 6. Account Equity Snapshots (TimescaleDB Hypertable)
CREATE TABLE equity_snapshots (
    snapshot_time TIMESTAMPTZ NOT NULL,
    account_id VARCHAR(64) NOT NULL REFERENCES accounts(account_id),
    total_equity NUMERIC(18, 4) NOT NULL,
    available_margin NUMERIC(18, 4) NOT NULL,
    used_margin NUMERIC(18, 4) NOT NULL,
    unrealized_pnl NUMERIC(18, 4) NOT NULL,
    daily_drawdown_pct NUMERIC(8, 4) NOT NULL,
    trailing_drawdown_pct NUMERIC(8, 4) NOT NULL,
    PRIMARY KEY (snapshot_time, account_id)
);

SELECT create_hypertable('equity_snapshots', 'snapshot_time');

-- 7. Risk Audit & Sentinel Events
CREATE TABLE risk_events (
    event_id BIGSERIAL PRIMARY KEY,
    event_time TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    account_id VARCHAR(64) REFERENCES accounts(account_id),
    event_type VARCHAR(64) NOT NULL, -- 'DRAWDOWN_WARNING', 'ORDER_REJECTED_VAR', 'PANIC_KILL_TRIGGERED'
    severity VARCHAR(16) NOT NULL,    -- 'INFO', 'WARNING', 'CRITICAL'
    details JSONB NOT NULL
);
```

---

## 5. Concrete Implementation Blueprint: Complete Pre-Trade Risk Gatekeeper

Here is the complete, production-grade Python pre-trade risk engine combining Kelly, volatility targeting, and VaR:

```python
"""
Pre-Trade Risk Engine & Order Validator
File: src/risk/gatekeeper.py
"""

from __future__ import annotations
import logging
from dataclasses import dataclass
from decimal import Decimal
from typing import Dict, List, Optional, Tuple
import numpy as np
from scipy.stats import norm

from src.execution.broker_gateway import OrderRequest, OrderSide, AccountBalance

logger = logging.getLogger("RiskGatekeeper")


@dataclass
class RiskLimits:
    target_annual_volatility: float = 0.12     # 12% annualized target
    max_portfolio_leverage: float = 3.0        # Hard cap on aggregate gross leverage
    max_single_position_pct: float = 0.05      # Max 5% of equity per instrument
    max_daily_drawdown_pct: float = 0.04       # 4% daily drawdown limit (Prop firm safe)
    max_cvar_99_daily_pct: float = 0.025       # Max 2.5% 1-day 99% CVaR
    kelly_fraction: float = 0.25               # Quarter-Kelly


class PreTradeRiskEngine:
    def __init__(self, limits: RiskLimits):
        self.limits = limits

    def validate_and_size_order(
        self,
        request: OrderRequest,
        account: AccountBalance,
        current_positions: Dict[str, Decimal], # symbol -> notional value
        asset_volatilities: Dict[str, float],  # symbol -> annualized vol
        covariance_matrix: np.ndarray,
        symbol_indices: Dict[str, int],
        recent_trade_returns: List[float]
    ) -> Tuple[bool, Optional[OrderRequest], str]:
        """
        Validates order against risk policies and adjusts size via Kelly & Vol Target.
        Returns: (is_approved, adjusted_order_request, rejection_reason)
        """
        total_equity = float(account.total_equity)
        if total_equity <= 0:
            return False, None, "REJECTED: Account equity is non-positive"

        # 1. Prop Firm Drawdown Sentinel Check
        if account.unrealized_pnl < 0:
            unrealized_loss_pct = abs(float(account.unrealized_pnl)) / total_equity
            if unrealized_loss_pct >= self.limits.max_daily_drawdown_pct:
                return False, None, f"REJECTED: Daily drawdown limit breached ({unrealized_loss_pct:.2%})"

        # 2. Fractional Kelly Sizing Factor
        kelly_fraction = self._calculate_kelly(recent_trade_returns)
        if kelly_fraction <= 0:
            return False, None, "REJECTED: Strategy edge is non-positive under Kelly estimation"

        # 3. Dynamic Volatility Targeting Sizing
        sym = request.instrument.symbol
        asset_vol = asset_volatilities.get(sym, 0.40) # default fallback 40%
        vol_scalar = self.limits.target_annual_volatility / max(asset_vol, 0.01)

        # Base notional target = Equity * KellyFraction * VolScalar
        target_notional = total_equity * kelly_fraction * vol_scalar

        # Cap by single-position maximum allocation
        max_notional_cap = total_equity * self.limits.max_single_position_pct
        final_notional = min(target_notional, max_notional_cap)

        # Compute required quantity based on estimated market price
        est_price = float(request.price) if request.price else float(request.instrument.price_tick_size * 1000)
        calculated_quantity = Decimal(str(round(final_notional / est_price, 4)))

        # Enforce step size and minimum quantity
        step = request.instrument.step_size
        normalized_quantity = (calculated_quantity // step) * step

        if normalized_quantity < request.instrument.min_quantity:
            return False, None, f"REJECTED: Sized quantity {normalized_quantity} below instrument minimum {request.instrument.min_quantity}"

        # 4. Multi-Asset Portfolio VaR & CVaR Gatekeeping Check
        simulated_positions = current_positions.copy()
        notional_delta = float(normalized_quantity * Decimal(str(est_price)))
        if request.side == OrderSide.SELL:
            notional_delta = -notional_delta

        simulated_positions[sym] = simulated_positions.get(sym, Decimal("0")) + Decimal(str(notional_delta))

        # Check total gross leverage
        total_gross_notional = sum(abs(float(v)) for v in simulated_positions.values())
        portfolio_leverage = total_gross_notional / total_equity
        if portfolio_leverage > self.limits.max_portfolio_leverage:
            return False, None, f"REJECTED: Proposed order pushes leverage ({portfolio_leverage:.2f}x) above cap ({self.limits.max_portfolio_leverage}x)"

        # Check 1-Day 99% CVaR
        cvar_pct = self._calculate_portfolio_cvar(
            simulated_positions, total_equity, covariance_matrix, symbol_indices
        )
        if cvar_pct > self.limits.max_cvar_99_daily_pct:
            return False, None, f"REJECTED: Marginal portfolio CVaR ({cvar_pct:.2%}) exceeds limit ({self.limits.max_cvar_99_daily_pct:.2%})"

        # Approved: Construct sized order request
        approved_request = OrderRequest(
            client_order_id=request.client_order_id,
            strategy_id=request.strategy_id,
            account_id=request.account_id,
            instrument=request.instrument,
            side=request.side,
            order_type=request.order_type,
            quantity=normalized_quantity,
            price=request.price,
            stop_price=request.stop_price,
            time_in_force=request.time_in_force,
            reduce_only=request.reduce_only,
            metadata={
                **request.metadata,
                "approved_by_risk": True,
                "calculated_kelly": kelly_fraction,
                "vol_scalar": vol_scalar,
                "est_portfolio_cvar": cvar_pct
            }
        )

        return True, approved_request, "APPROVED"

    def _calculate_kelly(self, returns: List[float]) -> float:
        if len(returns) < 20:
            return 0.01
        wins = [r for r in returns if r > 0]
        losses = [abs(r) for r in returns if r < 0]
        if not wins or not losses:
            return 0.01
        p = len(wins) / len(returns)
        b = np.mean(wins) / np.mean(losses)
        f = (p * b - (1.0 - p)) / b
        return float(max(0.0, f * self.limits.kelly_fraction))

    def _calculate_portfolio_cvar(
        self,
        positions: Dict[str, Decimal],
        equity: float,
        cov_matrix: np.ndarray,
        symbol_indices: Dict[str, int],
        confidence: float = 0.99
    ) -> float:
        weights = np.zeros(len(symbol_indices))
        for sym, notional in positions.items():
            if sym in symbol_indices:
                idx = symbol_indices[sym]
                weights[idx] = float(notional) / equity

        # 1-day variance = w^T * Cov * w (where Cov is daily covariance)
        portfolio_var_daily = weights.T @ cov_matrix @ weights
        if portfolio_var_daily <= 0:
            return 0.0

        portfolio_std_daily = np.sqrt(portfolio_var_daily)
        z = norm.ppf(confidence)
        # CVaR = sigma * phi(z) / (1 - alpha)
        cvar = portfolio_std_daily * (norm.pdf(z) / (1.0 - confidence))
        return float(cvar)
```

---

## 6. Recommended Implementation Roadmap & Tech Stack Summary

1. **Phase 1: Core Foundation & Broker Adapters (Weeks 1-3)**
   * Deploy TimescaleDB / PostgreSQL database migrations.
   * Implement the `IBrokerGateway` protocol for CCXT (Binance/Bybit) and Alpaca first.
   * Build the dedicated MT5 adapter microservice in a Windows VPS / Docker Wine environment.
   * Integrate the headless IB Gateway container with automatic session renewal.
2. **Phase 2: Idempotent State Machine & Messaging Bus (Weeks 4-5)**
   * Build the `OrderStateMachine` with UUIDv7 deterministic token generation.
   * Set up Redis Streams for durable signal and order events; deploy ZeroMQ for local tick processing.
   * Implement the 15-second reconciliation loop between local state and broker active orders.
3. **Phase 3: Quantitative Risk Gatekeeper (Weeks 6-7)**
   * Implement `FractionalKellySizer` and `VolatilityTargeter` with Ledoit-Wolf shrinkage covariance.
   * Implement strict daily/trailing drawdown constraints for prop firm accounts.
   * Backtest the risk gatekeeper against historical black-swan scenarios (e.g., March 2020 crash, FTX collapse).
4. **Phase 4: Operations, Alerts & Failover (Weeks 8-9)**
   * Deploy the interactive Telegram/Discord control bot with two-step `/panic_close` confirmation.
   * Set up Prometheus and Grafana dashboards tracking fill rates, slippage, latency, and VaR.
   * Deploy the independent Dead Man's Switch watchdog on an isolated monitor node.
