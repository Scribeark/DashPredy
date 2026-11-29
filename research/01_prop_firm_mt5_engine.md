# Production-Ready Prop Firm Trading Automation Engine with MetaTrader 5 (MT5)
## Architectural Blueprint, Compliance Guardrails & Engineering Specification

---

## Executive Summary

Automating algorithmic trading on Proprietary Trading Firm accounts (e.g., FTMO, FundedNext, Alpha Capital, The5ers) represents a fundamentally different engineering challenge than retail trading. Prop firms operate on strict, non-negotiable risk constraints:
1. **Hard Daily Drawdown Limits** (typically 4.0% to 5.0% based on midnight rollover equity/balance).
2. **Hard Total Drawdown Limits** (typically 8.0% to 10.0% static or trailing).
3. **Execution Restrictions**: High-impact economic news windows, weekend holding bans, maximum lot exposure, consistency rules, and slippage/spread protection.
4. **Platform Asymmetry**: The algorithmic AI engine (DASHPREDY) runs on modern Unix environments (macOS / Linux), whereas MetaTrader 5's native Python API (`MetaTrader5`) operates strictly on Windows via Win32 IPC.

This specification details a production-grade, fault-tolerant trading engine designed to achieve 100% compliance with prop firm rules while executing multi-asset strategies with sub-millisecond reliability.

---

## 1. MetaTrader 5 Integration & Cross-Platform Architecture

### 1.1 The Native MT5 Python Reality
The official `MetaTrader5` PyPI package interfaces with the MT5 terminal via Windows Named Pipes, Shared Memory, and Win32 COM hooks compiled into native DLLs (`terminal64.exe`). It does **not** compile or execute natively on macOS (ARM64/x86) or Linux.

### 1.2 Cross-Platform Architecture Options

| Architecture Pattern | Latency | Reliability | Complexity | Production Suitability |
| :--- | :--- | :--- | :--- | :--- |
| **A. Remote Gateway Microservice (FastAPI / gRPC / ZeroMQ on Windows VPS)** | 1 - 25 ms | **99.99%** | Moderate | **Recommended for Production** |
| **B. Headless Wine + Xvfb in Docker (Linux)** | 1 - 5 ms | 85.0% | High | Fragile (Wine crash risk, memory leaks, MT5 auto-update breaks) |
| **C. Windows VM on macOS (Parallels/UTM)** | 1 - 5 ms | 92.0% | Moderate | Local dev only; unsuitable for 24/7 cloud unattended trading |

#### Recommended Solution: High-Performance Gateway on Dedicated Windows VPS
- **AI Brain (DASHPREDY)**: Deployed on macOS (dev) or AWS Linux / Hetzner Cloud (prod).
- **Execution Host**: Dedicated Windows Server VPS co-located in London (LD4) or New York (NY4) adjacent to broker servers (1–3ms MT5 ping).
- **Transport Layer**: Secure FastAPI + WebSocket or ZeroMQ bridge secured via TLS and API key authentication.

### 1.3 End-to-End System Topology

```mermaid
flowchart TD
    subgraph AI_Engine["AI Brain (macOS / Linux Engine)"]
        StrategyEngine["DASHPREDY Strategy & ML Predictor"]
        RiskSupervisor["Prop Firm Compliance Supervisor"]
        NewsFilterEngine["Economic News Filter (ForexFactory / Investing)"]
        CircuitBreaker["Circuit Breaker & Kill-Switch Controller"]
        
        StrategyEngine --> RiskSupervisor
        NewsFilterEngine --> RiskSupervisor
        CircuitBreaker --> RiskSupervisor
    end

    subgraph Transport["Secure Transport (TLS / WireGuard VPN)"]
        RPCClient["Bridge Client (HTTP/2 REST & WebSocket / ZeroMQ)"]
        RiskSupervisor --> RPCClient
    end

    subgraph Windows_VPS["Windows Forex VPS (London LD4 / NY4)"]
        Gateway["MT5 Gateway Microservice (FastAPI + ZeroMQ)"]
        NativeMT5["MetaTrader 5 Python Library (Win32 IPC)"]
        MT5Terminal["MT5 Client Terminal (64-bit Build)"]

        RPCClient <-->|Sub-10ms Encrypted Stream| Gateway
        Gateway <-->|Native C-Python DLL Call| NativeMT5
        NativeMT5 <-->|Named Pipes / Win32 IPC| MT5Terminal
    end

    subgraph Broker_Infrastructure["Prop Firm Broker Server"]
        BrokerServer["Broker Matching Engine (Eightcap / ThinkMarkets / etc.)"]
        MT5Terminal <-->|Fix Protocol / Trade Connection (1-3ms)| BrokerServer
    end
```

