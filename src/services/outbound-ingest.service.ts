import { randomUUID } from 'node:crypto';
import type { Database } from '../db/client';
import type { ChangedFieldsMap, FieldStatesMap } from '../db/schema/index';
import type { IdMappingModel } from '../models/id-mapping.model';
import type { OutboundJobModel } from '../models/outbound-job.model';
import type { RecordStateModel } from '../models/record-state.model';
import type { UserMappingModel } from '../models/user-mapping.model';
import { ValidationError } from '../shared/errors';
import { normalizePortalEventFields, type PortalChangeEvent } from '../shared/schemas';

export interface PortalIngestResult {
  jobId: number;
  correlationId: string;
  status: 'enqueued' | 'coalesced' | 'superseded_by_newer';
}

export interface OutboundIngestDeps {
  db: Database;
  idMappingModel: IdMappingModel;
  userMappingModel: UserMappingModel;
  recordStateModel: RecordStateModel;
  outboundJobModel: OutboundJobModel;
  maxAttempts: number;
}

export class OutboundIngestService {
  private readonly deps: OutboundIngestDeps;

  constructor(deps: OutboundIngestDeps) {
    this.deps = deps;
  }

  public async ingestPortalEvent(event: PortalChangeEvent): Promise<PortalIngestResult> {
    const normalized = normalizePortalEventFields(event);
    const correlationId = event.correlationId ?? `portal-${randomUUID()}`;

    if (event.operation === 'create') {
      if (event.entityType === 'customer') {
        if (!normalized.name || !normalized.status || !normalized.ownerId) {
          throw new ValidationError(
            'Customer creation requires name, status, and ownerId',
          );
        }
      } else if (!normalized.customerId || !normalized.fullName || !normalized.ownerId) {
        throw new ValidationError(
          'Contact creation requires customerId, fullName, and ownerId',
        );
      }
    }

    return this.deps.db.transaction(async (tx) => {
      if (typeof normalized.ownerId === 'string') {
        const userMap = await this.deps.userMappingModel.findByPortalUserId(
          tx,
          normalized.ownerId,
        );
        if (!userMap) {
          throw new ValidationError(
            `Unmapped Portal ownerId '${normalized.ownerId}' in user_mappings`,
          );
        }
      }

      const existingMapping = await this.deps.idMappingModel.findByPortalId(
        tx,
        event.entityType,
        event.portalId,
      );
      const prevState = await this.deps.recordStateModel.findByPortalId(
        tx,
        event.entityType,
        event.portalId,
      );

      const nextFieldStates: FieldStatesMap = { ...(prevState?.fieldStates ?? {}) };
      const changedFields: ChangedFieldsMap = {};

      for (const [field, value] of Object.entries(normalized)) {
        nextFieldStates[field] = {
          value,
          lastModifiedAt: event.changeTimestamp,
          sourceSystem: 'portal',
          actorId: event.actorId,
        };
        changedFields[field] = {
          value,
          modifiedAt: event.changeTimestamp,
          actorId: event.actorId,
        };
      }

      await this.deps.recordStateModel.upsertRecordState(tx, {
        entityType: event.entityType,
        portalId: event.portalId,
        salesforceId: existingMapping?.salesforceId ?? prevState?.salesforceId ?? null,
        fieldStates: nextFieldStates,
        lastSfModstamp: prevState?.lastSfModstamp ?? null,
        lastPortalSeq: Math.max(prevState?.lastPortalSeq ?? 0, event.portalSeq),
      });

      const operation = existingMapping ? 'update' : 'create';
      const { job, coalesced } = await this.deps.outboundJobModel.enqueueOrCoalesce(tx, {
        entityType: event.entityType,
        portalId: event.portalId,
        salesforceId: existingMapping?.salesforceId ?? null,
        operation,
        changedFields,
        portalSeq: event.portalSeq,
        correlationId,
        priority: 10,
        maxAttempts: this.deps.maxAttempts,
      });

      return {
        jobId: job.id,
        correlationId,
        status: coalesced ? 'coalesced' : 'enqueued',
      };
    });
  }
}
