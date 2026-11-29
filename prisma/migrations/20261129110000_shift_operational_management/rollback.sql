ALTER TABLE "public"."permit_planning"
  DROP CONSTRAINT IF EXISTS "permit_planning_current_operational_shift_id_fkey",
  DROP CONSTRAINT IF EXISTS "permit_planning_current_operational_session_id_fkey",
  DROP COLUMN IF EXISTS "work_shift",
  DROP COLUMN IF EXISTS "current_operational_shift_id",
  DROP COLUMN IF EXISTS "current_operational_session_id";

ALTER TABLE "public"."permit_status_history"
  DROP COLUMN IF EXISTS "action",
  DROP COLUMN IF EXISTS "previous_progress",
  DROP COLUMN IF EXISTS "new_progress",
  DROP COLUMN IF EXISTS "effective_at";

DROP TABLE IF EXISTS "public"."notifications";
DROP TABLE IF EXISTS "public"."progress_compliance";
DROP TABLE IF EXISTS "public"."progress_updates";
DROP TABLE IF EXISTS "public"."operational_sessions";
DROP TABLE IF EXISTS "public"."operational_shifts";
DROP TABLE IF EXISTS "public"."operational_configuration";

DROP TYPE IF EXISTS "public"."notification_status";
DROP TYPE IF EXISTS "public"."notification_type";
DROP TYPE IF EXISTS "public"."progress_compliance_status";
DROP TYPE IF EXISTS "public"."operational_closure_method";
DROP TYPE IF EXISTS "public"."operational_shift_status";
DROP TYPE IF EXISTS "public"."work_shift";

-- PostgreSQL cannot remove enum values safely. Added operational/progress values
-- remain available after rollback and do not alter preserved permit records.