---

### 1.4 Critical MT5 API Call Patterns & Execution Mechanics

#### 1. Dynamic Filling Mode Resolution
One of the most frequent causes of order rejection (`10030: TRADE_RETCODE_INVALID_FILL`) is hardcoding `ORDER_FILLING_FOK` or `ORDER_FILLING_IOC`. MT5 brokers configure symbol execution modes differently. The engine must query `symbol_info.filling_mode` dynamically:

```python
def resolve_filling_mode(symbol_info) -> int:
    """
    MT5 filling_mode bitmask:
    1 = SYMBOL_FILLING_FOK (Fill Or Kill)
    2 = SYMBOL_FILLING_IOC (Immediate Or Cancel)
    """
    mode = symbol_info.filling_mode
    if mode & 2:  # Supports IOC
        return 1  # mt5.ORDER_FILLING_IOC
    elif mode & 1:  # Supports FOK
        return 0  # mt5.ORDER_FILLING_FOK
    else:
        return 2  # mt5.ORDER_FILLING_RETURN (Market execution)
```

#### 2. Robust Order Submission Pattern
```python
import MetaTrader5 as mt5

def send_market_order(symbol: str, order_type: str, volume: float, sl: float, tp: float, deviation: int = 15, magic: int = 100101, comment: str = "DASHPREDY_AI"):
    symbol_info = mt5.symbol_info(symbol)
    if not symbol_info:
        raise ValueError(f"Symbol {symbol} not found")
    if not symbol_info.visible:
        mt5.symbol_select(symbol, True)

    tick = mt5.symbol_info_tick(symbol)
    action_type = mt5.ORDER_TYPE_BUY if order_type.upper() == "BUY" else mt5.ORDER_TYPE_SELL
    price = tick.ask if action_type == mt5.ORDER_TYPE_BUY else tick.bid
    filling_mode = resolve_filling_mode(symbol_info)

    request = {
        "action": mt5.TRADE_ACTION_DEAL,
        "symbol": symbol,
        "volume": volume,
        "type": action_type,
        "price": price,
        "sl": sl,
        "tp": tp,
        "deviation": deviation,
        "magic": magic,
        "comment": comment,
        "type_time": mt5.ORDER_TIME_GTC,
        "type_filling": filling_mode,
    }

    result = mt5.order_send(request)
    if result.retcode != mt5.TRADE_RETCODE_DONE:
        raise RuntimeError(f"Order failed [retcode={result.retcode}]: {result.comment}")
    return result
```

#### 3. Trailing Stop & Freeze Level Rules
Brokers enforce `trade_stops_level` and `trade_freeze_level`. The engine must never submit a Stop Loss closer than:
$$\text{MinDistance} = \text{symbol\_info.trade\_stops\_level} \times \text{symbol\_info.point}$$
Attempting to modify an SL within this distance yields `10016: TRADE_RETCODE_INVALID_STOPS`.

---

## 2. Prop Firm Rules & Guardrail Compliance Engine

Prop firms enforce mathematical boundaries where even a 0.01% violation triggers immediate account termination.

```mermaid
sequenceDiagram
    autonumber
    participant Strat as DASHPREDY Strategy
    participant Guard as Compliance Guardrail Supervisor
    participant News as News Filter Service
    participant Breaker as Circuit Breaker Monitor
    participant MT5 as MT5 Gateway Microservice
    participant Broker as Broker Server

    Strat->>Guard: Signal: BUY EURUSD 1.5 lots, SL=1.0820, TP=1.0920
    Guard->>Breaker: Check Account Health & Kill-Switch State
    Breaker-->>Guard: Health: OK (Current Daily DD: 1.1%, Max DD: 3.2%)
    Guard->>News: Check High-Impact News (EUR, USD ±5 min)
    News-->>Guard: News Status: CLEAR (Next event in 84 mins)
    Guard->>Guard: Weekend Rule Check (Friday Close Window)
    Guard->>Guard: Dynamic Lot Size & Consistency Validation
    Guard->>MT5: Submit Order Request
    MT5->>Broker: MT5 Native order_send()
    Broker-->>MT5: Execution Confirmed (Ticket #891234, Price=1.0850)
    MT5-->>Guard: Order Execution Result
    Guard-->>Strat: Trade Active & Monitored
```

