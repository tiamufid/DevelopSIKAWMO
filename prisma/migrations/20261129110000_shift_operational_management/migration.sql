ALTER TYPE "public"."shift_operational_status" ADD VALUE IF NOT EXISTS 'NOT_APPLICABLE';
ALTER TYPE "public"."shift_operational_status" ADD VALUE IF NOT EXISTS 'AWAITING_OPENING';
ALTER TYPE "public"."shift_operational_status" ADD VALUE IF NOT EXISTS 'AWAITING_REISSUANCE';
ALTER TYPE "public"."shift_operational_status" ADD VALUE IF NOT EXISTS 'CLOSED';
ALTER TYPE "public"."work_progress_status" ADD VALUE IF NOT EXISTS 'INCOMPLETE';

CREATE TYPE "public"."work_shift" AS ENUM ('DAY', 'NIGHT');
CREATE TYPE "public"."operational_shift_status" AS ENUM (
  'AWAITING_OPENING',
  'OPEN',
  'TEMPORARILY_CLOSED',
  'AWAITING_REISSUANCE',
  'CLOSED'
);
CREATE TYPE "public"."operational_closure_method" AS ENUM (
  'AUTOMATIC_SHIFT_END',
  'MANUAL',
  'PERMANENT_COMPLETION',
  'EXPIRATION',
  'CANCELLATION'
);
CREATE TYPE "public"."progress_compliance_status" AS ENUM ('PENDING', 'ON_TIME', 'MISSED');
CREATE TYPE "public"."notification_type" AS ENUM (
  'PENDING_APPROVAL',
  'PERMIT_ACTIVATED',
  'INITIAL_OPENING_REQUIRED',
  'SHIFT_APPROACHING_COMPLETION',
  'MISSING_PROGRESS_UPDATE',
  'TEMPORARY_SHIFT_CLOSURE',
  'AWAITING_REISSUANCE',
  'APPROACHING_EXPIRATION',
  'PERMIT_EXPIRED',
  'PERMIT_CLOSED'
);
CREATE TYPE "public"."notification_status" AS ENUM ('UNREAD', 'READ');

