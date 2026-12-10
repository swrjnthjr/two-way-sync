import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';
import {
  syncOutboundJobs,
  type ChangedFieldsMap,
  type SyncOutboundJobRow,
} from '../db/schema/index';
import type { EntityType } from '../shared/schemas';

export interface EnqueueOutboundJobInput {
  entityType: EntityType;
  portalId: string;
  salesforceId: string | null;
  operation: 'create' | 'update' | 'convergence_writeback';
  changedFields: ChangedFieldsMap;
  portalSeq: number;
  correlationId: string;
  priority?: number;
  maxAttempts?: number;
}

export class OutboundJobModel {
  public async enqueueOrCoalesce(
    executor: DbExecutor,
    input: EnqueueOutboundJobInput,
  ): Promise<{ job: SyncOutboundJobRow; coalesced: boolean }> {
    if (input.operation === 'update') {
      const [pending] = await executor
        .select()
        .from(syncOutboundJobs)
        .where(
          and(
            eq(syncOutboundJobs.entityType, input.entityType),
            eq(syncOutboundJobs.portalId, input.portalId),
            eq(syncOutboundJobs.operation, 'update'),
            inArray(syncOutboundJobs.status, ['pending', 'retry_scheduled']),
          ),
        )
        .orderBy(desc(syncOutboundJobs.id))
        .limit(1);

      if (pending) {
        const mergedFields: ChangedFieldsMap = {
          ...pending.changedFields,
          ...input.changedFields,
        };
        const [updated] = await executor
          .update(syncOutboundJobs)
          .set({
            changedFields: mergedFields,
            portalSeq: Math.max(pending.portalSeq, input.portalSeq),
            correlationId: input.correlationId,
            salesforceId: input.salesforceId ?? pending.salesforceId,
            updatedAt: new Date(),
          })
          .where(eq(syncOutboundJobs.id, pending.id))
          .returning();
        return { job: updated!, coalesced: true };
      }
    }

    const [created] = await executor
      .insert(syncOutboundJobs)
      .values({
        entityType: input.entityType,
        portalId: input.portalId,
        salesforceId: input.salesforceId,
        operation: input.operation,
        changedFields: input.changedFields,
        portalSeq: input.portalSeq,
        correlationId: input.correlationId,
        status: 'pending',
        priority: input.priority ?? 10,
        maxAttempts: input.maxAttempts ?? 12,
      })
      .returning();

    return { job: created!, coalesced: false };
  }

  /**
   * Justified raw SQL for PostgreSQL `FOR UPDATE SKIP LOCKED` atomic worker batch claiming
   * and expired-lease recovery without external queue infrastructure.
   */
  public async claimBatch(
    executor: DbExecutor,
    workerId: string,
    batchSize: number,
    leaseMs: number,
  ): Promise<SyncOutboundJobRow[]> {
    const result = await executor.execute(sql`
      WITH expired_reclaimed AS (
        UPDATE sync_outbound_jobs
        SET status = 'retry_scheduled',
            locked_until = NULL,
            locked_by = NULL,
            updated_at = NOW()
        WHERE status = 'processing'
          AND locked_until IS NOT NULL
          AND locked_until < NOW()
      ),
      candidates AS (
        SELECT id
        FROM sync_outbound_jobs
        WHERE status IN ('pending', 'retry_scheduled')
          AND next_attempt_at <= NOW()
        ORDER BY priority ASC, next_attempt_at ASC, id ASC
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE sync_outbound_jobs AS j
      SET status = 'processing',
          locked_until = NOW() + (${leaseMs} * INTERVAL '1 millisecond'),
          locked_by = ${workerId},
          updated_at = NOW()
      FROM candidates
      WHERE j.id = candidates.id
      RETURNING
        j.id AS "id",
        j.entity_type AS "entityType",
        j.portal_id AS "portalId",
        j.salesforce_id AS "salesforceId",
        j.operation AS "operation",
        j.changed_fields AS "changedFields",
        j.portal_seq AS "portalSeq",
        j.correlation_id AS "correlationId",
        j.status AS "status",
        j.priority AS "priority",
        j.attempt_count AS "attemptCount",
        j.max_attempts AS "maxAttempts",
        j.next_attempt_at AS "nextAttemptAt",
        j.locked_until AS "lockedUntil",
        j.locked_by AS "lockedBy",
        j.last_error_code AS "lastErrorCode",
        j.last_error_message AS "lastErrorMessage",
        j.created_at AS "createdAt",
        j.updated_at AS "updatedAt"
    `);

    return result.rows.map((raw) => {
      const r = raw as Record<string, unknown>;
      return {
        id: Number(r.id),
        entityType: r.entityType as EntityType,
        portalId: String(r.portalId),
        salesforceId: r.salesforceId ? String(r.salesforceId) : null,
        operation: r.operation as SyncOutboundJobRow['operation'],
        changedFields: (r.changedFields ?? {}) as ChangedFieldsMap,
        portalSeq: Number(r.portalSeq),
        correlationId: String(r.correlationId),
        status: r.status as SyncOutboundJobRow['status'],
        priority: Number(r.priority),
        attemptCount: Number(r.attemptCount),
        maxAttempts: Number(r.maxAttempts),
        nextAttemptAt: new Date(String(r.nextAttemptAt)),
        lockedUntil: r.lockedUntil ? new Date(String(r.lockedUntil)) : null,
        lockedBy: r.lockedBy ? String(r.lockedBy) : null,
        lastErrorCode: r.lastErrorCode ? String(r.lastErrorCode) : null,
        lastErrorMessage: r.lastErrorMessage ? String(r.lastErrorMessage) : null,
        createdAt: new Date(String(r.createdAt)),
        updatedAt: new Date(String(r.updatedAt)),
      };
    });
  }