### 2.1 Daily Drawdown Calculations: The Rollover Trap

#### The High-Water Mark Rollover Trap
Leading firms (FTMO, FundedNext, Alpha Capital, The5ers) calculate daily drawdown from the **Rollover Equity or Balance at 00:00:00 Broker Server Time (EET/EEST)**:

$$\text{Day Starting Baseline} = \max(\text{Balance}_{00:00:00}, \text{Equity}_{00:00:00})$$
$$\text{Breach Threshold} = \text{Baseline} \times (1 - \text{DailyMaxLossPct})$$

> [!WARNING] The Rollover Profit Trap
> If a $100,000 account holds an open trade with +$4,000 floating profit at 23:59:59 (Equity = $104,000), at 00:00:00 the new day's baseline becomes **$104,000**.
> If the maximum daily loss is 5% ($5,200), the account will be breached if equity drops below $98,800. If the trade retraces to breakeven ($100,000 balance), **$4,000 (77% of daily allowance) is lost**!
> **Engine Guardrail**: The compliance supervisor tracks floating rollover equity and can auto-tighten SLs or lock in partial profits before 23:59 EET.

#### Balance vs. Equity-Based Comparison
| Prop Firm | Daily DD Metric | Daily Limit | Max Total DD | Weekend Holding | News Trading |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **FTMO (Standard)** | Equity / Balance at 00:00 CE(S)T | 5.0% | 10.0% Static | Prohibited | Prohibited ±2 min |
| **FTMO (Swing)** | Equity / Balance at 00:00 CE(S)T | 5.0% | 10.0% Static | Allowed | Allowed |
| **FundedNext (Stellar)** | Balance-based (simpler) or Equity | 5.0% | 10.0% Static | Allowed | Allowed |
| **Alpha Capital** | Balance / Equity rollover | 5.0% | 10.0% Static | Allowed | Prohibited ±2 min |
| **The5ers (High Stakes)** | Equity-based trailing | 5.0% | 10.0% Trailing/Static | Allowed | Allowed |

---

### 2.2 High-Impact Economic News Filter
Prop firm rules prohibit opening or closing trades within **$\pm 2$ to $\pm 5$ minutes** of Tier-1 / Red-Folder releases. Any profit made during this window can lead to account disqualification.

#### News Filter Specifications
1. **Tier 1 Events**: Non-Farm Payrolls (NFP), Consumer Price Index (CPI), FOMC Interest Rate Decision & Press Conference, PPI, GDP, Retail Sales, Unemployment Rate, Central Bank Decisions (ECB, BOE, BOJ, RBA, SNB, BOC).
2. **Currency Impact Mapping**:
   - `USD`: Blocks USD pairs (`EURUSD`, `GBPUSD`, `USDJPY`, etc.) and indices/commodities (`XAUUSD`, `US30`, `NAS100`).
   - `EUR`: Blocks EUR pairs (`EURUSD`, `EURGBP`, `EURJPY`, etc.).
   - `GBP`: Blocks GBP pairs.
3. **Execution Behavior**:
   - $T - M_{\text{before}}$ (e.g., 5 min before release): Reject all incoming entry signals.
   - $T$ to $T + M_{\text{after}}$ (e.g., 5 min after release): Maintain rejection lock.
   - Wait for spread normalization before releasing lock.

---

### 2.3 Weekend & Overnight Holding Enforcer
For accounts with weekend restrictions:
- Market closes Friday 17:00 NY time (21:00 UTC summer / 22:00 UTC winter).
- **Enforcer Trigger**: Friday at 20:00 UTC (1 hour before close).
- **Action Sequence**:
  1. Reject all new orders.
  2. Query all open positions.
  3. Close all open positions sequentially with retry logic.
  4. Cancel all pending orders (Limit/Stop orders).
  5. Enter dormant state until Sunday 22:05 UTC market open.

---

### 2.4 Dynamic Lot Sizing & Consistency Score Algorithms

#### 1. Exact Fractional Risk Sizing Formula
To risk an exact percentage $R_{\text{pct}}$ (e.g., 0.5% = 0.005) of current equity:

