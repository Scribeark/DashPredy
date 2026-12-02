-- DashPredy V4 Additive Migration:
-- 1. Support 'inherit' (Follow Global Settings) on watchlist_items.routing_mode
-- 2. Support 'inherit' on custom_strategies.dispatch_mode
-- 3. Migrate legacy default_view='terminal' -> 'charts'

DO $$
DECLARE
  c_name TEXT;
BEGIN
  -- Update watchlist_items.routing_mode constraint to allow 'inherit'
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.watchlist_items'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%routing_mode%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.watchlist_items DROP CONSTRAINT %I', c_name);
  END IF;

  ALTER TABLE public.watchlist_items
    ALTER COLUMN routing_mode SET DEFAULT 'inherit';

  ALTER TABLE public.watchlist_items
    ADD CONSTRAINT watchlist_items_routing_mode_check
    CHECK (routing_mode IN ('inherit', 'auto', 'approve', 'muted'));

  -- Update custom_strategies.dispatch_mode constraint if present to allow 'inherit'
  SELECT conname INTO c_name
  FROM pg_constraint
  WHERE conrelid = 'public.custom_strategies'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) LIKE '%dispatch_mode%';

  IF c_name IS NOT NULL THEN
    EXECUTE format('ALTER TABLE public.custom_strategies DROP CONSTRAINT %I', c_name);
    ALTER TABLE public.custom_strategies
      ADD CONSTRAINT custom_strategies_dispatch_mode_check
      CHECK (dispatch_mode IN ('inherit', 'auto', 'approve', 'notify_only'));
  END IF;
END $$;

-- Migrate any saved 'terminal' default view to 'charts'
UPDATE public.user_settings
SET default_view = 'charts'
WHERE default_view = 'terminal';
