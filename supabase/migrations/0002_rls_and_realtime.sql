-- DashPredy Row-Level Security, Auto-Provisioning & Secure TradingView Webhook RPC

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.broker_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.risk_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.strategies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bot_instances ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.positions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.trades ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_endpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.market_candles_cache ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.engine_commands ENABLE ROW LEVEL SECURITY;

-- Tenant-scoped policies using cached (SELECT auth.uid())
DROP POLICY IF EXISTS "profiles_own" ON public.profiles;
CREATE POLICY "profiles_own" ON public.profiles
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = id)
  WITH CHECK ((SELECT auth.uid()) = id);

DROP POLICY IF EXISTS "broker_accounts_own" ON public.broker_accounts;
CREATE POLICY "broker_accounts_own" ON public.broker_accounts
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "risk_profiles_own" ON public.risk_profiles;
CREATE POLICY "risk_profiles_own" ON public.risk_profiles
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "strategies_own" ON public.strategies;
CREATE POLICY "strategies_own" ON public.strategies
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "bot_instances_own" ON public.bot_instances;
CREATE POLICY "bot_instances_own" ON public.bot_instances
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "ai_decisions_own" ON public.ai_decisions;
CREATE POLICY "ai_decisions_own" ON public.ai_decisions
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "positions_own" ON public.positions;
CREATE POLICY "positions_own" ON public.positions
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "orders_own" ON public.orders;
CREATE POLICY "orders_own" ON public.orders
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "trades_own" ON public.trades;
CREATE POLICY "trades_own" ON public.trades
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "webhook_endpoints_own" ON public.webhook_endpoints;
CREATE POLICY "webhook_endpoints_own" ON public.webhook_endpoints
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "webhook_logs_own" ON public.webhook_logs;
CREATE POLICY "webhook_logs_own" ON public.webhook_logs
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "engine_commands_own" ON public.engine_commands;
CREATE POLICY "engine_commands_own" ON public.engine_commands
  FOR ALL TO authenticated
  USING ((SELECT auth.uid()) = user_id)
  WITH CHECK ((SELECT auth.uid()) = user_id);

DROP POLICY IF EXISTS "candles_public_read" ON public.market_candles_cache;
CREATE POLICY "candles_public_read" ON public.market_candles_cache
  FOR SELECT TO authenticated, anon USING (TRUE);