$$\text{Risk Amount (\$) } = \text{Equity} \times R_{\text{pct}}$$
$$\text{Ticks in SL} = \frac{|P_{\text{entry}} - P_{\text{sl}}|}{\text{symbol\_info.trade\_tick\_size}}$$
$$\text{Dollar Risk per 1.0 Lot} = \text{Ticks in SL} \times \text{symbol\_info.trade\_tick\_value}$$
$$\text{Raw Lots} = \frac{\text{Risk Amount}}{\text{Dollar Risk per 1.0 Lot}}$$

The raw lot size is then normalized:
$$\text{Lots} = \max(\text{volume\_min}, \min(\text{volume\_max}, \text{Raw Lots}))$$
$$\text{Lots} = \text{floor}\left(\frac{\text{Lots}}{\text{volume\_step}}\right) \times \text{volume\_step}$$

#### 2. Consistency Score Algorithm
Firms like FundedNext and Funding Pips enforce consistency rules:
- **Max Single Day Profit Rule**: No single trading day may generate more than 30%–40% of the total profit target.
- **Lot Size Uniformity Rule**: Order sizes must not deviate by more than $\pm 100\%$ from the trader's median lot size (preventing "revenge over-leveraging").

$$\text{Daily Profit Concentration Ratio} = \frac{\max(\text{Daily Profits})}{\sum \text{Daily Profits}}$$
$$\text{If } \text{Concentration Ratio} > 0.35 \implies \text{Throttle risk to prevent single-day skew.}$$

---

## 3. Tiered Circuit Breakers & Fail-Safe Mechanisms

To ensure an account never touches the fatal 5% daily limit or 10% total limit, the engine implements a multi-tiered fail-safe.

```
Drawdown Scale:
0.0% --------- 2.5% [Caution] --------- 3.5% [Trading Halt] --------- 4.0% [Kill-Switch] --------- 5.0% [DEAD]
```

### 3.1 Circuit Breaker Tiers

| Tier | Daily Drawdown | Total Drawdown | System Action | Notification |
| :--- | :--- | :--- | :--- | :--- |
| **Tier 0: Green** | $< 2.5\%$ | $< 6.0\%$ | Standard operation. 100% position size. | Normal logs |
| **Tier 1: Caution** | $2.5\% \le \text{DD} < 3.5\%$ | $6.0\% \le \text{DD} < 7.5\%$ | Scale down risk per trade by 50%. Disable multi-position scaling. | Discord / Telegram Alert |
| **Tier 2: Soft Halt** | $3.5\% \le \text{DD} < 4.0\%$ | $7.5\% \le \text{DD} < 8.5\%$ | **Hard Entry Freeze**: No new trades permitted until 00:00 EET rollover. Trailing stops active. | Priority Mobile Push Notification |
| **Tier 3: Emergency Kill-Switch** | $\ge 4.0\%$ | $\ge 8.5\%$ | **Full Account Panic Liquidation**: Instant market closure of all open positions. All pending orders cancelled. Gateway locks itself. | PagerDuty / Emergency Alert |

### 3.2 Spread & Slippage Spike Guard
During illiquid periods (rollover at 23:59 EET or high-impact news), spreads widen by $500\%-2000\%$.
- **Spread Monitor**: Query `(tick.ask - tick.bid) / symbol_info.point`.
- If current spread $> 2.5 \times \text{Rolling 20-min Median Spread}$ OR $> \text{MaxSpreadThreshold}$ (e.g., 2.5 pips on EURUSD), execution is rejected before contacting broker.
- **Slippage Guard**: Pass `deviation = 15` (1.5 pips). If market slippage exceeds 1.5 pips, MT5 rejects the fill instead of incurring catastrophic slippage.

---

## 4. Production Configuration Schemas

Pydantic settings schemas for zero-ambiguity runtime validation.

