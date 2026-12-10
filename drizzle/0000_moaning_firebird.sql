CREATE TYPE "public"."audit_outcome" AS ENUM('accepted', 'conflict_won', 'conflict_lost_superseded');--> statement-breakpoint
CREATE TYPE "public"."entity_type" AS ENUM('customer', 'contact');--> statement-breakpoint
CREATE TYPE "public"."inbound_event_status" AS ENUM('received', 'processed', 'ignored_echo', 'ignored_stale', 'deferred', 'failed');--> statement-breakpoint
CREATE TYPE "public"."outbound_job_status" AS ENUM('pending', 'processing', 'retry_scheduled', 'completed', 'dead_letter');--> statement-breakpoint
CREATE TYPE "public"."outbound_operation" AS ENUM('create', 'update', 'convergence_writeback');--> statement-breakpoint
CREATE TYPE "public"."source_system" AS ENUM('salesforce', 'portal', 'sync_convergence');--> statement-breakpoint
CREATE TABLE "contacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_id" uuid NOT NULL,
	"full_name" text NOT NULL,
	"phone" text,
	"email" text,
	"city" text,
	"owner_id" text NOT NULL,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_contacts_full_name_non_empty" CHECK (length(trim("contacts"."full_name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "customers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"status" text NOT NULL,
	"owner_id" text NOT NULL,
	"is_deleted" boolean DEFAULT false NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "chk_customers_name_non_empty" CHECK (length(trim("customers"."name")) > 0)
);
--> statement-breakpoint
CREATE TABLE "sync_audit_logs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"entity_type" "entity_type" NOT NULL,
	"portal_id" uuid NOT NULL,
	"salesforce_id" text,
	"field_name" text NOT NULL,
	"old_value" jsonb,
	"new_value" jsonb,
	"outcome" "audit_outcome" NOT NULL,
	"actor" text NOT NULL,
	"source_system" "source_system" NOT NULL,
	"change_timestamp" timestamp with time zone NOT NULL,
	"event_id" text,
	"correlation_id" text,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_checkpoints" (
	"entity_type" "entity_type" PRIMARY KEY NOT NULL,
	"last_reconciled_modstamp" timestamp with time zone NOT NULL,
	"last_run_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_run_status" text NOT NULL,
	"records_scanned" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_id_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_type" "entity_type" NOT NULL,
	"portal_id" uuid NOT NULL,
	"salesforce_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_inbound_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_system" text DEFAULT 'salesforce' NOT NULL,
	"event_id" text NOT NULL,
	"entity_type" "entity_type" NOT NULL,
	"salesforce_id" text NOT NULL,
	"source_modstamp" timestamp with time zone NOT NULL,
	"modified_by_id" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" "inbound_event_status" NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"next_retry_at" timestamp with time zone,
	"error_message" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "sync_outbound_jobs" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"entity_type" "entity_type" NOT NULL,
	"portal_id" uuid NOT NULL,
	"salesforce_id" text,
	"operation" "outbound_operation" NOT NULL,
	"changed_fields" jsonb NOT NULL,
	"portal_seq" bigint NOT NULL,
	"correlation_id" text NOT NULL,
	"status" "outbound_job_status" DEFAULT 'pending' NOT NULL,
	"priority" smallint DEFAULT 10 NOT NULL,
	"attempt_count" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 12 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"locked_until" timestamp with time zone,
	"locked_by" text,
	"last_error_code" text,
	"last_error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_record_states" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"entity_type" "entity_type" NOT NULL,
	"portal_id" uuid NOT NULL,
	"salesforce_id" text,
	"field_states" jsonb NOT NULL,
	"last_sf_modstamp" timestamp with time zone,
	"last_portal_seq" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_mappings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"portal_user_id" text NOT NULL,
	"salesforce_user_id" text NOT NULL,
	"display_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_user_mappings_portal" UNIQUE("portal_user_id"),
	CONSTRAINT "uq_user_mappings_salesforce" UNIQUE("salesforce_user_id")
);
--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "fk_contacts_customer_id" FOREIGN KEY ("customer_id") REFERENCES "public"."customers"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_contacts_customer_id" ON "contacts" USING btree ("customer_id");--> statement-breakpoint
CREATE INDEX "idx_sync_audit_entity_time" ON "sync_audit_logs" USING btree ("entity_type","portal_id","change_timestamp" DESC,"id" DESC);--> statement-breakpoint
CREATE INDEX "idx_sync_audit_correlation" ON "sync_audit_logs" USING btree ("correlation_id") WHERE "sync_audit_logs"."correlation_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sync_id_mappings_portal" ON "sync_id_mappings" USING btree ("entity_type","portal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sync_id_mappings_salesforce" ON "sync_id_mappings" USING btree ("entity_type","salesforce_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sync_inbound_source_event" ON "sync_inbound_events" USING btree ("source_system","event_id");--> statement-breakpoint
CREATE INDEX "idx_sync_inbound_deferred" ON "sync_inbound_events" USING btree ("next_retry_at") WHERE "sync_inbound_events"."status" = 'deferred';--> statement-breakpoint
CREATE INDEX "idx_sync_outbound_claimable" ON "sync_outbound_jobs" USING btree ("priority","next_attempt_at","id") WHERE "sync_outbound_jobs"."status" IN ('pending', 'retry_scheduled');--> statement-breakpoint
CREATE INDEX "idx_sync_outbound_inflight_lease" ON "sync_outbound_jobs" USING btree ("locked_until") WHERE "sync_outbound_jobs"."status" = 'processing';--> statement-breakpoint
CREATE INDEX "idx_sync_outbound_active_record" ON "sync_outbound_jobs" USING btree ("entity_type","portal_id","portal_seq") WHERE "sync_outbound_jobs"."status" IN ('pending', 'processing', 'retry_scheduled');--> statement-breakpoint
CREATE INDEX "idx_sync_outbound_dead_letter" ON "sync_outbound_jobs" USING btree ("updated_at" DESC) WHERE "sync_outbound_jobs"."status" = 'dead_letter';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_sync_record_states_portal" ON "sync_record_states" USING btree ("entity_type","portal_id");--> statement-breakpoint
CREATE INDEX "idx_sync_record_states_sf" ON "sync_record_states" USING btree ("entity_type","salesforce_id") WHERE "sync_record_states"."salesforce_id" IS NOT NULL;