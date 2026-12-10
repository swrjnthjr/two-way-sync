import { and, asc, eq, lte, sql } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';
import {
  syncInboundEvents,
  type SyncInboundEventRow,
} from '../db/schema/index';
import type { EntityType, SalesforceWebhookPayload } from '../shared/schemas';

export class InboundEventModel {
  public async tryRecordEvent(
    executor: DbExecutor,
    payload: SalesforceWebhookPayload,
    initialStatus: SyncInboundEventRow['status'] = 'received',
  ): Promise<{ inserted: boolean; row: SyncInboundEventRow }> {
    const [inserted] = await executor
      .insert(syncInboundEvents)
      .values({
        sourceSystem: 'salesforce',
        eventId: payload.eventId,
        entityType: payload.entityType,
        salesforceId: payload.salesforceId,
        sourceModstamp: new Date(payload.systemModstamp),
        modifiedById: payload.lastModifiedById,
        payload: payload as unknown as Record<string, unknown>,
        status: initialStatus,
      })
      .onConflictDoNothing({
        target: [syncInboundEvents.sourceSystem, syncInboundEvents.eventId],
      })
      .returning();

    if (inserted) {
      return { inserted: true, row: inserted };
    }

    const [existing] = await executor
      .select()
      .from(syncInboundEvents)
      .where(
        and(
          eq(syncInboundEvents.sourceSystem, 'salesforce'),
          eq(syncInboundEvents.eventId, payload.eventId),
        ),
      )
      .limit(1);

    return { inserted: false, row: existing! };
  }

  public async markStatus(
    executor: DbExecutor,
    eventId: string,
    status: SyncInboundEventRow['status'],
    errorMessage: string | null = null,
  ): Promise<void> {
    await executor
      .update(syncInboundEvents)
      .set({
        status,
        errorMessage,
        processedAt: status === 'deferred' ? null : new Date(),
      })
      .where(
        and(
          eq(syncInboundEvents.sourceSystem, 'salesforce'),
          eq(syncInboundEvents.eventId, eventId),
        ),
      );
  }

  public async scheduleDeferredRetry(
    executor: DbExecutor,
    eventId: string,
    attemptCount: number,
    nextRetryAt: Date,
    reason: string,
  ): Promise<void> {
    await executor
      .update(syncInboundEvents)
      .set({
        status: 'deferred',
        attemptCount,
        nextRetryAt,
        errorMessage: reason.slice(0, 500),
      })
      .where(
        and(
          eq(syncInboundEvents.sourceSystem, 'salesforce'),
          eq(syncInboundEvents.eventId, eventId),
        ),
      );
  }

  public async markDeferredFailed(
    executor: DbExecutor,
    eventId: string,
    attemptCount: number,
    reason: string,
  ): Promise<void> {
    await executor
      .update(syncInboundEvents)
      .set({
        status: 'failed',
        attemptCount,
        nextRetryAt: null,
        errorMessage: reason.slice(0, 500),
        processedAt: new Date(),
      })
      .where(
        and(
          eq(syncInboundEvents.sourceSystem, 'salesforce'),
          eq(syncInboundEvents.eventId, eventId),
        ),
      );
  }

  public async claimDeferredEvents(
    executor: DbExecutor,
    limit: number,
  ): Promise<SyncInboundEventRow[]> {
    return executor
      .select()
      .from(syncInboundEvents)
      .where(
        and(
          eq(syncInboundEvents.status, 'deferred'),
          lte(syncInboundEvents.nextRetryAt, new Date()),
        ),
      )
      .orderBy(asc(syncInboundEvents.nextRetryAt))
      .limit(limit);
  }

  public async countByEntityAndStatus(
    executor: DbExecutor,
    entityType?: EntityType,
  ): Promise<Record<string, number>> {
    const query = entityType
      ? executor
          .select({
            status: syncInboundEvents.status,
            count: sql<number>`count(*)::int`,
          })
          .from(syncInboundEvents)
          .where(eq(syncInboundEvents.entityType, entityType))
          .groupBy(syncInboundEvents.status)
      : executor
          .select({
            status: syncInboundEvents.status,
            count: sql<number>`count(*)::int`,
          })
          .from(syncInboundEvents)
          .groupBy(syncInboundEvents.status);

    const rows = await query;
    const out: Record<string, number> = {};
    for (const r of rows) {
      out[r.status] = r.count;
    }
    return out;
  }
}