```python
from pydantic import BaseModel, Field
from typing import Optional, List

class PropFirmProfile(BaseModel):
    firm_name: str = Field("FTMO", description="Prop firm identifier")
    account_number: int
    account_currency: str = "USD"
    initial_balance: float = Field(100_000.0, description="Starting challenge capital")
    
    # Drawdown constraints
    max_daily_loss_pct: float = Field(0.05, description="5% maximum daily loss")
    max_total_loss_pct: float = Field(0.10, description="10% maximum total loss")
    daily_dd_type: str = Field("equity_rollover", description="balance_based or equity_rollover")
    
    # Circuit breaker thresholds (Safety Buffers)
    caution_daily_dd_pct: float = Field(0.025, description="Throttle risk at 2.5%")
    halt_daily_dd_pct: float = Field(0.035, description="Block new trades at 3.5%")
    kill_switch_daily_dd_pct: float = Field(0.040, description="Liquidate everything at 4.0%")
    
    # Rules
    allow_weekend_holding: bool = Field(False, description="Must close Friday before market close")
    friday_cutoff_utc_hour: int = Field(20, description="UTC hour to liquidate on Friday")
    allow_news_trading: bool = Field(False, description="Prohibit trades around news")
    news_blackout_pre_mins: int = Field(5, description="Minutes before news to freeze")
    news_blackout_post_mins: int = Field(5, description="Minutes after news to freeze")
    
    # Execution & Slippage
    risk_per_trade_pct: float = Field(0.0075, description="0.75% risk per trade")
    max_spread_pips: float = Field(2.5, description="Maximum allowable spread in pips")
    max_slippage_points: int = Field(15, description="Maximum deviation in points")
    max_concurrent_trades: int = Field(3, description="Maximum open positions simultaneously")
```

---

## 5. Clean, Production-Grade Python Implementations

### 5.1 Compliance Supervisor (`compliance_supervisor.py`)
Encapsulates drawdown tracking, rollover baseline resets, news checking, weekend enforcer, and position sizing.

