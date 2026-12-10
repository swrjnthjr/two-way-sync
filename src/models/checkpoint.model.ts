import { eq } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';
import { syncCheckpoints, type SyncCheckpointRow } from '../db/schema/index';
import type { EntityType } from '../shared/schemas';

export class CheckpointModel {
  public async getCheckpoint(
    executor: DbExecutor,
    entityType: EntityType,
  ): Promise<SyncCheckpointRow | null> {
    const [row] = await executor
      .select()
      .from(syncCheckpoints)
      .where(eq(syncCheckpoints.entityType, entityType))
      .limit(1);
    return row ?? null;
  }

  public async listCheckpoints(executor: DbExecutor): Promise<SyncCheckpointRow[]> {
    return executor.select().from(syncCheckpoints);
  }

  public async upsertCheckpoint(
    executor: DbExecutor,
    input: {
      entityType: EntityType;
      lastReconciledModstamp: Date;
      lastRunStatus: 'ok' | 'degraded' | 'unsupported';
      recordsScanned: number;
    },
  ): Promise<void> {
    await executor
      .insert(syncCheckpoints)
      .values({
        entityType: input.entityType,
        lastReconciledModstamp: input.lastReconciledModstamp,
        lastRunAt: new Date(),
        lastRunStatus: input.lastRunStatus,
        recordsScanned: input.recordsScanned,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: syncCheckpoints.entityType,
        set: {
          lastReconciledModstamp: input.lastReconciledModstamp,
          lastRunAt: new Date(),
          lastRunStatus: input.lastRunStatus,
          recordsScanned: input.recordsScanned,
          updatedAt: new Date(),
        },
      });
  }
}
