BEGIN;

CREATE TABLE "public"."operational_configuration_audit" (
    "id" SERIAL NOT NULL,
    "actor_id" INTEGER NOT NULL,
    "changed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "previous" JSONB NOT NULL,
    "updated" JSONB NOT NULL,
    CONSTRAINT "operational_configuration_audit_pkey" PRIMARY KEY ("id")
);

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        REVOKE ALL ON TABLE "public"."operational_configuration_audit" FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        REVOKE ALL ON TABLE "public"."operational_configuration_audit" FROM authenticated;
    END IF;
END $$;

COMMIT;