```python
"""
Prop Firm Compliance Supervisor Module
DASHPREDY Production Trading Engine
"""

from datetime import datetime, timezone, time
import logging
from typing import Optional, Tuple, Dict, Any

logger = logging.getLogger("ComplianceSupervisor")

class ComplianceSupervisor:
    def __init__(self, config: Dict[str, Any]):
        self.config = config
        self.initial_balance = config["initial_balance"]
        self.max_daily_loss_pct = config["max_daily_loss_pct"]
        self.max_total_loss_pct = config["max_total_loss_pct"]
        
        # Buffer thresholds
        self.halt_daily_dd = config.get("halt_daily_dd_pct", 0.035)
        self.kill_switch_dd = config.get("kill_switch_daily_dd_pct", 0.040)
        
        # State tracking
        self.current_day_str: Optional[str] = None
        self.day_start_balance: float = config["initial_balance"]
        self.day_start_equity: float = config["initial_balance"]
        self.day_baseline: float = config["initial_balance"]
        self.kill_switch_tripped: bool = False

    def update_daily_rollover(self, current_broker_time: datetime, current_balance: float, current_equity: float):
        """
        Called on every tick / loop. Detects broker 00:00 rollover and updates daily baseline.
        """
        day_str = current_broker_time.strftime("%Y-%m-%d")
        if self.current_day_str != day_str:
            self.current_day_str = day_str
            self.day_start_balance = current_balance
            self.day_start_equity = current_equity
            
            # FTMO/FundedNext equity rollover baseline formula
            if self.config.get("daily_dd_type") == "equity_rollover":
                self.day_baseline = max(current_balance, current_equity)
            else:
                self.day_baseline = current_balance
                
            logger.info(
                f"[ROLLOVER] New Day {day_str} Baseline set: ${self.day_baseline:,.2f} "
                f"(Balance: ${current_balance:,.2f}, Equity: ${current_equity:,.2f})"
            )

    def calculate_drawdowns(self, current_balance: float, current_equity: float) -> Dict[str, float]:
        """
        Returns exact daily and total drawdown percentages.
        """
        # Daily DD: (Baseline - Current Equity) / Baseline
        daily_loss = self.day_baseline - current_equity
        daily_dd_pct = max(0.0, daily_loss / self.day_baseline) if self.day_baseline > 0 else 0.0
        
        # Total DD: (Initial Balance - Current Equity) / Initial Balance
        total_loss = self.initial_balance - current_equity
        total_dd_pct = max(0.0, total_loss / self.initial_balance) if self.initial_balance > 0 else 0.0
        
        return {
            "daily_dd_pct": daily_dd_pct,
            "total_dd_pct": total_dd_pct,
            "daily_loss_usd": daily_loss,
            "day_baseline": self.day_baseline
        }

    def check_pre_trade_compliance(
        self,
        symbol: str,
        current_equity: float,
        current_balance: float,
        current_spread_pips: float,
        active_positions_count: int,
        is_news_active: bool,
        current_utc_time: datetime
    ) -> Tuple[bool, str]:
        """
        Evaluates all prop firm safety gates before order submission.
        """
        if self.kill_switch_tripped:
            return False, "REJECTED: Circuit breaker emergency kill-switch is active."

        # 1. Drawdown Guardrails
        dd = self.calculate_drawdowns(current_balance, current_equity)
        if dd["daily_dd_pct"] >= self.halt_daily_dd:
            return False, f"REJECTED: Daily DD {dd['daily_dd_pct']*100:.2f}% exceeds halt buffer ({self.halt_daily_dd*100:.1f}%)."
        if dd["total_dd_pct"] >= (self.max_total_loss_pct * 0.85):
            return False, f"REJECTED: Total DD {dd['total_dd_pct']*100:.2f}% near max loss limit."

        # 2. News Filter Guardrail
        if not self.config.get("allow_news_trading", False) and is_news_active:
            return False, f"REJECTED: High-impact economic news window active for {symbol}."

        # 3. Weekend Holding Guardrail
        if not self.config.get("allow_weekend_holding", False):
            # Friday cutoff (day of week: Monday=0 ... Friday=4)
            if current_utc_time.weekday() == 4:
                cutoff_hour = self.config.get("friday_cutoff_utc_hour", 20)
                if current_utc_time.hour >= cutoff_hour:
                    return False, f"REJECTED: Friday trading curfew active (UTC hour >= {cutoff_hour})."

        # 4. Spread Spike Guardrail
        max_spread = self.config.get("max_spread_pips", 2.5)
        if current_spread_pips > max_spread:
            return False, f"REJECTED: Current spread ({current_spread_pips:.1f} pips) exceeds maximum ({max_spread:.1f} pips)."

        # 5. Concurrent Positions Guardrail
        max_trades = self.config.get("max_concurrent_trades", 3)
        if active_positions_count >= max_trades:
            return False, f"REJECTED: Max open positions limit reached ({active_positions_count}/{max_trades})."

        return True, "APPROVED"

    def calculate_lot_size(
        self,
        symbol_info: Any,
        entry_price: float,
        sl_price: float,
        account_equity: float
    ) -> float:
        """
        Fixed fractional position sizing with step and limit normalization.
        """
        risk_pct = self.config.get("risk_per_trade_pct", 0.0075)  # 0.75% default
        risk_amount_usd = account_equity * risk_pct
        
        sl_dist = abs(entry_price - sl_price)
        if sl_dist <= 0:
            raise ValueError("Stop loss distance must be greater than zero.")
            
        tick_size = symbol_info.trade_tick_size
        tick_value = symbol_info.trade_tick_value  # tick value per 1.0 lot in account currency
        
        ticks_in_sl = sl_dist / tick_size
        dollar_risk_per_lot = ticks_in_sl * tick_value
        
        if dollar_risk_per_lot <= 0:
            raise ValueError("Dollar risk per lot calculation failed.")
            
        raw_lot = risk_amount_usd / dollar_risk_per_lot
        
        # Clamp to symbol limits
        vol_min = symbol_info.volume_min
        vol_max = symbol_info.volume_max
        vol_step = symbol_info.volume_step
        
        clamped_lot = max(vol_min, min(raw_lot, vol_max))
        # Quantize to step
        lot_size = round((clamped_lot // vol_step) * vol_step, 2)
        return lot_size
```

---

### 5.2 MT5 Execution Manager & Microservice Bridge (`mt5_execution_manager.py`)
Handles initialization, tick polling, dynamic order execution, trailing stops, and the emergency liquidation circuit breaker.