  public async markCompleted(
    executor: DbExecutor,
    jobId: number,
    salesforceId?: string,
  ): Promise<void> {
    await executor
      .update(syncOutboundJobs)
      .set({
        status: 'completed',
        ...(salesforceId ? { salesforceId } : {}),
        lockedUntil: null,
        lockedBy: null,
        updatedAt: new Date(),
      })
      .where(eq(syncOutboundJobs.id, jobId));
  }

  public async scheduleRetry(
    executor: DbExecutor,
    jobId: number,
    attemptCount: number,
    nextAttemptAt: Date,
    errorCode: string,
    errorMessage: string,
  ): Promise<void> {
    await executor
      .update(syncOutboundJobs)
      .set({
        status: 'retry_scheduled',
        attemptCount,
        nextAttemptAt,
        lockedUntil: null,
        lockedBy: null,
        lastErrorCode: errorCode,
        lastErrorMessage: errorMessage.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(eq(syncOutboundJobs.id, jobId));
  }

  public async markDeadLetter(
    executor: DbExecutor,
    jobId: number,
    attemptCount: number,
    errorCode: string,
    errorMessage: string,
  ): Promise<void> {
    await executor
      .update(syncOutboundJobs)
      .set({
        status: 'dead_letter',
        attemptCount,
        lockedUntil: null,
        lockedBy: null,
        lastErrorCode: errorCode,
        lastErrorMessage: errorMessage.slice(0, 500),
        updatedAt: new Date(),
      })
      .where(eq(syncOutboundJobs.id, jobId));
  }

  public async listDeadLetters(executor: DbExecutor, limit: number): Promise<SyncOutboundJobRow[]> {
    return executor
      .select()
      .from(syncOutboundJobs)
      .where(eq(syncOutboundJobs.status, 'dead_letter'))
      .orderBy(desc(syncOutboundJobs.updatedAt))
      .limit(limit);
  }

  public async replayDeadLetter(executor: DbExecutor, jobId: number): Promise<SyncOutboundJobRow | null> {
    const [updated] = await executor
      .update(syncOutboundJobs)
      .set({
        status: 'pending',
        attemptCount: 0,
        nextAttemptAt: new Date(),
        lockedUntil: null,
        lockedBy: null,
        lastErrorCode: null,
        lastErrorMessage: null,
        updatedAt: new Date(),
      })
      .where(and(eq(syncOutboundJobs.id, jobId), eq(syncOutboundJobs.status, 'dead_letter')))
      .returning();
    return updated ?? null;
  }

  public async countByStatus(executor: DbExecutor): Promise<Record<string, number>> {
    const rows = await executor
      .select({
        status: syncOutboundJobs.status,
        count: sql<number>`count(*)::int`,
      })
      .from(syncOutboundJobs)
      .groupBy(syncOutboundJobs.status);

    const counts: Record<string, number> = {};
    for (const row of rows) {
      counts[row.status] = row.count;
    }
    return counts;
  }
}
