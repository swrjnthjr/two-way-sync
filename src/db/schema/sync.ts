import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  index,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  auditOutcomeEnum,
  entityTypeEnum,
  inboundEventStatusEnum,
  outboundJobStatusEnum,
  outboundOperationEnum,
  sourceSystemEnum,
} from './enums';

export interface FieldStateEntry {
  value: string | boolean | null;
  lastModifiedAt: string;
  sourceSystem: 'salesforce' | 'portal' | 'sync_convergence';
  actorId: string;
}

export type FieldStatesMap = Record<string, FieldStateEntry>;

export interface ChangedFieldPayload {
  value: string | boolean | null;
  modifiedAt: string;
  actorId: string;
}

export type ChangedFieldsMap = Record<string, ChangedFieldPayload>;

export const userMappings = pgTable('user_mappings', {
  id: uuid('id').defaultRandom().primaryKey(),
  portalUserId: text('portal_user_id').notNull().unique('uq_user_mappings_portal'),
  salesforceUserId: text('salesforce_user_id').notNull().unique('uq_user_mappings_salesforce'),
  displayName: text('display_name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const syncIdMappings = pgTable(
  'sync_id_mappings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    entityType: entityTypeEnum('entity_type').notNull(),
    portalId: uuid('portal_id').notNull(),
    salesforceId: text('salesforce_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_sync_id_mappings_portal').on(table.entityType, table.portalId),
    uniqueIndex('uq_sync_id_mappings_salesforce').on(table.entityType, table.salesforceId),
  ],
);

export const syncRecordStates = pgTable(
  'sync_record_states',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    entityType: entityTypeEnum('entity_type').notNull(),
    portalId: uuid('portal_id').notNull(),
    salesforceId: text('salesforce_id'),
    fieldStates: jsonb('field_states').$type<FieldStatesMap>().notNull(),
    lastSfModstamp: timestamp('last_sf_modstamp', { withTimezone: true }),
    lastPortalSeq: bigint('last_portal_seq', { mode: 'number' }).notNull().default(0),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('uq_sync_record_states_portal').on(table.entityType, table.portalId),
    index('idx_sync_record_states_sf')
      .on(table.entityType, table.salesforceId)
      .where(sql`${table.salesforceId} IS NOT NULL`),
  ],
);

export const syncInboundEvents = pgTable(
  'sync_inbound_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    sourceSystem: text('source_system').notNull().default('salesforce'),
    eventId: text('event_id').notNull(),
    entityType: entityTypeEnum('entity_type').notNull(),
    salesforceId: text('salesforce_id').notNull(),
    sourceModstamp: timestamp('source_modstamp', { withTimezone: true }).notNull(),
    modifiedById: text('modified_by_id').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: inboundEventStatusEnum('status').notNull(),
    attemptCount: integer('attempt_count').notNull().default(0),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }),
    errorMessage: text('error_message'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp('processed_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('uq_sync_inbound_source_event').on(table.sourceSystem, table.eventId),
    index('idx_sync_inbound_deferred')
      .on(table.nextRetryAt)
      .where(sql`${table.status} = 'deferred'`),
  ],
);

export const syncOutboundJobs = pgTable(
  'sync_outbound_jobs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    entityType: entityTypeEnum('entity_type').notNull(),
    portalId: uuid('portal_id').notNull(),
    salesforceId: text('salesforce_id'),
    operation: outboundOperationEnum('operation').notNull(),
    changedFields: jsonb('changed_fields').$type<ChangedFieldsMap>().notNull(),
    portalSeq: bigint('portal_seq', { mode: 'number' }).notNull(),
    correlationId: text('correlation_id').notNull(),
    status: outboundJobStatusEnum('status').notNull().default('pending'),
    priority: smallint('priority').notNull().default(10),
    attemptCount: integer('attempt_count').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(12),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    lockedBy: text('locked_by'),
    lastErrorCode: text('last_error_code'),
    lastErrorMessage: text('last_error_message'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_sync_outbound_claimable')
      .on(table.priority, table.nextAttemptAt, table.id)
      .where(sql`${table.status} IN ('pending', 'retry_scheduled')`),
    index('idx_sync_outbound_inflight_lease')
      .on(table.lockedUntil)
      .where(sql`${table.status} = 'processing'`),
    index('idx_sync_outbound_active_record')
      .on(table.entityType, table.portalId, table.portalSeq)
      .where(sql`${table.status} IN ('pending', 'processing', 'retry_scheduled')`),
    index('idx_sync_outbound_dead_letter')
      .on(sql`${table.updatedAt} DESC`)
      .where(sql`${table.status} = 'dead_letter'`),
  ],
);

export const syncAuditLogs = pgTable(
  'sync_audit_logs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    entityType: entityTypeEnum('entity_type').notNull(),
    portalId: uuid('portal_id').notNull(),
    salesforceId: text('salesforce_id'),
    fieldName: text('field_name').notNull(),
    oldValue: jsonb('old_value').$type<string | boolean | null>(),
    newValue: jsonb('new_value').$type<string | boolean | null>(),
    outcome: auditOutcomeEnum('outcome').notNull(),
    actor: text('actor').notNull(),
    sourceSystem: sourceSystemEnum('source_system').notNull(),
    changeTimestamp: timestamp('change_timestamp', { withTimezone: true }).notNull(),
    eventId: text('event_id'),
    correlationId: text('correlation_id'),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_sync_audit_entity_time').on(
      table.entityType,
      table.portalId,
      sql`${table.changeTimestamp} DESC`,
      sql`${table.id} DESC`,
    ),
    index('idx_sync_audit_correlation')
      .on(table.correlationId)
      .where(sql`${table.correlationId} IS NOT NULL`),
  ],
);

export const syncCheckpoints = pgTable('sync_checkpoints', {
  entityType: entityTypeEnum('entity_type').primaryKey(),
  lastReconciledModstamp: timestamp('last_reconciled_modstamp', { withTimezone: true }).notNull(),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }).notNull().defaultNow(),
  lastRunStatus: text('last_run_status').notNull(),
  recordsScanned: integer('records_scanned').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type UserMappingRow = typeof userMappings.$inferSelect;
export type SyncIdMappingRow = typeof syncIdMappings.$inferSelect;
export type SyncRecordStateRow = typeof syncRecordStates.$inferSelect;
export type SyncInboundEventRow = typeof syncInboundEvents.$inferSelect;
export type SyncOutboundJobRow = typeof syncOutboundJobs.$inferSelect;
export type SyncAuditLogRow = typeof syncAuditLogs.$inferSelect;
export type SyncCheckpointRow = typeof syncCheckpoints.$inferSelect;
