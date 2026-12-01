-- DashPredy V3 Additive Migration:
-- Persisted Global Settings (user_settings), Editable Watchlist Overrides (watchlist_items),
-- Per-Broker Execution Permissions, and Community Member Access Tiers.

-- 1. Community member access level on profiles
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS community_access TEXT NOT NULL DEFAULT 'trader'
    CHECK (community_access IN ('viewer', 'trader', 'suspended'));

-- 2. Granular per-broker execution permissions & caps
ALTER TABLE public.broker_accounts
  ADD COLUMN IF NOT EXISTS perm_read_balance BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS perm_manual_trade BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS perm_bot_auto_trade BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS perm_auto_flatten BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS max_lot_cap NUMERIC(14,4) NOT NULL DEFAULT 10.0000,
  ADD COLUMN IF NOT EXISTS max_risk_usd_cap NUMERIC(14,2) NOT NULL DEFAULT 2500.00,
  ADD COLUMN IF NOT EXISTS symbol_map JSONB NOT NULL DEFAULT '{}'::jsonb;

-- 3. Complete Persisted Global Settings Control Panel (1:1 with auth.users)
CREATE TABLE IF NOT EXISTS public.user_settings (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  default_view TEXT NOT NULL DEFAULT 'overview',
  rollover_tz TEXT NOT NULL DEFAULT 'Europe/Prague',
  hide_balances BOOLEAN NOT NULL DEFAULT FALSE,
  sizing_mode TEXT NOT NULL DEFAULT 'risk_pct' CHECK (sizing_mode IN ('risk_pct', 'risk_usd', 'fixed_lot')),
  default_risk_pct NUMERIC(6,3) NOT NULL DEFAULT 0.500,
  default_risk_usd NUMERIC(14,2) NOT NULL DEFAULT 250.00,
  default_fixed_lot NUMERIC(14,4) NOT NULL DEFAULT 0.0500,
  lock_size BOOLEAN NOT NULL DEFAULT FALSE,
  default_leverage INT NOT NULL DEFAULT 10,
  default_order_type TEXT NOT NULL DEFAULT 'Market' CHECK (default_order_type IN ('Market', 'Limit')),
  default_rr NUMERIC(5,2) NOT NULL DEFAULT 2.50,
  reduce_only_default BOOLEAN NOT NULL DEFAULT TRUE,
  prop_preset TEXT NOT NULL DEFAULT 'FTMO',
  daily_loss_limit_pct NUMERIC(6,2) NOT NULL DEFAULT 3.50,
  daily_loss_limit_usd NUMERIC(14,2) NOT NULL DEFAULT 3500.00,
  max_drawdown_pct NUMERIC(6,2) NOT NULL DEFAULT 8.00,
  max_lot_size NUMERIC(14,4) NOT NULL DEFAULT 5.0000,
  max_open_positions INT NOT NULL DEFAULT 4,
  max_daily_trades INT NOT NULL DEFAULT 8,
  consecutive_loss_pause INT NOT NULL DEFAULT 3,
  news_window_mins INT NOT NULL DEFAULT 30,
  bot_submission_mode TEXT NOT NULL DEFAULT 'approve' CHECK (bot_submission_mode IN ('auto', 'approve', 'notify_only')),
  allow_override_entry BOOLEAN NOT NULL DEFAULT TRUE,
  allow_override_sl BOOLEAN NOT NULL DEFAULT TRUE,
  allow_override_tp BOOLEAN NOT NULL DEFAULT TRUE,
  allow_override_qty BOOLEAN NOT NULL DEFAULT TRUE,
  max_signal_lag_sec INT NOT NULL DEFAULT 60,
  max_slippage_pct NUMERIC(5,3) NOT NULL DEFAULT 0.150,
  auto_be_trigger_r NUMERIC(5,2) NOT NULL DEFAULT 1.50,
  auto_be_include_fees BOOLEAN NOT NULL DEFAULT TRUE,
  trailing_sl_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  trailing_sl_pct NUMERIC(5,2) NOT NULL DEFAULT 0.80,
  telegram_chat_id TEXT,
  notify_pending_approval BOOLEAN NOT NULL DEFAULT TRUE,
  notify_fills BOOLEAN NOT NULL DEFAULT TRUE,
  notify_sl_tp BOOLEAN NOT NULL DEFAULT TRUE,
  notify_risk_warnings BOOLEAN NOT NULL DEFAULT TRUE,
  bot_states JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. Editable Per-User Watchlist & Stop Overrides
CREATE TABLE IF NOT EXISTS public.watchlist_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  symbol TEXT NOT NULL,
  routing_mode TEXT NOT NULL DEFAULT 'approve' CHECK (routing_mode IN ('auto', 'approve', 'muted')),
  sizing_override_mode TEXT CHECK (sizing_override_mode IN ('risk_pct', 'risk_usd', 'fixed_lot')),
  custom_lot NUMERIC(14,4),
  custom_risk_usd NUMERIC(14,2),
  custom_entry_price NUMERIC(18,8),
  custom_sl_price NUMERIC(18,8),
  custom_tp_price NUMERIC(18,8),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (user_id, symbol)
);
CREATE INDEX IF NOT EXISTS ix_watchlist_items_user ON public.watchlist_items(user_id);

-- 5. RLS Policies
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.watchlist_items ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'user_settings' AND policyname = 'user_settings_own_all') THEN
    CREATE POLICY user_settings_own_all ON public.user_settings
      FOR ALL USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'watchlist_items' AND policyname = 'watchlist_items_own_all') THEN
    CREATE POLICY watchlist_items_own_all ON public.watchlist_items
      FOR ALL USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
END $$;
