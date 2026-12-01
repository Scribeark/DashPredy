-- DashPredy V2 Additive Migration:
-- RBAC (user / admin / super_admin), Trade Approvals (Auto vs Ask-Permission),
-- Custom User Strategies, Encrypted Broker Vault column, and ML Model Registry.

-- 1. Extend profiles with RBAC role, UI theme preference, and billing identifiers
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'admin', 'super_admin')),
  ADD COLUMN IF NOT EXISTS theme_preference TEXT NOT NULL DEFAULT 'light' CHECK (theme_preference IN ('light', 'dark', 'system')),
  ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT,
  ADD COLUMN IF NOT EXISTS paystack_customer_code TEXT;

-- Promote founder account to super_admin if present
UPDATE public.profiles
SET role = 'super_admin', subscription_tier = 'enterprise', max_active_bots = 50
WHERE LOWER(email) = 'mabinuoridare@gmail.com';

-- 2. Extend broker_accounts with server-side encrypted credentials & extended provider tag
ALTER TABLE public.broker_accounts
  ADD COLUMN IF NOT EXISTS encrypted_credentials TEXT,
  ADD COLUMN IF NOT EXISTS provider_tag TEXT;

-- 3. Extend bot_instances with Auto-Execute vs Ask-Permission dispatch mode
ALTER TABLE public.bot_instances
  ADD COLUMN IF NOT EXISTS dispatch_mode TEXT NOT NULL DEFAULT 'approve' CHECK (dispatch_mode IN ('auto', 'approve', 'notify_only')),
  ADD COLUMN IF NOT EXISTS auto_scan_interval_sec INT NOT NULL DEFAULT 60;

-- 4. TRADE APPROVALS (Human-in-the-Loop Ask-Permission Queue & Auto-Execute Audit)
CREATE TABLE IF NOT EXISTS public.trade_approvals (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  broker_account_id UUID REFERENCES public.broker_accounts(id) ON DELETE SET NULL,
  bot_instance_id UUID REFERENCES public.bot_instances(id) ON DELETE SET NULL,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  strategy_name TEXT NOT NULL,
  timeframe TEXT NOT NULL DEFAULT '15m',
  entry_price NUMERIC(18,8) NOT NULL,
  sl_price NUMERIC(18,8) NOT NULL,
  tp_price NUMERIC(18,8) NOT NULL,
  risk_pct NUMERIC(6,4) NOT NULL DEFAULT 0.0050,
  ai_confidence NUMERIC(5,2) NOT NULL DEFAULT 0,
  expected_r NUMERIC(6,3) NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'executed', 'failed')),
  execution_venue TEXT NOT NULL DEFAULT 'BYBIT_DEMO',
  execution_order_id TEXT,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '15 minutes'),
  decided_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_trade_approvals_user_status ON public.trade_approvals(user_id, status, created_at DESC);

-- 5. CUSTOM STRATEGIES (User-authored rules compiled into deterministic JSON + Admin Governance)
CREATE TABLE IF NOT EXISTS public.custom_strategies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  author_email TEXT,
  name TEXT NOT NULL,
  description_prompt TEXT NOT NULL,
  rule_spec JSONB NOT NULL DEFAULT '{}'::jsonb,
  symbols TEXT[] NOT NULL DEFAULT ARRAY['BTCUSDT', 'ETHUSDT', 'XAUUSD'],
  timeframe TEXT NOT NULL DEFAULT '15m',
  risk_pct NUMERIC(6,4) NOT NULL DEFAULT 0.0050,
  rr_ratio NUMERIC(5,2) NOT NULL DEFAULT 2.50,
  dispatch_mode TEXT NOT NULL DEFAULT 'approve' CHECK (dispatch_mode IN ('auto', 'approve', 'notify_only')),
  backtest_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  admin_review_status TEXT NOT NULL DEFAULT 'visible' CHECK (admin_review_status IN ('visible', 'approved', 'flagged', 'suspended')),
  admin_notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ix_custom_strategies_user ON public.custom_strategies(user_id, created_at DESC);

-- 6. ML MODEL REGISTRY (Champion / Challenger Models & Drift Telemetry)
CREATE TABLE IF NOT EXISTS public.model_registry (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_name TEXT NOT NULL,
  asset_family TEXT NOT NULL CHECK (asset_family IN ('CRYPTO', 'FX_METALS', 'INDICES', 'MULTI')),
  version TEXT NOT NULL,
  artifact_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'challenger' CHECK (status IN ('champion', 'challenger', 'archived')),
  strategies_count INT NOT NULL DEFAULT 3,
  timeframes TEXT[] NOT NULL DEFAULT ARRAY['15m', '1h'],
  oos_net_r NUMERIC(8,2) NOT NULL DEFAULT 0,
  oos_max_dd_pct NUMERIC(6,2) NOT NULL DEFAULT 0,
  win_rate_pct NUMERIC(6,2) NOT NULL DEFAULT 0,
  brier_score NUMERIC(6,4) NOT NULL DEFAULT 0.2000,
  psi_drift NUMERIC(6,4) NOT NULL DEFAULT 0.0000,
  notes TEXT,
  trained_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  promoted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (model_name, version)
);

