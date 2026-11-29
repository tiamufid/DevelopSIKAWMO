-- Run on SIKAWMO Production using the privileged Supabase database connection.
-- Requires pg_cron, the http extension in sikawmo_scheduler, and the Vault secret.
SELECT cron.schedule(
  'sikawmo-production-permit-lifecycle',
  '0 * * * *',
  $job$
  DO $request$
  DECLARE
    bearer_secret text;
    result sikawmo_scheduler.http_response;
    payload jsonb;
  BEGIN
    SELECT decrypted_secret INTO STRICT bearer_secret
      FROM vault.decrypted_secrets
      WHERE name = 'sikawmo_production_cron_secret';
    IF length(bearer_secret) < 32 THEN
      RAISE EXCEPTION 'Invalid SIKAWMO scheduler credential';
    END IF;

    PERFORM set_config('http.curlopt_timeout_ms', '25000', true);
    SELECT * INTO STRICT result
      FROM sikawmo_scheduler.http((
        'GET',
        'https://develop-sikawmo.vercel.app/api/permit-lifecycle/run',
        ARRAY[sikawmo_scheduler.http_header('Authorization', 'Bearer ' || bearer_secret)],
        NULL,
        NULL
      )::sikawmo_scheduler.http_request);

    IF result.status IS DISTINCT FROM 200 THEN
      RAISE EXCEPTION 'SIKAWMO scheduler returned HTTP %', result.status;
    END IF;
    payload := result.content::jsonb;
    IF payload->>'success' IS DISTINCT FROM 'true' OR payload #>> '{data,executedAt}' IS NULL THEN
      RAISE EXCEPTION 'SIKAWMO scheduler returned an invalid success response';
    END IF;
    RAISE NOTICE 'SIKAWMO scheduler HTTP 200 at %', payload #>> '{data,executedAt}';
  END;
  $request$;
  $job$
);
