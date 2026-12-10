import type { Logger } from '../config/logger';
import type { Database } from '../db/client';
import type { SyncOutboundJobRow } from '../db/schema/index';
import type {
  SalesforceClient,
  SalesforceContactPatch,
  SalesforceCustomerPatch,
} from '../integrations/salesforce/salesforce.types';
import type { IdMappingModel } from '../models/id-mapping.model';
import type { OutboundJobModel } from '../models/outbound-job.model';
import type { RecordStateModel } from '../models/record-state.model';
import type { UserMappingModel } from '../models/user-mapping.model';
import {
  PermanentValidationError,
  RateLimitError,
  TransientIntegrationError,
} from '../shared/errors';

export interface OutboundDispatchDeps {
  db: Database;
  logger: Logger;
  salesforceClient: SalesforceClient;
  idMappingModel: IdMappingModel;
  userMappingModel: UserMappingModel;
  recordStateModel: RecordStateModel;
  outboundJobModel: OutboundJobModel;
}

export class OutboundDispatchService {
  private readonly deps: OutboundDispatchDeps;

  constructor(deps: OutboundDispatchDeps) {
    this.deps = deps;
  }

  public async dispatchJob(job: SyncOutboundJobRow): Promise<void> {
    try {
      const salesforceId = await this.executeAgainstSalesforce(job);
      await this.deps.db.transaction(async (tx) => {
        if (salesforceId && !job.salesforceId) {
          await this.deps.idMappingModel.upsertMapping(
            tx,
            job.entityType,
            job.portalId,
            salesforceId,
          );
          const state = await this.deps.recordStateModel.findByPortalId(
            tx,
            job.entityType,
            job.portalId,
          );
          if (state) {
            await this.deps.recordStateModel.upsertRecordState(tx, {
              entityType: state.entityType,
              portalId: state.portalId,
              salesforceId,
              fieldStates: state.fieldStates,
              lastSfModstamp: state.lastSfModstamp,
              lastPortalSeq: state.lastPortalSeq,
            });
          }
        }
        await this.deps.outboundJobModel.markCompleted(tx, job.id, salesforceId);
      });
    } catch (error) {
      await this.handleFailure(job, error);
    }
  }

