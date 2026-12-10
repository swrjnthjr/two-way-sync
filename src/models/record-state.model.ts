import { and, eq, sql } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';
import {
  syncRecordStates,
  type FieldStatesMap,
  type SyncRecordStateRow,
} from '../db/schema/index';
import type { EntityType } from '../shared/schemas';

export interface UpsertRecordStateInput {
  entityType: EntityType;
  portalId: string;
  salesforceId: string | null;
  fieldStates: FieldStatesMap;
  lastSfModstamp: Date | null;
  lastPortalSeq: number;
}

export class RecordStateModel {
  public async findByPortalId(
    executor: DbExecutor,
    entityType: EntityType,
    portalId: string,
  ): Promise<SyncRecordStateRow | null> {
    const [row] = await executor
      .select()
      .from(syncRecordStates)
      .where(
        and(eq(syncRecordStates.entityType, entityType), eq(syncRecordStates.portalId, portalId)),
      )
      .limit(1);
    return row ?? null;
  }

  /**
   * Justified row-level lock (`SELECT ... FOR UPDATE`) to serialize concurrent
   * inbound webhooks and outbound Portal updates modifying the same record.
   */
  public async findForUpdate(
    executor: DbExecutor,
    entityType: EntityType,
    portalId: string,
  ): Promise<SyncRecordStateRow | null> {
    const result = await executor.execute(sql`
      SELECT
        id,
        entity_type AS "entityType",
        portal_id AS "portalId",
        salesforce_id AS "salesforceId",
        field_states AS "fieldStates",
        last_sf_modstamp AS "lastSfModstamp",
        last_portal_seq AS "lastPortalSeq",
        updated_at AS "updatedAt"
      FROM sync_record_states
      WHERE entity_type = ${entityType}::entity_type
        AND portal_id = ${portalId}::uuid
      FOR UPDATE
    `);

    const raw = result.rows[0] as Record<string, unknown> | undefined;
    if (!raw) {
      return null;
    }
    return {
      id: String(raw.id),
      entityType: raw.entityType as EntityType,
      portalId: String(raw.portalId),
      salesforceId: raw.salesforceId ? String(raw.salesforceId) : null,
      fieldStates: (raw.fieldStates ?? {}) as FieldStatesMap,
      lastSfModstamp: raw.lastSfModstamp ? new Date(String(raw.lastSfModstamp)) : null,
      lastPortalSeq: Number(raw.lastPortalSeq ?? 0),
      updatedAt: new Date(String(raw.updatedAt)),
    };
  }

  public async upsertRecordState(
    executor: DbExecutor,
    input: UpsertRecordStateInput,
  ): Promise<SyncRecordStateRow> {
    const [row] = await executor
      .insert(syncRecordStates)
      .values({
        entityType: input.entityType,
        portalId: input.portalId,
        salesforceId: input.salesforceId,
        fieldStates: input.fieldStates,
        lastSfModstamp: input.lastSfModstamp,
        lastPortalSeq: input.lastPortalSeq,
      })
      .onConflictDoUpdate({
        target: [syncRecordStates.entityType, syncRecordStates.portalId],
        set: {
          salesforceId: input.salesforceId,
          fieldStates: input.fieldStates,
          lastSfModstamp: input.lastSfModstamp,
          lastPortalSeq: input.lastPortalSeq,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row!;
  }
}
