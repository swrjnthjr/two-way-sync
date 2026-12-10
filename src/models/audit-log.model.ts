import { and, desc, eq } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';
import { syncAuditLogs, type SyncAuditLogRow } from '../db/schema/index';
import type { EntityType, TrackedFieldValue } from '../shared/schemas';

export interface AppendAuditEntryInput {
  entityType: EntityType;
  portalId: string;
  salesforceId: string | null;
  fieldName: string;
  oldValue: TrackedFieldValue;
  newValue: TrackedFieldValue;
  outcome: 'accepted' | 'conflict_won' | 'conflict_lost_superseded';
  actor: string;
  sourceSystem: 'salesforce' | 'portal' | 'sync_convergence';
  changeTimestamp: Date;
  eventId?: string | null;
  correlationId?: string | null;
}

export class AuditLogModel {
  public async appendEntries(
    executor: DbExecutor,
    entries: AppendAuditEntryInput[],
  ): Promise<void> {
    if (entries.length === 0) {
      return;
    }

    await executor.insert(syncAuditLogs).values(
      entries.map((e) => ({
        entityType: e.entityType,
        portalId: e.portalId,
        salesforceId: e.salesforceId,
        fieldName: e.fieldName,
        oldValue: e.oldValue,
        newValue: e.newValue,
        outcome: e.outcome,
        actor: e.actor,
        sourceSystem: e.sourceSystem,
        changeTimestamp: e.changeTimestamp,
        eventId: e.eventId ?? null,
        correlationId: e.correlationId ?? null,
      })),
    );
  }

  public async findByEntity(
    executor: DbExecutor,
    entityType: EntityType,
    portalId: string,
    limit = 50,
  ): Promise<SyncAuditLogRow[]> {
    return executor
      .select()
      .from(syncAuditLogs)
      .where(
        and(eq(syncAuditLogs.entityType, entityType), eq(syncAuditLogs.portalId, portalId)),
      )
      .orderBy(desc(syncAuditLogs.changeTimestamp), desc(syncAuditLogs.id))
      .limit(limit);
  }
}
