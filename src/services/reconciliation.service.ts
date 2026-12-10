import type { Logger } from '../config/logger';
import type { Database } from '../db/client';
import type { SalesforceClient } from '../integrations/salesforce/salesforce.types';
import type { CheckpointModel } from '../models/checkpoint.model';
import type { EntityType } from '../shared/schemas';
import type { InboundSyncService } from './inbound-sync.service';

export interface ReconciliationSummary {
  entityType: EntityType;
  status: 'ok' | 'degraded' | 'unsupported';
  recordsScanned: number;
  appliedCount: number;
}

export interface ReconciliationServiceDeps {
  db: Database;
  logger: Logger;
  salesforceClient: SalesforceClient;
  checkpointModel: CheckpointModel;
  inboundSyncService: InboundSyncService;
}

export class ReconciliationService {
  private readonly deps: ReconciliationServiceDeps;

  constructor(deps: ReconciliationServiceDeps) {
    this.deps = deps;
  }

  public async reconcileAll(sinceOverrideIso?: string): Promise<ReconciliationSummary[]> {
    // Reconcile customers first so Contact parent mappings exist before Contacts
    const customerSummary = await this.reconcileEntity('customer', sinceOverrideIso);
    const contactSummary = await this.reconcileEntity('contact', sinceOverrideIso);
    return [customerSummary, contactSummary];
  }

  public async reconcileEntity(
    entityType: EntityType,
    sinceOverrideIso?: string,
  ): Promise<ReconciliationSummary> {
    const existingCheckpoint = await this.deps.checkpointModel.getCheckpoint(
      this.deps.db,
      entityType,
    );
    const sinceIso =
      sinceOverrideIso ??
      existingCheckpoint?.lastReconciledModstamp.toISOString() ??
      new Date(Date.now() - 5 * 60_000).toISOString();

    let cursor: string | null = null;
    let recordsScanned = 0;
    let appliedCount = 0;
    let maxModstamp = new Date(sinceIso);

    try {
      while (true) {
        const page = await this.deps.salesforceClient.queryModifiedSince(
          entityType,
          sinceIso,
          cursor,
        );

        if (!page.supported) {
          this.deps.logger.warn('Salesforce modified-since reconciliation unsupported', {
            entityType,
          });
          await this.deps.checkpointModel.upsertCheckpoint(this.deps.db, {
            entityType,
            lastReconciledModstamp: maxModstamp,
            lastRunStatus: 'unsupported',
            recordsScanned,
          });
          return {
            entityType,
            status: 'unsupported',
            recordsScanned,
            appliedCount,
          };
        }

        for (const rec of page.records) {
          recordsScanned += 1;
          const recMod = new Date(rec.SystemModstamp);
          if (recMod > maxModstamp) {
            maxModstamp = recMod;
          }

          const result = await this.deps.inboundSyncService.processWebhook({
            eventId: `reconcile-${entityType}-${rec.Id}-${rec.SystemModstamp}`,
            entityType,
            salesforceId: rec.Id,
            systemModstamp: rec.SystemModstamp,
            lastModifiedById: rec.LastModifiedById,
            operation: rec.IsDeleted ? 'delete' : 'update',
            record: rec as unknown as Record<string, unknown>,
          });
          if (result.status === 'processed') {
            appliedCount += 1;
          }
        }

        if (!page.hasMore || !page.nextCursor) {
          break;
        }
        cursor = page.nextCursor;
      }

      await this.deps.checkpointModel.upsertCheckpoint(this.deps.db, {
        entityType,
        lastReconciledModstamp: maxModstamp,
        lastRunStatus: 'ok',
        recordsScanned,
      });

      return {
        entityType,
        status: 'ok',
        recordsScanned,
        appliedCount,
      };
    } catch (error) {
      this.deps.logger.warn('Reconciliation pass degraded', {
        entityType,
        message: error instanceof Error ? error.message : 'Unknown error',
      });
      await this.deps.checkpointModel.upsertCheckpoint(this.deps.db, {
        entityType,
        lastReconciledModstamp: maxModstamp,
        lastRunStatus: 'degraded',
        recordsScanned,
      });
      return {
        entityType,
        status: 'degraded',
        recordsScanned,
        appliedCount,
      };
    }
  }
}