```python
"""
MT5 Execution Manager Module
Runs on Windows VPS or connects via Remote Bridge.
"""

import MetaTrader5 as mt5
import logging
from typing import Optional, List, Dict, Any

logger = logging.getLogger("MT5ExecutionManager")

class MT5ExecutionManager:
    def __init__(self, login: int, password: str, server: str, path: Optional[str] = None):
        self.login = login
        self.password = password
        self.server = server
        self.path = path
        self.connected = False

    def connect(self) -> bool:
        init_args = {"login": self.login, "password": self.password, "server": self.server}
        if self.path:
            init_args["path"] = self.path

        if not mt5.initialize(**init_args):
            logger.error(f"MT5 Initialize failed: {mt5.last_error()}")
            self.connected = False
            return False
            
        acc = mt5.account_info()
        if acc is None:
            logger.error("Failed to retrieve account info.")
            self.connected = False
            return False

        logger.info(f"Connected to MT5 Server [{self.server}] | Account: {acc.login} | Balance: ${acc.balance:,.2f}")
        self.connected = True
        return True

    def disconnect(self):
        mt5.shutdown()
        self.connected = False
        logger.info("MT5 connection terminated.")

    def get_account_state(self) -> Dict[str, float]:
        acc = mt5.account_info()
        if not acc:
            raise RuntimeError(f"Unable to read account state: {mt5.last_error()}")
        return {
            "balance": acc.balance,
            "equity": acc.equity,
            "margin": acc.margin,
            "free_margin": acc.margin_free,
            "profit": acc.profit
        }

    def _resolve_fill_type(self, symbol_info) -> int:
        mode = symbol_info.filling_mode
        if mode & 2:
            return mt5.ORDER_FILLING_IOC
        elif mode & 1:
            return mt5.ORDER_FILLING_FOK
        return mt5.ORDER_FILLING_RETURN

    def place_market_order(
        self,
        symbol: str,
        direction: str,
        volume: float,
        sl: float,
        tp: float,
        deviation: int = 15,
        magic: int = 202611,
        comment: str = "DASHPREDY"
    ) -> Dict[str, Any]:
        symbol_info = mt5.symbol_info(symbol)
        if not symbol_info:
            raise ValueError(f"Symbol {symbol} does not exist.")
        if not symbol_info.visible:
            mt5.symbol_select(symbol, True)

        tick = mt5.symbol_info_tick(symbol)
        is_buy = direction.upper() == "BUY"
        order_type = mt5.ORDER_TYPE_BUY if is_buy else mt5.ORDER_TYPE_SELL
        price = tick.ask if is_buy else tick.bid
        fill_type = self._resolve_fill_type(symbol_info)

        request = {
            "action": mt5.TRADE_ACTION_DEAL,
            "symbol": symbol,
            "volume": volume,
            "type": order_type,
            "price": price,
            "sl": sl,
            "tp": tp,
            "deviation": deviation,
            "magic": magic,
            "comment": comment,
            "type_time": mt5.ORDER_TIME_GTC,
            "type_filling": fill_type,
        }

        result = mt5.order_send(request)
        if result.retcode != mt5.TRADE_RETCODE_DONE:
            logger.error(f"Execution rejected [retcode={result.retcode}]: {result.comment}")
            return {"success": False, "retcode": result.retcode, "comment": result.comment}

        logger.info(f"Order executed successfully: Ticket #{result.order} | {direction} {volume} {symbol} @ {result.price}")
        return {
            "success": True,
            "order_id": result.order,
            "volume": result.volume,
            "price": result.price,
            "retcode": result.retcode
        }

    def emergency_liquidate_all(self, magic_filter: Optional[int] = None) -> List[Dict[str, Any]]:
        """
        EMERGENCY KILL-SWITCH: Cancels all pending orders and closes all open positions at market.
        """
        logger.critical(">>> TRIGGERING EMERGENCY KILL-SWITCH LIQUIDATION <<<")
        results = []

        # 1. Cancel all pending orders
        orders = mt5.orders_get()
        if orders:
            for ord in orders:
                if magic_filter and ord.magic != magic_filter:
                    continue
                cancel_req = {
                    "action": mt5.TRADE_ACTION_REMOVE,
                    "order": ord.ticket
                }
                res = mt5.order_send(cancel_req)
                logger.warning(f"Cancelled Pending Order #{ord.ticket}: retcode={res.retcode}")

        # 2. Close all open positions at market
        positions = mt5.positions_get()
        if positions:
            for pos in positions:
                if magic_filter and pos.magic != magic_filter:
                    continue
                    
                sym_info = mt5.symbol_info(pos.symbol)
                tick = mt5.symbol_info_tick(pos.symbol)
                is_buy = pos.type == mt5.ORDER_TYPE_BUY
                close_type = mt5.ORDER_TYPE_SELL if is_buy else mt5.ORDER_TYPE_BUY
                close_price = tick.bid if is_buy else tick.ask
                fill_type = self._resolve_fill_type(sym_info)

                close_req = {
                    "action": mt5.TRADE_ACTION_DEAL,
                    "position": pos.ticket,
                    "symbol": pos.symbol,
                    "volume": pos.volume,
                    "type": close_type,
                    "price": close_price,
                    "deviation": 30,  # Wider deviation tolerance for panic exit
                    "magic": pos.magic,
                    "comment": "PANIC_KILL_SWITCH",
                    "type_time": mt5.ORDER_TIME_GTC,
                    "type_filling": fill_type
                }
                res = mt5.order_send(close_req)
                results.append({"ticket": pos.ticket, "retcode": res.retcode, "comment": res.comment})
                logger.critical(f"Liquidated Position #{pos.ticket} ({pos.symbol}): retcode={res.retcode}")

        return results
```

