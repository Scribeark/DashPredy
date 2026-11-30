-- DashPredy Production Schema (13 Tables)
-- High-precision NUMERIC money/price columns, UTC TIMESTAMPTZ, tenant user_id on every table

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. PROFILES
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  full_name TEXT,
  subscription_tier TEXT NOT NULL DEFAULT 'free' CHECK (subscription_tier IN ('free', 'pro', 'enterprise')),
  max_active_bots INT NOT NULL DEFAULT 3,
  timezone TEXT NOT NULL DEFAULT 'UTC',
  telegram_chat_id TEXT,
  notify_ai_blocks BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. BROKER ACCOUNTS (Non-custodial connections: Bybit Demo/Live, Deriv, MT5 EA, cTrader, Paper)
CREATE TABLE IF NOT EXISTS public.broker_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  broker_type TEXT NOT NULL CHECK (broker_type IN ('PAPER', 'BYBIT', 'BINANCE', 'OKX', 'DERIV', 'MT5_EA', 'CTRADER')),
  environment TEXT NOT NULL DEFAULT 'DEMO' CHECK (environment IN ('PAPER', 'DEMO', 'LIVE')),
  account_currency TEXT NOT NULL DEFAULT 'USD',
  vault_secret_id UUID,
  api_key_preview TEXT,
  permissions_verified BOOLEAN NOT NULL DEFAULT FALSE,
  mt5_login TEXT,
  mt5_server TEXT,
  bridge_token TEXT UNIQUE DEFAULT encode(gen_random_bytes(20), 'hex'),
  balance NUMERIC(18,4) NOT NULL DEFAULT 100000.0000,
  equity NUMERIC(18,4) NOT NULL DEFAULT 100000.0000,
  unrealized_pnl NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  connection_latency_ms INT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_synced_at TIMESTAMPTZ DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_broker_accounts_user ON public.broker_accounts(user_id);

-- 3. RISK PROFILES (Prop-Firm Compliance & Circuit Breakers)
CREATE TABLE IF NOT EXISTS public.risk_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  broker_account_id UUID NOT NULL REFERENCES public.broker_accounts(id) ON DELETE CASCADE,
  preset_name TEXT NOT NULL DEFAULT 'FTMO' CHECK (preset_name IN ('FTMO', 'FundedNext', 'The5ers', 'Personal_Growth', 'Custom')),
  initial_balance NUMERIC(18,4) NOT NULL DEFAULT 100000.0000,
  base_risk_per_trade_pct NUMERIC(6,4) NOT NULL DEFAULT 0.0050 CHECK (base_risk_per_trade_pct > 0 AND base_risk_per_trade_pct <= 0.05),
  max_daily_loss_pct NUMERIC(6,4) NOT NULL DEFAULT 0.0500,
  max_total_loss_pct NUMERIC(6,4) NOT NULL DEFAULT 0.1000,
  caution_daily_dd_pct NUMERIC(6,4) NOT NULL DEFAULT 0.0250,
  halt_daily_dd_pct NUMERIC(6,4) NOT NULL DEFAULT 0.0350,
  kill_switch_daily_dd_pct NUMERIC(6,4) NOT NULL DEFAULT 0.0400,
  max_concurrent_positions INT NOT NULL DEFAULT 3,
  max_trades_per_day INT NOT NULL DEFAULT 6,
  move_to_be_at_r NUMERIC(5,2) NOT NULL DEFAULT 1.50,
  news_blackout_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  weekend_curfew_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  daily_rollover_tz TEXT NOT NULL DEFAULT 'Europe/Prague',
  daily_start_equity NUMERIC(18,4) NOT NULL DEFAULT 100000.0000,
  daily_hwm_equity NUMERIC(18,4) NOT NULL DEFAULT 100000.0000,
  overall_hwm_equity NUMERIC(18,4) NOT NULL DEFAULT 100000.0000,
  daily_dd_pct NUMERIC(7,4) NOT NULL DEFAULT 0.0000,
  total_dd_pct NUMERIC(7,4) NOT NULL DEFAULT 0.0000,
  circuit_breaker_tier TEXT NOT NULL DEFAULT 'GREEN' CHECK (circuit_breaker_tier IN ('GREEN', 'CAUTION', 'SOFT_HALT', 'KILL_SWITCH')),
  consecutive_losses INT NOT NULL DEFAULT 0,
  trades_today INT NOT NULL DEFAULT 0,
  kill_switch_tripped BOOLEAN NOT NULL DEFAULT FALSE,
  last_rollover_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (broker_account_id)
);
CREATE INDEX IF NOT EXISTS ix_risk_profiles_user ON public.risk_profiles(user_id);