-- Seed our 2 verified live V1 Champion models idempotently
INSERT INTO public.model_registry (
  model_name, asset_family, version, artifact_path, status,
  strategies_count, timeframes, oos_net_r, oos_max_dd_pct, win_rate_pct, brier_score, psi_drift, notes, promoted_at
) VALUES
(
  'meta_gatekeeper_crypto', 'CRYPTO', 'v1.0', 'models/meta_gatekeeper_v1.joblib', 'champion',
  3, ARRAY['15m', '1h'], 16.30, 10.45, 48.20, 0.2140, 0.0420,
  '9-fold purged OOS walk-forward on BTC/ETH/SOL ($100k -> $107,572 vs -159.9R unfiltered).', NOW()
),
(
  'meta_gatekeeper_tradfi', 'FX_METALS', 'v1.0', 'models/meta_gatekeeper_tradfi_v1.joblib', 'champion',
  3, ARRAY['15m', '1h'], 4.10, 11.90, 46.50, 0.2210, 0.0380,
  '6-fold purged OOS walk-forward on XAUUSD/EURUSD/NAS100 ($100k -> $101,246 vs -134.8R unfiltered).', NOW()
)
ON CONFLICT (model_name, version) DO NOTHING;

-- 7. SECURITY DEFINER RBAC Helper Functions (no recursive RLS!)
CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT COALESCE((SELECT role FROM public.profiles WHERE id = auth.uid()), 'user');
$$;

CREATE OR REPLACE FUNCTION public.is_admin_or_super()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.current_user_role() IN ('admin', 'super_admin');
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE SQL
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT public.current_user_role() = 'super_admin';
$$;

-- Prevent regular users from ever self-escalating their own role
CREATE OR REPLACE FUNCTION public.guard_profile_role_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
      RAISE EXCEPTION 'Only super_admin can modify user roles';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'trg_guard_profile_role_escalation'
  ) THEN
    CREATE TRIGGER trg_guard_profile_role_escalation
      BEFORE UPDATE ON public.profiles
      FOR EACH ROW
      EXECUTE FUNCTION public.guard_profile_role_escalation();
  END IF;
END $$;

-- 8. RLS Policies on New Tables + Admin Governance Policies
ALTER TABLE public.trade_approvals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.custom_strategies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.model_registry ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'trade_approvals' AND policyname = 'trade_approvals_own_all') THEN
    CREATE POLICY trade_approvals_own_all ON public.trade_approvals
      FOR ALL USING (user_id = (SELECT auth.uid()) OR public.is_admin_or_super())
      WITH CHECK (user_id = (SELECT auth.uid()) OR public.is_admin_or_super());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'custom_strategies' AND policyname = 'custom_strategies_own_or_admin') THEN
    CREATE POLICY custom_strategies_own_or_admin ON public.custom_strategies
      FOR ALL USING (user_id = (SELECT auth.uid()) OR public.is_admin_or_super())
      WITH CHECK (user_id = (SELECT auth.uid()) OR public.is_admin_or_super());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'model_registry' AND policyname = 'model_registry_read_auth') THEN
    CREATE POLICY model_registry_read_auth ON public.model_registry
      FOR SELECT USING ((SELECT auth.uid()) IS NOT NULL);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'model_registry' AND policyname = 'model_registry_super_write') THEN
    CREATE POLICY model_registry_super_write ON public.model_registry
      FOR ALL USING (public.is_super_admin())
      WITH CHECK (public.is_super_admin());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'profiles' AND policyname = 'profiles_admin_read_all') THEN
    CREATE POLICY profiles_admin_read_all ON public.profiles
      FOR SELECT USING (public.is_admin_or_super());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'profiles' AND policyname = 'profiles_super_update_all') THEN
    CREATE POLICY profiles_super_update_all ON public.profiles
      FOR UPDATE USING (public.is_super_admin())
      WITH CHECK (public.is_super_admin());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'broker_accounts' AND policyname = 'broker_accounts_admin_read') THEN
    CREATE POLICY broker_accounts_admin_read ON public.broker_accounts
      FOR SELECT USING (public.is_admin_or_super());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'bot_instances' AND policyname = 'bot_instances_admin_read') THEN
    CREATE POLICY bot_instances_admin_read ON public.bot_instances
      FOR SELECT USING (public.is_admin_or_super());
  END IF;
END $$;

-- Add new realtime tables idempotently
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'trade_approvals'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.trade_approvals;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND tablename = 'custom_strategies'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.custom_strategies;
  END IF;
END $$;
