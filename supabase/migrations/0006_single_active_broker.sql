-- DashPredy V4.1 Migration:
-- 1. Clean up old FTMO sandbox label -> Paper Practice Sandbox (set standby)
-- 2. Ensure Founder's active Bybit Demo row is explicitly represented in broker_accounts
-- 3. Enforce mathematically that every user can only have ONE active broker at a time

UPDATE public.broker_accounts
SET label = 'Paper Practice Sandbox', is_active = FALSE, updated_at = NOW()
WHERE label ILIKE '%FTMO%' AND broker_type = 'PAPER';

-- Ensure founder has an explicit Bybit Demo row set active if no active row exists
INSERT INTO public.broker_accounts (
  user_id, label, broker_type, provider_tag, environment,
  account_currency, permissions_verified, is_active,
  perm_read_balance, perm_manual_trade, perm_bot_auto_trade, perm_auto_flatten,
  max_lot_cap, max_risk_usd_cap
)
SELECT
  p.id, 'Bybit Demo', 'BYBIT', 'BYBIT', 'DEMO',
  'USDT', TRUE, TRUE,
  TRUE, TRUE, TRUE, TRUE,
  50, 25000
FROM public.profiles p
WHERE LOWER(p.email) = 'mabinuoridare@gmail.com'
  AND NOT EXISTS (
    SELECT 1 FROM public.broker_accounts b
    WHERE b.user_id = p.id AND b.is_active = TRUE
  );

-- Silence any duplicate active rows per user (keep newest active row only)
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY user_id ORDER BY created_at DESC) AS rn
  FROM public.broker_accounts
  WHERE is_active = TRUE
)
UPDATE public.broker_accounts
SET is_active = FALSE, updated_at = NOW()
WHERE id IN (SELECT id FROM ranked WHERE rn > 1);

-- Partial unique index: strictly at most ONE active broker per user
CREATE UNIQUE INDEX IF NOT EXISTS ux_single_active_broker_per_user
  ON public.broker_accounts (user_id)
  WHERE is_active = TRUE;

-- Update legacy FTMO prop_preset values in user_settings to clean universal 'Balanced'
UPDATE public.user_settings
SET prop_preset = 'Balanced'
WHERE prop_preset IN ('FTMO', 'The5ers', 'FundedNext');