-- 4. STRATEGIES
CREATE TABLE IF NOT EXISTS public.strategies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  strategy_type TEXT NOT NULL CHECK (strategy_type IN ('all', 'vol_squeeze_breakout', 'trend_pullback', 'smc_sweep', 'tradingview_webhook')),
  asset_class TEXT NOT NULL DEFAULT 'MULTI' CHECK (asset_class IN ('CRYPTO', 'TRADFI', 'MULTI')),
  symbols TEXT[] NOT NULL DEFAULT ARRAY['BTCUSDT', 'XAUUSD', 'EURUSD', 'NAS100'],
  timeframe TEXT NOT NULL DEFAULT '1h',
  rr_ratio NUMERIC(5,2) NOT NULL DEFAULT 2.50 CHECK (rr_ratio >= 0.5 AND rr_ratio <= 10.0),
  sl_discipline TEXT NOT NULL DEFAULT 'structure_atr' CHECK (sl_discipline IN ('structure_atr', 'atr', 'candle_wick')),
  ai_mode TEXT NOT NULL DEFAULT 'a_plus' CHECK (ai_mode IN ('a_plus', 'moderate', 'off')),
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  require_manual_approval BOOLEAN NOT NULL DEFAULT FALSE,
  params JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_strategies_user ON public.strategies(user_id);

