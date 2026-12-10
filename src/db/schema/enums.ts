import { pgEnum } from 'drizzle-orm/pg-core';

export const entityTypeEnum = pgEnum('entity_type', ['customer', 'contact']);

export const sourceSystemEnum = pgEnum('source_system', [
  'salesforce',
  'portal',
  'sync_convergence',
]);

export const inboundEventStatusEnum = pgEnum('inbound_event_status', [
  'received',
  'processed',
  'ignored_echo',
  'ignored_stale',
  'deferred',
  'failed',
]);

export const outboundJobStatusEnum = pgEnum('outbound_job_status', [
  'pending',
  'processing',
  'retry_scheduled',
  'completed',
  'dead_letter',
]);

export const outboundOperationEnum = pgEnum('outbound_operation', [
  'create',
  'update',
  'convergence_writeback',
]);

export const auditOutcomeEnum = pgEnum('audit_outcome', [
  'accepted',
  'conflict_won',
  'conflict_lost_superseded',
]);
