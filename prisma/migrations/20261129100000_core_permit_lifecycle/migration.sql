ALTER TYPE "public"."permit_status" ADD VALUE IF NOT EXISTS 'EXPIRED';
ALTER TYPE "public"."permit_status" ADD VALUE IF NOT EXISTS 'CLOSED';

ALTER TABLE "public"."permit_planning"
  ADD COLUMN IF NOT EXISTS "work_progress" VARCHAR(100);

CREATE TYPE "public"."permit_lifecycle_status" AS ENUM (
  'DRAFT',
  'PENDING_APPROVAL',
  'APPROVED',
  'ACTIVE',
  'CLOSED',
  'EXPIRED',
  'CANCELLED',
  'REJECTED'
);

CREATE TYPE "public"."shift_operational_status" AS ENUM (
  'NOT_OPENED',
  'OPEN',
  'TEMPORARILY_CLOSED'
);

CREATE TYPE "public"."work_progress_status" AS ENUM (
  'NEW_PERMIT',
  'IN_PROGRESS',
  'SUSPEND',
  'COMPLETED'
);

CREATE TYPE "public"."permit_status_category" AS ENUM (
  'LIFECYCLE',
  'APPROVAL',
  'SHIFT_OPERATIONAL',
  'WORK_PROGRESS'
);

CREATE TYPE "public"."permit_status_source" AS ENUM (
  'USER',
  'SYSTEM',
  'MIGRATION'
);

ALTER TABLE "public"."permit_planning"
  ADD COLUMN "lifecycle_status" "public"."permit_lifecycle_status" NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN "shift_operational_status" "public"."shift_operational_status",
  ADD COLUMN "work_progress_status" "public"."work_progress_status",
  ADD COLUMN "progress_percentage" SMALLINT,
  ADD COLUMN "approved_validity_start" TIMESTAMP(3),
  ADD COLUMN "approved_validity_end" TIMESTAMP(3),
  ADD COLUMN "activated_at" TIMESTAMP(3),
  ADD COLUMN "expired_at" TIMESTAMP(3),
  ADD COLUMN "closed_at" TIMESTAMP(3),
  ADD COLUMN "cancelled_at" TIMESTAMP(3),
  ADD COLUMN "completion_confirmed_at" TIMESTAMP(3),
  ADD COLUMN "completion_confirmed_by" INTEGER,
  ADD COLUMN "lifecycle_verification_required" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "lifecycle_verification_reason" TEXT;