  private async executeAgainstSalesforce(job: SyncOutboundJobRow): Promise<string> {
    const existingMapping = await this.deps.idMappingModel.findByPortalId(
      this.deps.db,
      job.entityType,
      job.portalId,
    );
    const targetSfId = job.salesforceId ?? existingMapping?.salesforceId ?? null;

    const rawValues: Record<string, string | boolean | null> = {};
    for (const [key, entry] of Object.entries(job.changedFields)) {
      rawValues[key] = entry.value;
    }

    let sfOwnerId: string | undefined;
    if (typeof rawValues.ownerId === 'string') {
      const ownerMap = await this.deps.userMappingModel.findByPortalUserId(
        this.deps.db,
        rawValues.ownerId,
      );
      if (!ownerMap) {
        throw new PermanentValidationError(
          `Unmapped Portal ownerId '${rawValues.ownerId}'`,
          422,
        );
      }
      sfOwnerId = ownerMap.salesforceUserId;
    }

    if (job.entityType === 'customer') {
      if (!targetSfId) {
        const result = await this.deps.salesforceClient.createCustomer(
          {
            Name: String(rawValues.name ?? ''),
            Status: String(rawValues.status ?? 'Active'),
            OwnerId: sfOwnerId ?? '',
            ...(typeof rawValues.isDeleted === 'boolean'
              ? { IsDeleted: rawValues.isDeleted }
              : {}),
          },
          job.correlationId,
        );
        return result.salesforceId;
      }

      const patch: SalesforceCustomerPatch = {
        ...(typeof rawValues.name === 'string' ? { Name: rawValues.name } : {}),
        ...(typeof rawValues.status === 'string' ? { Status: rawValues.status } : {}),
        ...(sfOwnerId !== undefined ? { OwnerId: sfOwnerId } : {}),
        ...(typeof rawValues.isDeleted === 'boolean' ? { IsDeleted: rawValues.isDeleted } : {}),
      };
      const result = await this.deps.salesforceClient.updateCustomer(
        targetSfId,
        patch,
        job.correlationId,
      );
      return result.salesforceId;
    }

    let sfAccountId: string | undefined;
    if (typeof rawValues.customerId === 'string') {
      const parentMap = await this.deps.idMappingModel.findByPortalId(
        this.deps.db,
        'customer',
        rawValues.customerId,
      );
      if (!parentMap) {
        throw new TransientIntegrationError(
          `Parent Customer ${rawValues.customerId} not yet mapped in Salesforce`,
          503,
        );
      }
      sfAccountId = parentMap.salesforceId;
    }

    if (!targetSfId) {
      if (!sfAccountId) {
        throw new PermanentValidationError('Contact creation missing mapped AccountId', 422);
      }
      const result = await this.deps.salesforceClient.createContact(
        {
          AccountId: sfAccountId,
          FullName: String(rawValues.fullName ?? ''),
          ...(rawValues.phone !== undefined ? { Phone: rawValues.phone as string | null } : {}),
          ...(rawValues.email !== undefined ? { Email: rawValues.email as string | null } : {}),
          ...(rawValues.city !== undefined ? { City: rawValues.city as string | null } : {}),
          OwnerId: sfOwnerId ?? '',
          ...(typeof rawValues.isDeleted === 'boolean'
            ? { IsDeleted: rawValues.isDeleted }
            : {}),
        },
        job.correlationId,
      );
      return result.salesforceId;
    }

    const patch: SalesforceContactPatch = {
      ...(sfAccountId !== undefined ? { AccountId: sfAccountId } : {}),
      ...(typeof rawValues.fullName === 'string' ? { FullName: rawValues.fullName } : {}),
      ...(rawValues.phone !== undefined ? { Phone: rawValues.phone as string | null } : {}),
      ...(rawValues.email !== undefined ? { Email: rawValues.email as string | null } : {}),
      ...(rawValues.city !== undefined ? { City: rawValues.city as string | null } : {}),
      ...(sfOwnerId !== undefined ? { OwnerId: sfOwnerId } : {}),
      ...(typeof rawValues.isDeleted === 'boolean' ? { IsDeleted: rawValues.isDeleted } : {}),
    };
    const result = await this.deps.salesforceClient.updateContact(
      targetSfId,
      patch,
      job.correlationId,
    );
    return result.salesforceId;
  }

  private async handleFailure(job: SyncOutboundJobRow, error: unknown): Promise<void> {
    const nextAttempt = job.attemptCount + 1;
    const message = error instanceof Error ? error.message : 'Unknown outbound dispatch error';

    if (error instanceof PermanentValidationError || nextAttempt >= job.maxAttempts) {
      const code =
        error instanceof PermanentValidationError ? String(error.statusCode) : 'MAX_ATTEMPTS';
      this.deps.logger.error('Moving outbound job to dead_letter', {
        jobId: job.id,
        entityType: job.entityType,
        portalId: job.portalId,
        code,
        message,
      });
      await this.deps.outboundJobModel.markDeadLetter(
        this.deps.db,
        job.id,
        nextAttempt,
        code,
        message,
      );
      return;
    }

    const baseBackoffMs =
      error instanceof RateLimitError
        ? error.retryAfterMs
        : Math.min(60_000, 250 * 2 ** Math.min(nextAttempt, 8));
    const jitterMs = Math.floor(Math.random() * 200);
    const nextAttemptAt = new Date(Date.now() + baseBackoffMs + jitterMs);
    const code =
      error instanceof RateLimitError
        ? '429'
        : error instanceof TransientIntegrationError
          ? String(error.statusCode)
          : 'TRANSIENT_ERROR';

    this.deps.logger.warn('Scheduling outbound job retry', {
      jobId: job.id,
      attemptCount: nextAttempt,
      nextAttemptAt: nextAttemptAt.toISOString(),
      code,
      message,
    });

    await this.deps.outboundJobModel.scheduleRetry(
      this.deps.db,
      job.id,
      nextAttempt,
      nextAttemptAt,
      code,
      message,
    );
  }
}