-- Auto-provision new user with $100,000 FTMO Prop Demo Sandbox + 3 Strategies + TradingView Webhook
CREATE OR REPLACE FUNCTION public.provision_user_workspace(p_user_id UUID, p_email TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_account_id UUID;
  v_risk_id UUID;
  v_strat_id UUID;
BEGIN
  INSERT INTO public.profiles (id, email, full_name)
  VALUES (p_user_id, COALESCE(p_email, 'trader@dashpredy.app'), split_part(COALESCE(p_email, 'Trader'), '@', 1))
  ON CONFLICT (id) DO NOTHING;

  -- Skip if user already has a broker account
  IF EXISTS (SELECT 1 FROM public.broker_accounts WHERE user_id = p_user_id) THEN
    RETURN;
  END IF;

  INSERT INTO public.broker_accounts (user_id, label, broker_type, environment, balance, equity, permissions_verified, connection_latency_ms)
  VALUES (p_user_id, 'FTMO $100K Prop Sandbox', 'PAPER', 'PAPER', 100000.0000, 100000.0000, TRUE, 18)
  RETURNING id INTO v_account_id;

  INSERT INTO public.risk_profiles (user_id, broker_account_id, preset_name, initial_balance, daily_start_equity, daily_hwm_equity, overall_hwm_equity)
  VALUES (p_user_id, v_account_id, 'FTMO', 100000.0000, 100000.0000, 100000.0000, 100000.0000)
  RETURNING id INTO v_risk_id;

  INSERT INTO public.strategies (user_id, name, strategy_type, asset_class, symbols, rr_ratio, ai_mode)
  VALUES
    (p_user_id, 'AI Vol Squeeze Breakout', 'vol_squeeze_breakout', 'MULTI', ARRAY['BTCUSDT', 'XAUUSD', 'NAS100'], 2.50, 'a_plus')
  RETURNING id INTO v_strat_id;

  INSERT INTO public.strategies (user_id, name, strategy_type, asset_class, symbols, rr_ratio, ai_mode)
  VALUES
    (p_user_id, 'EMA20 Trend Pullback', 'trend_pullback', 'TRADFI', ARRAY['XAUUSD', 'EURUSD', 'NAS100'], 2.40, 'a_plus'),
    (p_user_id, 'SMC Liquidity Sweep', 'smc_sweep', 'CRYPTO', ARRAY['BTCUSDT', 'ETHUSDT', 'SOLUSDT'], 2.40, 'a_plus');

  INSERT INTO public.bot_instances (user_id, broker_account_id, risk_profile_id, strategy_id, name)
  VALUES (p_user_id, v_account_id, v_risk_id, v_strat_id, 'Primary AI Prop Bot');

  INSERT INTO public.webhook_endpoints (user_id, broker_account_id, name)
  VALUES (p_user_id, v_account_id, 'TradingView Master Webhook');
END;
$$;

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.provision_user_workspace(NEW.id, NEW.email);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- Secure TradingView Webhook Ingress RPC (verifies per-endpoint token & secret, runs Prop Shield + logs 4-stage trace)
CREATE OR REPLACE FUNCTION public.ingest_tradingview_webhook(
  p_endpoint_token TEXT,
  p_secret TEXT,
  p_symbol TEXT,
  p_action TEXT,
  p_price NUMERIC,
  p_sl NUMERIC,
  p_tp NUMERIC,
  p_volume NUMERIC,
  p_strategy TEXT,
  p_win_prob NUMERIC,
  p_expected_r NUMERIC,
  p_ai_approved BOOLEAN,
  p_raw_payload JSONB,
  p_source_ip TEXT DEFAULT 'tradingview'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_ep public.webhook_endpoints%ROWTYPE;
  v_rp public.risk_profiles%ROWTYPE;
  v_acct public.broker_accounts%ROWTYPE;
  v_side TEXT;
  v_status TEXT;
  v_reason TEXT;
  v_decision_id UUID;
  v_pos_id UUID;
  v_ticket TEXT;
  v_trace JSONB;
  v_idem TEXT;
BEGIN
  SELECT * INTO v_ep FROM public.webhook_endpoints WHERE endpoint_token = p_endpoint_token AND is_active = TRUE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'http_status', 404, 'status', 'REJECTED_AUTH', 'reason', 'Unknown or disabled webhook endpoint token');
  END IF;

  IF v_ep.signing_secret <> COALESCE(p_secret, '') THEN
    INSERT INTO public.webhook_logs (user_id, webhook_endpoint_id, source_ip, idempotency_key, raw_payload, status, http_status, error_message)
    VALUES (v_ep.user_id, v_ep.id, p_source_ip, gen_random_uuid()::text, p_raw_payload, 'REJECTED_AUTH', 401, 'Invalid signing secret');
    RETURN jsonb_build_object('ok', false, 'http_status', 401, 'status', 'REJECTED_AUTH', 'reason', 'Invalid webhook signing secret');
  END IF;

  SELECT * INTO v_acct FROM public.broker_accounts WHERE id = v_ep.broker_account_id;
  SELECT * INTO v_rp FROM public.risk_profiles WHERE broker_account_id = v_ep.broker_account_id;

  v_side := CASE WHEN UPPER(p_action) IN ('BUY', 'LONG') THEN 'BUY' ELSE 'SELL' END;
  v_idem := md5(v_ep.id::text || p_symbol || v_side || floor(extract(epoch from now()) / 5)::text);

  -- Evaluate Prop-Firm Shield
  IF v_rp.kill_switch_tripped OR v_rp.circuit_breaker_tier IN ('SOFT_HALT', 'KILL_SWITCH') THEN
    v_status := 'BLOCKED_RISK';
    v_reason := 'Prop-Firm Risk Shield active (' || v_rp.circuit_breaker_tier || '): trading locked';
  ELSIF NOT p_ai_approved AND NOT v_ep.bypass_ai_filter THEN
    v_status := 'BLOCKED_AI';
    v_reason := 'AI Gatekeeper blocked low-expectancy setup (E[R]=' || round(p_expected_r, 3)::text || 'R)';
  ELSE
    v_status := 'EXECUTED';
    v_reason := 'Approved by AI Gatekeeper & Prop-Firm Shield (' || v_rp.circuit_breaker_tier || ')';
  END IF;

  INSERT INTO public.ai_decisions (
    user_id, broker_account_id, symbol, asset_class, strategy_name, side,
    entry_price, sl_price, tp_price, win_probability, expected_r, risk_multiplier,
    ai_approved, risk_approved, final_decision, decision_reason
  )
  VALUES (
    v_ep.user_id, v_ep.broker_account_id, UPPER(p_symbol),
    CASE WHEN UPPER(p_symbol) LIKE '%USDT%' THEN 'CRYPTO' ELSE 'TRADFI' END,
    COALESCE(p_strategy, 'tradingview_webhook'), v_side,
    p_price, p_sl, p_tp, p_win_prob, p_expected_r, 1.0,
    p_ai_approved, (v_status <> 'BLOCKED_RISK'),
    CASE WHEN v_status = 'EXECUTED' THEN 'EXECUTED' WHEN v_status = 'BLOCKED_AI' THEN 'REJECTED_AI' ELSE 'REJECTED_RISK' END,
    v_reason
  )
  RETURNING id INTO v_decision_id;

  v_ticket := 'TV-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  IF v_status = 'EXECUTED' THEN
    INSERT INTO public.positions (
      user_id, broker_account_id, ai_decision_id, broker_ticket, symbol,
      asset_class, side, volume, entry_price, current_price, sl_price, tp_price,
      initial_sl_distance, strategy_name, status
    )
    VALUES (
      v_ep.user_id, v_ep.broker_account_id, v_decision_id, v_ticket, UPPER(p_symbol),
      CASE WHEN UPPER(p_symbol) LIKE '%USDT%' THEN 'CRYPTO' ELSE 'TRADFI' END,
      v_side, p_volume, p_price, p_price, p_sl, p_tp,
      ABS(p_price - p_sl), COALESCE(p_strategy, 'tradingview_webhook'), 'OPEN'
    )
    RETURNING id INTO v_pos_id;

    INSERT INTO public.orders (
      user_id, broker_account_id, position_id, ai_decision_id, client_order_id,
      broker_order_id, symbol, side, order_type, requested_volume, filled_volume, avg_fill_price, status
    )
    VALUES (
      v_ep.user_id, v_ep.broker_account_id, v_pos_id, v_decision_id, v_ticket,
      v_ticket, UPPER(p_symbol), v_side, 'MARKET', p_volume, p_volume, p_price, 'FILLED'
    );

    UPDATE public.risk_profiles SET trades_today = trades_today + 1, updated_at = NOW() WHERE id = v_rp.id;
  END IF;

  v_trace := jsonb_build_array(
    jsonb_build_object('stage', '1. Webhook Ingress', 'ok', true, 'detail', 'Verified endpoint & signing secret'),
    jsonb_build_object('stage', '2. AI Meta-Filter', 'ok', p_ai_approved OR v_ep.bypass_ai_filter, 'detail', 'WinProb ' || round(p_win_prob * 100, 1)::text || '% · E[R] ' || round(p_expected_r, 2)::text || 'R'),
    jsonb_build_object('stage', '3. Prop Risk Shield', 'ok', v_status <> 'BLOCKED_RISK', 'detail', v_rp.preset_name || ' · Tier ' || v_rp.circuit_breaker_tier),
    jsonb_build_object('stage', '4. Order Execution', 'ok', v_status = 'EXECUTED', 'detail', CASE WHEN v_status = 'EXECUTED' THEN 'Filled ' || v_ticket || ' @ ' || p_price::text ELSE v_reason END)
  );

  INSERT INTO public.webhook_logs (user_id, webhook_endpoint_id, source_ip, idempotency_key, raw_payload, stage_trace, status, http_status)
  VALUES (v_ep.user_id, v_ep.id, p_source_ip, v_idem, p_raw_payload, v_trace, v_status, 200);

  UPDATE public.webhook_endpoints SET last_triggered_at = NOW() WHERE id = v_ep.id;

  RETURN jsonb_build_object(
    'ok', true,
    'http_status', 200,
    'status', v_status,
    'ticket', v_ticket,
    'reason', v_reason,
    'position_id', v_pos_id,
    'stage_trace', v_trace
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.ingest_tradingview_webhook(TEXT, TEXT, TEXT, TEXT, NUMERIC, NUMERIC, NUMERIC, NUMERIC, TEXT, NUMERIC, NUMERIC, BOOLEAN, JSONB, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.provision_user_workspace(UUID, TEXT) TO authenticated;

-- Enable Supabase Realtime publication on key live tables
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.positions;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.trades;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.ai_decisions;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.risk_profiles;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
DO $$
BEGIN
  ALTER PUBLICATION supabase_realtime ADD TABLE public.webhook_logs;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
