import { and, eq } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';
import { syncIdMappings, type SyncIdMappingRow } from '../db/schema/index';
import type { EntityType } from '../shared/schemas';

export class IdMappingModel {
  public async findByPortalId(
    executor: DbExecutor,
    entityType: EntityType,
    portalId: string,
  ): Promise<SyncIdMappingRow | null> {
    const [row] = await executor
      .select()
      .from(syncIdMappings)
      .where(and(eq(syncIdMappings.entityType, entityType), eq(syncIdMappings.portalId, portalId)))
      .limit(1);
    return row ?? null;
  }

  public async findBySalesforceId(
    executor: DbExecutor,
    entityType: EntityType,
    salesforceId: string,
  ): Promise<SyncIdMappingRow | null> {
    const [row] = await executor
      .select()
      .from(syncIdMappings)
      .where(
        and(
          eq(syncIdMappings.entityType, entityType),
          eq(syncIdMappings.salesforceId, salesforceId),
        ),
      )
      .limit(1);
    return row ?? null;
  }

  public async upsertMapping(
    executor: DbExecutor,
    entityType: EntityType,
    portalId: string,
    salesforceId: string,
  ): Promise<SyncIdMappingRow> {
    const [row] = await executor
      .insert(syncIdMappings)
      .values({
        entityType,
        portalId,
        salesforceId,
      })
      .onConflictDoUpdate({
        target: [syncIdMappings.entityType, syncIdMappings.portalId],
        set: {
          salesforceId,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row!;
  }
}