CREATE TABLE "public"."operational_configuration" (
  "id" INTEGER NOT NULL DEFAULT 1,
  "day_shift_enabled" BOOLEAN NOT NULL DEFAULT false,
  "night_shift_enabled" BOOLEAN NOT NULL DEFAULT false,
  "reminder_lead_minutes" INTEGER NOT NULL DEFAULT 60,
  "policy_reference" TEXT,
  "updated_by" INTEGER,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "operational_configuration_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "public"."permit_planning"
  ADD COLUMN "work_shift" "public"."work_shift",
  ADD COLUMN "current_operational_shift_id" INTEGER,
  ADD COLUMN "current_operational_session_id" INTEGER;

ALTER TABLE "public"."permit_status_history"
  ADD COLUMN "action" VARCHAR(100),
  ADD COLUMN "previous_progress" SMALLINT,
  ADD COLUMN "new_progress" SMALLINT,
  ADD COLUMN "effective_at" TIMESTAMP(3);

CREATE TABLE "public"."operational_shifts" (
  "id" SERIAL NOT NULL,
  "permit_id" INTEGER NOT NULL,
  "shift_date" DATE NOT NULL,
  "shift_type" "public"."work_shift" NOT NULL,
  "scheduled_start" TIMESTAMP(3) NOT NULL,
  "scheduled_end" TIMESTAMP(3) NOT NULL,
  "status" "public"."operational_shift_status" NOT NULL DEFAULT 'AWAITING_OPENING',
  "opened_at" TIMESTAMP(3),
  "last_reissued_at" TIMESTAMP(3),
  "closed_at" TIMESTAMP(3),
  "opened_by" INTEGER,
  "closed_by" INTEGER,
  "opening_progress" SMALLINT,
  "closing_progress" SMALLINT,
  "closure_method" "public"."operational_closure_method",
  "remarks" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "operational_shifts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "operational_shifts_permit_date_type_key" UNIQUE ("permit_id", "shift_date", "shift_type"),
  CONSTRAINT "operational_shifts_scheduled_range_check" CHECK ("scheduled_end" > "scheduled_start"),
  CONSTRAINT "operational_shifts_opening_progress_check" CHECK ("opening_progress" IS NULL OR "opening_progress" BETWEEN 0 AND 100),
  CONSTRAINT "operational_shifts_closing_progress_check" CHECK ("closing_progress" IS NULL OR "closing_progress" BETWEEN 0 AND 100)
);

CREATE TABLE "public"."operational_sessions" (
  "id" SERIAL NOT NULL,
  "operational_shift_id" INTEGER NOT NULL,
  "segment_number" INTEGER NOT NULL,
  "opened_at" TIMESTAMP(3) NOT NULL,
  "closed_at" TIMESTAMP(3),
  "opened_by" INTEGER NOT NULL,
  "closed_by" INTEGER,
  "opening_progress" SMALLINT NOT NULL,
  "closing_progress" SMALLINT,
  "closure_method" "public"."operational_closure_method",
  "remarks" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "operational_sessions_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "operational_sessions_shift_segment_key" UNIQUE ("operational_shift_id", "segment_number"),
  CONSTRAINT "operational_sessions_segment_check" CHECK ("segment_number" > 0),
  CONSTRAINT "operational_sessions_opening_progress_check" CHECK ("opening_progress" BETWEEN 0 AND 100),
  CONSTRAINT "operational_sessions_closing_progress_check" CHECK ("closing_progress" IS NULL OR "closing_progress" BETWEEN 0 AND 100)
);

CREATE TABLE "public"."progress_updates" (
  "id" SERIAL NOT NULL,
  "permit_id" INTEGER NOT NULL,
  "operational_shift_id" INTEGER,
  "operational_session_id" INTEGER,
  "previous_percentage" SMALLINT NOT NULL,
  "new_percentage" SMALLINT NOT NULL,
  "remarks" TEXT NOT NULL,
  "actual_updated_at" TIMESTAMP(3) NOT NULL,
  "updated_by" INTEGER NOT NULL,
  "is_correction" BOOLEAN NOT NULL DEFAULT false,
  "correction_of_id" INTEGER,
  "correction_reason" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "progress_updates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "progress_updates_previous_percentage_check" CHECK ("previous_percentage" BETWEEN 0 AND 100),
  CONSTRAINT "progress_updates_new_percentage_check" CHECK ("new_percentage" BETWEEN 0 AND 100)
);

CREATE TABLE "public"."progress_compliance" (
  "id" SERIAL NOT NULL,
  "permit_id" INTEGER NOT NULL,
  "operational_shift_id" INTEGER NOT NULL,
  "reminder_at" TIMESTAMP(3) NOT NULL,
  "reminder_sent_at" TIMESTAMP(3),
  "due_at" TIMESTAMP(3) NOT NULL,
  "status" "public"."progress_compliance_status" NOT NULL DEFAULT 'PENDING',
  "first_progress_update_id" INTEGER,
  "missed_at" TIMESTAMP(3),
  "late_reported_at" TIMESTAMP(3),
  "late_progress_update_id" INTEGER,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "progress_compliance_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "progress_compliance_shift_key" UNIQUE ("operational_shift_id"),
  CONSTRAINT "progress_compliance_due_after_reminder_check" CHECK ("due_at" > "reminder_at")
);

CREATE TABLE "public"."notifications" (
  "id" SERIAL NOT NULL,
  "user_id" INTEGER NOT NULL,
  "permit_id" INTEGER,
  "operational_shift_id" INTEGER,
  "type" "public"."notification_type" NOT NULL,
  "title" VARCHAR(255) NOT NULL,
  "message" TEXT NOT NULL,
  "status" "public"."notification_status" NOT NULL DEFAULT 'UNREAD',
  "dedupe_key" VARCHAR(255) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "read_at" TIMESTAMP(3),
  CONSTRAINT "notifications_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notifications_dedupe_key_key" UNIQUE ("dedupe_key")
);

CREATE INDEX "permit_planning_shift_operational_status_idx" ON "public"."permit_planning"("shift_operational_status");
CREATE INDEX "permit_planning_work_shift_idx" ON "public"."permit_planning"("work_shift");
CREATE UNIQUE INDEX "permit_planning_current_operational_shift_id_key" ON "public"."permit_planning"("current_operational_shift_id");
CREATE UNIQUE INDEX "permit_planning_current_operational_session_id_key" ON "public"."permit_planning"("current_operational_session_id");
CREATE INDEX "operational_shifts_permit_scheduled_start_idx" ON "public"."operational_shifts"("permit_id", "scheduled_start");
CREATE INDEX "operational_shifts_status_scheduled_end_idx" ON "public"."operational_shifts"("status", "scheduled_end");
CREATE INDEX "operational_sessions_closed_at_idx" ON "public"."operational_sessions"("closed_at");
CREATE INDEX "progress_updates_permit_actual_updated_at_idx" ON "public"."progress_updates"("permit_id", "actual_updated_at");
CREATE INDEX "progress_updates_shift_actual_updated_at_idx" ON "public"."progress_updates"("operational_shift_id", "actual_updated_at");
CREATE INDEX "progress_compliance_status_due_at_idx" ON "public"."progress_compliance"("status", "due_at");
CREATE INDEX "notifications_user_status_created_at_idx" ON "public"."notifications"("user_id", "status", "created_at");

ALTER TABLE "public"."operational_configuration"
  ADD CONSTRAINT "operational_configuration_updated_by_fkey"
  FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."operational_shifts"
  ADD CONSTRAINT "operational_shifts_permit_id_fkey"
  FOREIGN KEY ("permit_id") REFERENCES "public"."permit_planning"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "operational_shifts_opened_by_fkey"
  FOREIGN KEY ("opened_by") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "operational_shifts_closed_by_fkey"
  FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."operational_sessions"
  ADD CONSTRAINT "operational_sessions_shift_id_fkey"
  FOREIGN KEY ("operational_shift_id") REFERENCES "public"."operational_shifts"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "operational_sessions_opened_by_fkey"
  FOREIGN KEY ("opened_by") REFERENCES "public"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "operational_sessions_closed_by_fkey"
  FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."progress_updates"
  ADD CONSTRAINT "progress_updates_permit_id_fkey"
  FOREIGN KEY ("permit_id") REFERENCES "public"."permit_planning"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "progress_updates_shift_id_fkey"
  FOREIGN KEY ("operational_shift_id") REFERENCES "public"."operational_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "progress_updates_session_id_fkey"
  FOREIGN KEY ("operational_session_id") REFERENCES "public"."operational_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "progress_updates_updated_by_fkey"
  FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "progress_updates_correction_of_id_fkey"
  FOREIGN KEY ("correction_of_id") REFERENCES "public"."progress_updates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "public"."progress_compliance"
  ADD CONSTRAINT "progress_compliance_permit_id_fkey"
  FOREIGN KEY ("permit_id") REFERENCES "public"."permit_planning"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "progress_compliance_shift_id_fkey"
  FOREIGN KEY ("operational_shift_id") REFERENCES "public"."operational_shifts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."notifications"
  ADD CONSTRAINT "notifications_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "notifications_permit_id_fkey"
  FOREIGN KEY ("permit_id") REFERENCES "public"."permit_planning"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "notifications_operational_shift_id_fkey"
  FOREIGN KEY ("operational_shift_id") REFERENCES "public"."operational_shifts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."permit_planning"
  ADD CONSTRAINT "permit_planning_current_operational_shift_id_fkey"
  FOREIGN KEY ("current_operational_shift_id") REFERENCES "public"."operational_shifts"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "permit_planning_current_operational_session_id_fkey"
  FOREIGN KEY ("current_operational_session_id") REFERENCES "public"."operational_sessions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

INSERT INTO "public"."operational_configuration" (
  "id", "day_shift_enabled", "night_shift_enabled", "reminder_lead_minutes"
) VALUES (1, false, false, 60)
ON CONFLICT ("id") DO NOTHING;

UPDATE "public"."permit_planning"
SET "lifecycle_verification_reason" = concat_ws(', ',
  "lifecycle_verification_reason",
  CASE
    WHEN "work_shift" IS NULL
      AND "lifecycle_status" IN ('APPROVED', 'ACTIVE', 'CLOSED', 'EXPIRED')
    THEN 'MISSING_WORK_SHIFT'
    ELSE NULL
  END
)
WHERE "work_shift" IS NULL
  AND "lifecycle_status" IN ('APPROVED', 'ACTIVE', 'CLOSED', 'EXPIRED')
  AND ("lifecycle_verification_reason" IS NULL OR position('MISSING_WORK_SHIFT' in "lifecycle_verification_reason") = 0);

UPDATE "public"."permit_planning"
SET "lifecycle_verification_required" = "lifecycle_verification_reason" IS NOT NULL;