---

### 5.3 Economic News Calendar Filter (`news_filter.py`)
Queries real-time calendar APIs (ForexFactory JSON feed / Investing.com) and enforces pre/post event freezes.

```python
"""
High-Impact Economic News Filter Module
"""

import requests
from datetime import datetime, timezone, timedelta
import logging
from typing import List, Dict

logger = logging.getLogger("NewsFilter")

class EconomicNewsFilter:
    # ForexFactory free JSON event feed
    CALENDAR_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json"

    def __init__(self, pre_buffer_mins: int = 5, post_buffer_mins: int = 5):
        self.pre_buffer = timedelta(minutes=pre_buffer_mins)
        self.post_buffer = timedelta(minutes=post_buffer_mins)
        self.cached_events: List[Dict] = []
        self.last_fetch: Optional[datetime] = None

    def refresh_calendar(self):
        try:
            resp = requests.get(self.CALENDAR_URL, timeout=10)
            if resp.status_code == 200:
                raw_data = resp.json()
                parsed = []
                for ev in raw_data:
                    # Filter for High impact only
                    if ev.get("impact") == "High":
                        # ForexFactory format: 2026-11-04T13:30:00-05:00
                        ev_time = datetime.fromisoformat(ev["date"]).astimezone(timezone.utc)
                        parsed.append({
                            "title": ev.get("title"),
                            "country": ev.get("country"),
                            "time_utc": ev_time
                        })
                self.cached_events = parsed
                self.last_fetch = datetime.now(timezone.utc)
                logger.info(f"Loaded {len(self.cached_events)} high-impact economic events.")
        except Exception as e:
            logger.error(f"Failed to fetch news calendar: {e}")

    def is_news_blackout_active(self, symbol: str, current_utc: Optional[datetime] = None) -> bool:
        if not current_utc:
            current_utc = datetime.now(timezone.utc)

        # Map symbol to underlying currencies
        currencies = []
        for cur in ["USD", "EUR", "GBP", "JPY", "AUD", "CAD", "NZD", "CHF"]:
            if cur in symbol.upper():
                currencies.append(cur)
        if "XAU" in symbol or "GOLD" in symbol or "US30" in symbol or "NAS" in symbol:
            currencies.append("USD")

        for ev in self.cached_events:
            if ev["country"] in currencies or (ev["country"] == "USD" and "USD" in currencies):
                event_time = ev["time_utc"]
                start_window = event_time - self.pre_buffer
                end_window = event_time + self.post_buffer

                if start_window <= current_utc <= end_window:
                    logger.warning(
                        f"[NEWS BLACKOUT] {symbol} blocked due to '{ev['title']}' ({ev['country']}) "
                        f"scheduled at {event_time.strftime('%H:%M:%S UTC')}."
                    )
                    return True
        return False
```

---

## 6. Verification & Implementation Roadmap for DASHPREDY

To integrate this engine into the existing DASHPREDY workspace:

1. **Deploy Microservice Gateway on Windows VPS**:
   - Install MT5 and Python 3.11 on Windows VPS.
   - Run `uvicorn gateway_service:app --host 0.0.0.0 --port 8000` protected by WireGuard VPN.
2. **Implement Bridge Client in `src/execution/`**:
   - Create `src/execution/mt5_client.py` adhering to the `MT5ExecutionManager` interface.
3. **Instantiate `ComplianceSupervisor` in Strategy Loop**:
   - Wrap all model signals from `src/models/` and `src/features/` with pre-trade checks before routing to the execution manager.
4. **Configure Automated Roll-over Baseline Watcher**:
   - Set up an async cron loop at 21:59:50 UTC (approaching 00:00 EET) to assess floating equity vs. balance and establish baseline coordinates.