-- 5. BOT INSTANCES
CREATE TABLE IF NOT EXISTS public.bot_instances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  broker_account_id UUID NOT NULL REFERENCES public.broker_accounts(id) ON DELETE CASCADE,
  risk_profile_id UUID NOT NULL REFERENCES public.risk_profiles(id) ON DELETE CASCADE,
  strategy_id UUID NOT NULL REFERENCES public.strategies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  execution_mode TEXT NOT NULL DEFAULT 'HYBRID' CHECK (execution_mode IN ('SCANNER', 'WEBHOOK_ONLY', 'HYBRID')),
  desired_status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (desired_status IN ('RUNNING', 'PAUSED', 'STOPPED')),
  actual_status TEXT NOT NULL DEFAULT 'RUNNING' CHECK (actual_status IN ('RUNNING', 'PAUSED', 'STOPPED', 'KILLED', 'ERROR')),
  cycles_completed BIGINT NOT NULL DEFAULT 0,
  last_cycle_at TIMESTAMPTZ DEFAULT NOW(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_bot_instances_user ON public.bot_instances(user_id);

-- 6. AI DECISIONS (Layer 2 Meta-Filter + Layer 3 Risk Shield Audit)
CREATE TABLE IF NOT EXISTS public.ai_decisions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  bot_instance_id UUID REFERENCES public.bot_instances(id) ON DELETE SET NULL,
  broker_account_id UUID REFERENCES public.broker_accounts(id) ON DELETE SET NULL,
  symbol TEXT NOT NULL,
  asset_class TEXT NOT NULL DEFAULT 'CRYPTO' CHECK (asset_class IN ('CRYPTO', 'TRADFI')),
  strategy_name TEXT NOT NULL,
  model_version TEXT NOT NULL DEFAULT 'meta_gatekeeper_v1',
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  entry_price NUMERIC(18,8) NOT NULL,
  sl_price NUMERIC(18,8) NOT NULL,
  tp_price NUMERIC(18,8) NOT NULL,
  win_probability NUMERIC(6,5),
  expected_r NUMERIC(8,4),
  risk_multiplier NUMERIC(5,3),
  market_regime TEXT DEFAULT 'TRENDING_UP',
  ai_approved BOOLEAN NOT NULL,
  risk_approved BOOLEAN NOT NULL,
  final_decision TEXT NOT NULL CHECK (final_decision IN ('EXECUTED', 'REJECTED_AI', 'REJECTED_RISK', 'REJECTED_NEWS', 'REJECTED_KILL_SWITCH', 'PAUSED')),
  decision_reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_ai_decisions_user_created ON public.ai_decisions(user_id, created_at DESC);

-- 7. POSITIONS (Active Open Positions)
CREATE TABLE IF NOT EXISTS public.positions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  broker_account_id UUID NOT NULL REFERENCES public.broker_accounts(id) ON DELETE CASCADE,
  ai_decision_id UUID REFERENCES public.ai_decisions(id) ON DELETE SET NULL,
  broker_ticket TEXT NOT NULL,
  symbol TEXT NOT NULL,
  asset_class TEXT NOT NULL DEFAULT 'CRYPTO' CHECK (asset_class IN ('CRYPTO', 'TRADFI')),
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  volume NUMERIC(18,8) NOT NULL,
  entry_price NUMERIC(18,8) NOT NULL,
  current_price NUMERIC(18,8),
  sl_price NUMERIC(18,8) NOT NULL,
  tp_price NUMERIC(18,8) NOT NULL,
  initial_sl_distance NUMERIC(18,8) NOT NULL,
  be_activated BOOLEAN NOT NULL DEFAULT FALSE,
  unrealized_pnl NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  strategy_name TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSING', 'CLOSED')),
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_positions_user_open ON public.positions(user_id, status) WHERE status = 'OPEN';

-- 8. ORDERS (Execution Audit)
CREATE TABLE IF NOT EXISTS public.orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  broker_account_id UUID NOT NULL REFERENCES public.broker_accounts(id) ON DELETE CASCADE,
  position_id UUID REFERENCES public.positions(id) ON DELETE SET NULL,
  ai_decision_id UUID REFERENCES public.ai_decisions(id) ON DELETE SET NULL,
  client_order_id TEXT NOT NULL UNIQUE,
  broker_order_id TEXT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  order_type TEXT NOT NULL DEFAULT 'MARKET' CHECK (order_type IN ('MARKET', 'LIMIT', 'SL_MODIFY', 'EMERGENCY_CLOSE')),
  requested_volume NUMERIC(18,8) NOT NULL,
  filled_volume NUMERIC(18,8) NOT NULL DEFAULT 0,
  avg_fill_price NUMERIC(18,8),
  status TEXT NOT NULL DEFAULT 'FILLED' CHECK (status IN ('QUEUED', 'SUBMITTED', 'FILLED', 'REJECTED', 'CANCELLED')),
  execution_latency_ms INT DEFAULT 42,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_orders_user_created ON public.orders(user_id, created_at DESC);

-- 9. TRADES (Immutable Closed Trade Journal)
CREATE TABLE IF NOT EXISTS public.trades (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  broker_account_id UUID NOT NULL REFERENCES public.broker_accounts(id) ON DELETE CASCADE,
  position_id UUID REFERENCES public.positions(id) ON DELETE SET NULL,
  broker_ticket TEXT NOT NULL,
  symbol TEXT NOT NULL,
  asset_class TEXT NOT NULL DEFAULT 'CRYPTO' CHECK (asset_class IN ('CRYPTO', 'TRADFI')),
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  volume NUMERIC(18,8) NOT NULL,
  entry_price NUMERIC(18,8) NOT NULL,
  exit_price NUMERIC(18,8) NOT NULL,
  opened_at TIMESTAMPTZ NOT NULL,
  closed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  exit_reason TEXT NOT NULL CHECK (exit_reason IN ('TP', 'SL', 'BE', 'TRAIL', 'KILL_SWITCH', 'MANUAL')),
  gross_pnl NUMERIC(18,4) NOT NULL,
  fees_paid NUMERIC(18,4) NOT NULL DEFAULT 0.0000,
  net_pnl NUMERIC(18,4) NOT NULL,
  r_multiple NUMERIC(8,3) NOT NULL,
  strategy_name TEXT NOT NULL DEFAULT 'manual',
  notes TEXT
);
CREATE INDEX IF NOT EXISTS ix_trades_user_closed ON public.trades(user_id, closed_at DESC);

-- 10. WEBHOOK ENDPOINTS (Per-User TradingView Ingress URLs)
CREATE TABLE IF NOT EXISTS public.webhook_endpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  broker_account_id UUID NOT NULL REFERENCES public.broker_accounts(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Primary TradingView Webhook',
  endpoint_token TEXT NOT NULL UNIQUE DEFAULT encode(gen_random_bytes(20), 'hex'),
  signing_secret TEXT NOT NULL DEFAULT ('dp_' || encode(gen_random_bytes(12), 'hex')),
  default_sl_discipline TEXT NOT NULL DEFAULT 'structure_atr',
  default_rr_ratio NUMERIC(5,2) NOT NULL DEFAULT 2.50,
  bypass_ai_filter BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_triggered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_webhook_endpoints_user ON public.webhook_endpoints(user_id);

-- 11. WEBHOOK LOGS (4-Stage Pipeline Trace)
CREATE TABLE IF NOT EXISTS public.webhook_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  webhook_endpoint_id UUID NOT NULL REFERENCES public.webhook_endpoints(id) ON DELETE CASCADE,
  source_ip TEXT,
  idempotency_key TEXT NOT NULL,
  raw_payload JSONB NOT NULL,
  stage_trace JSONB NOT NULL DEFAULT '[]'::jsonb,
  status TEXT NOT NULL DEFAULT 'EXECUTED' CHECK (status IN ('QUEUED', 'EXECUTED', 'BLOCKED_AI', 'BLOCKED_RISK', 'REJECTED_AUTH', 'DUPLICATE', 'FAILED')),
  http_status INT NOT NULL DEFAULT 200,
  processing_ms INT DEFAULT 35,
  error_message TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_webhook_logs_user_recent ON public.webhook_logs(user_id, received_at DESC);

-- 12. MARKET CANDLES CACHE
CREATE TABLE IF NOT EXISTS public.market_candles_cache (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  exchange TEXT NOT NULL,
  symbol TEXT NOT NULL,
  asset_class TEXT NOT NULL CHECK (asset_class IN ('CRYPTO', 'TRADFI')),
  timeframe TEXT NOT NULL DEFAULT '1h',
  bar_ts TIMESTAMPTZ NOT NULL,
  open NUMERIC(18,8) NOT NULL,
  high NUMERIC(18,8) NOT NULL,
  low NUMERIC(18,8) NOT NULL,
  close NUMERIC(18,8) NOT NULL,
  volume NUMERIC(24,8) NOT NULL DEFAULT 0,
  market_regime TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (exchange, symbol, timeframe, bar_ts)
);
CREATE INDEX IF NOT EXISTS ix_candles_sym_tf_ts ON public.market_candles_cache(symbol, timeframe, bar_ts DESC);

-- 13. ENGINE COMMANDS (Kill-Switch, Pause, Sync, Backtest Queue)
CREATE TABLE IF NOT EXISTS public.engine_commands (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  broker_account_id UUID REFERENCES public.broker_accounts(id) ON DELETE CASCADE,
  command_type TEXT NOT NULL CHECK (command_type IN ('KILL_SWITCH', 'PAUSE', 'RESUME', 'FORCE_CYCLE', 'SYNC_ACCOUNT', 'MT5_ORDER')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACKED', 'COMPLETED', 'FAILED')),
  result JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_engine_commands_pending ON public.engine_commands(created_at ASC) WHERE status = 'PENDING';
