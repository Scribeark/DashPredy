-- DashPredy V4.2 Migration:
-- 1. Allow IQ_OPTION in public.broker_accounts.broker_type
-- 2. Create public.trade_history with explicit origin ('MANUAL' | 'TRADING_BOT' | 'AI') and status ('OPEN' | 'CLOSED')
-- 3. Pre-register Founder's IQ Option MCP account in SILENT standby (preserving active Bybit Demo & single-active-broker rule)

DO $$
DECLARE
  c_name TEXT;
BEGIN
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.broker_accounts'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%broker_type%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.broker_accounts DROP CONSTRAINT %I', c_name);
    ALTER TABLE public.broker_accounts
      ADD CONSTRAINT broker_accounts_broker_type_check
      CHECK (broker_type IN ('PAPER', 'BYBIT', 'BINANCE', 'OKX', 'DERIV', 'MT5_EA', 'CTRADER', 'IQ_OPTION'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.trade_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  broker_account_id UUID REFERENCES public.broker_accounts(id) ON DELETE SET NULL,
  broker_label TEXT NOT NULL DEFAULT 'Bybit Demo',
  broker_type TEXT NOT NULL DEFAULT 'BYBIT',
  broker_order_id TEXT,
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'CLOSED')),
  origin TEXT NOT NULL DEFAULT 'MANUAL' CHECK (origin IN ('MANUAL', 'TRADING_BOT', 'AI')),
  strategy_name TEXT,
  qty NUMERIC(18,6) NOT NULL DEFAULT 0,
  entry_price NUMERIC(18,8) NOT NULL DEFAULT 0,
  exit_price NUMERIC(18,8),
  sl_price NUMERIC(18,8),
  tp_price NUMERIC(18,8),
  realized_pnl NUMERIC(18,4),
  ai_confidence NUMERIC(6,2),
  notes TEXT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_trade_history_user_opened
  ON public.trade_history (user_id, opened_at DESC);

ALTER TABLE public.trade_history ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE tablename = 'trade_history' AND policyname = 'trade_history_own_all'
  ) THEN
    CREATE POLICY trade_history_own_all ON public.trade_history
      FOR ALL USING (user_id = (SELECT auth.uid()))
      WITH CHECK (user_id = (SELECT auth.uid()));
  END IF;
END $$;

-- Add Founder's IQ Option MCP account in Silent standby (is_active = FALSE so active Bybit Demo stays undisturbed)
INSERT INTO public.broker_accounts (
  user_id, label, broker_type, provider_tag, environment,
  account_currency, api_key_preview, permissions_verified, is_active,
  perm_read_balance, perm_manual_trade, perm_bot_auto_trade, perm_auto_flatten,
  max_lot_cap, max_risk_usd_cap
)
SELECT
  p.id, 'IQ Option (MCP Practice)', 'IQ_OPTION', 'IQ_OPTION', 'DEMO',
  'USD', 'kUaL••••mGew', TRUE, FALSE,
  TRUE, TRUE, TRUE, TRUE,
  10, 2500
FROM public.profiles p
WHERE LOWER(p.email) = 'mabinuoridare@gmail.com'
  AND NOT EXISTS (
    SELECT 1 FROM public.broker_accounts b
    WHERE b.user_id = p.id AND b.broker_type = 'IQ_OPTION'
  );