CREATE TABLE "public"."permit_status_history" (
  "id" SERIAL NOT NULL,
  "permit_id" INTEGER NOT NULL,
  "category" "public"."permit_status_category" NOT NULL,
  "from_status" VARCHAR(50),
  "to_status" VARCHAR(50) NOT NULL,
  "reason" TEXT,
  "details" TEXT,
  "source" "public"."permit_status_source" NOT NULL DEFAULT 'USER',
  "actor_id" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "permit_status_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "permit_planning_lifecycle_status_idx" ON "public"."permit_planning"("lifecycle_status");
CREATE INDEX "permit_planning_approved_validity_end_idx" ON "public"."permit_planning"("approved_validity_end");
CREATE INDEX "permit_planning_lifecycle_verification_required_idx" ON "public"."permit_planning"("lifecycle_verification_required");
CREATE INDEX "permit_status_history_permit_id_created_at_idx" ON "public"."permit_status_history"("permit_id", "created_at");

ALTER TABLE "public"."permit_status_history"
  ADD CONSTRAINT "permit_status_history_permit_id_fkey"
  FOREIGN KEY ("permit_id") REFERENCES "public"."permit_planning"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."permit_status_history"
  ADD CONSTRAINT "permit_status_history_actor_id_fkey"
  FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."permit_planning"
  ADD CONSTRAINT "permit_planning_completion_confirmed_by_fkey"
  FOREIGN KEY ("completion_confirmed_by") REFERENCES "public"."users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."permit_planning"
  ADD CONSTRAINT "permit_planning_approved_validity_range_check"
  CHECK (
    "approved_validity_start" IS NULL
    OR "approved_validity_end" IS NULL
    OR "approved_validity_end" > "approved_validity_start"
  );

ALTER TABLE "public"."permit_planning"
  ADD CONSTRAINT "permit_planning_progress_percentage_range_check"
  CHECK ("progress_percentage" IS NULL OR "progress_percentage" BETWEEN 0 AND 100);

UPDATE "public"."permit_planning"
SET "lifecycle_status" = CASE "status"::text
  WHEN 'DRAFT' THEN 'DRAFT'::"public"."permit_lifecycle_status"
  WHEN 'PENDING_PTWC' THEN 'DRAFT'::"public"."permit_lifecycle_status"
  WHEN 'SUBMITTED' THEN 'PENDING_APPROVAL'::"public"."permit_lifecycle_status"
  WHEN 'PENDING_AA_APPROVAL' THEN 'PENDING_APPROVAL'::"public"."permit_lifecycle_status"
  WHEN 'PENDING_SC_APPROVAL' THEN 'PENDING_APPROVAL'::"public"."permit_lifecycle_status"
  WHEN 'AA_APPROVED' THEN 'PENDING_APPROVAL'::"public"."permit_lifecycle_status"
  WHEN 'FULLY_APPROVED' THEN 'APPROVED'::"public"."permit_lifecycle_status"
  WHEN 'ACTIVE' THEN 'ACTIVE'::"public"."permit_lifecycle_status"
  WHEN 'COMPLETED' THEN 'CLOSED'::"public"."permit_lifecycle_status"
  WHEN 'CANCELLED' THEN 'CANCELLED'::"public"."permit_lifecycle_status"
  WHEN 'REJECTED_BY_AA' THEN 'REJECTED'::"public"."permit_lifecycle_status"
  WHEN 'REJECTED_BY_SC' THEN 'REJECTED'::"public"."permit_lifecycle_status"
  ELSE 'DRAFT'::"public"."permit_lifecycle_status"
END;

UPDATE "public"."permit_planning"
SET "work_progress_status" = CASE "work_progress"
  WHEN 'New Permit' THEN 'NEW_PERMIT'::"public"."work_progress_status"
  WHEN 'In Progress' THEN 'IN_PROGRESS'::"public"."work_progress_status"
  WHEN 'Suspend' THEN 'SUSPEND'::"public"."work_progress_status"
  WHEN 'Completed' THEN 'COMPLETED'::"public"."work_progress_status"
  ELSE NULL
END;

UPDATE "public"."permit_planning"
SET "lifecycle_verification_reason" = concat_ws(', ',
  CASE
    WHEN "status"::text IN ('FULLY_APPROVED', 'ACTIVE', 'COMPLETED')
      AND ("approved_validity_start" IS NULL OR "approved_validity_end" IS NULL)
    THEN 'MISSING_APPROVED_VALIDITY'
    ELSE NULL
  END,
  CASE
    WHEN "status"::text = 'ACTIVE' AND "work_progress" = 'Completed'
    THEN 'ACTIVE_WITH_COMPLETED_PROGRESS_REQUIRES_REVIEW'
    ELSE NULL
  END,
  CASE
    WHEN "status"::text = 'ACTIVE' AND "end_date" <= CURRENT_TIMESTAMP
    THEN 'ACTIVE_PAST_PLANNED_END_REQUIRES_REVIEW'
    ELSE NULL
  END,
  CASE
    WHEN "status"::text = 'ACTIVE'
      AND ("aa_approved_at" IS NULL OR "sc_approved_at" IS NULL)
    THEN 'ACTIVE_WITHOUT_COMPLETE_APPROVAL_TIMESTAMPS'
    ELSE NULL
  END,
  CASE
    WHEN "work_progress" IS NULL
    THEN 'MISSING_HISTORICAL_PROGRESS'
    ELSE NULL
  END,
  CASE
    WHEN "status"::text IN ('FULLY_APPROVED', 'ACTIVE', 'COMPLETED')
    THEN 'MISSING_SHIFT_ASSIGNMENT'
    ELSE NULL
  END,
  CASE
    WHEN "status"::text = 'COMPLETED' AND "closed_at" IS NULL
    THEN 'MISSING_CLOSURE_TIMESTAMP'
    ELSE NULL
  END
)
WHERE "status"::text IN ('DRAFT', 'PENDING_PTWC', 'SUBMITTED', 'PENDING_AA_APPROVAL',
  'PENDING_SC_APPROVAL', 'AA_APPROVED', 'FULLY_APPROVED', 'ACTIVE', 'COMPLETED',
  'CANCELLED', 'REJECTED_BY_AA', 'REJECTED_BY_SC');

UPDATE "public"."permit_planning"
SET "lifecycle_verification_required" = "lifecycle_verification_reason" IS NOT NULL;

INSERT INTO "public"."permit_status_history" (
  "permit_id",
  "category",
  "from_status",
  "to_status",
  "reason",
  "source",
  "created_at"
)
SELECT
  "id",
  'LIFECYCLE'::"public"."permit_status_category",
  NULL,
  "lifecycle_status"::text,
  'Phase 3 baseline migration; historical timestamps were not inferred.',
  'MIGRATION'::"public"."permit_status_source",
  CURRENT_TIMESTAMP
FROM "public"."permit_planning";

ALTER TABLE "public"."permit_planning"
  ALTER COLUMN "shift_operational_status" SET DEFAULT 'NOT_OPENED',
  ALTER COLUMN "work_progress_status" SET DEFAULT 'NEW_PERMIT',
  ALTER COLUMN "progress_percentage" SET DEFAULT 0;
