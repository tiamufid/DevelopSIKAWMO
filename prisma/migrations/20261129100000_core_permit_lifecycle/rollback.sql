DROP TABLE IF EXISTS "public"."permit_status_history";

ALTER TABLE "public"."permit_planning"
  DROP CONSTRAINT IF EXISTS "permit_planning_completion_confirmed_by_fkey",
  DROP CONSTRAINT IF EXISTS "permit_planning_approved_validity_range_check",
  DROP CONSTRAINT IF EXISTS "permit_planning_progress_percentage_range_check";

ALTER TABLE "public"."permit_planning"
  DROP COLUMN IF EXISTS "lifecycle_status",
  DROP COLUMN IF EXISTS "shift_operational_status",
  DROP COLUMN IF EXISTS "work_progress_status",
  DROP COLUMN IF EXISTS "progress_percentage",
  DROP COLUMN IF EXISTS "approved_validity_start",
  DROP COLUMN IF EXISTS "approved_validity_end",
  DROP COLUMN IF EXISTS "activated_at",
  DROP COLUMN IF EXISTS "expired_at",
  DROP COLUMN IF EXISTS "closed_at",
  DROP COLUMN IF EXISTS "cancelled_at",
  DROP COLUMN IF EXISTS "completion_confirmed_at",
  DROP COLUMN IF EXISTS "completion_confirmed_by",
  DROP COLUMN IF EXISTS "lifecycle_verification_required",
  DROP COLUMN IF EXISTS "lifecycle_verification_reason";

DROP TYPE IF EXISTS "public"."permit_status_source";
DROP TYPE IF EXISTS "public"."permit_status_category";
DROP TYPE IF EXISTS "public"."work_progress_status";
DROP TYPE IF EXISTS "public"."shift_operational_status";
DROP TYPE IF EXISTS "public"."permit_lifecycle_status";

-- PostgreSQL cannot remove enum values safely. EXPIRED and CLOSED remain available
-- in permit_status after rollback and do not affect legacy records.
