import { randomUUID } from 'node:crypto';
import type { Database } from '../db/client';
import type { ChangedFieldsMap, FieldStatesMap } from '../db/schema/index';
import type { AppendAuditEntryInput, AuditLogModel } from '../models/audit-log.model';
import type { IdMappingModel } from '../models/id-mapping.model';
import type { OutboundJobModel } from '../models/outbound-job.model';
import type { RecordStateModel } from '../models/record-state.model';
import type { UserMappingModel } from '../models/user-mapping.model';
import { ValidationError } from '../shared/errors';
import { normalizePortalEventFields, type PortalChangeEvent } from '../shared/schemas';
import type { ConflictResolutionService } from './conflict-resolution.service';
import type { FieldDiffService } from './field-diff.service';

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
  auditLogModel: AuditLogModel;
  fieldDiffService: FieldDiffService;
  conflictResolutionService: ConflictResolutionService;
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
      const prevState = await this.deps.recordStateModel.findForUpdate(
        tx,
        event.entityType,
        event.portalId,
      );

      if (prevState && event.portalSeq <= prevState.lastPortalSeq) {
        return {
          jobId: 0,
          correlationId,
          status: 'superseded_by_newer',
        };
      }

      const diffs = this.deps.fieldDiffService.diffFields(prevState?.fieldStates, normalized);
      const nextFieldStates: FieldStatesMap = { ...(prevState?.fieldStates ?? {}) };
      const changedFields: ChangedFieldsMap = {};
      const auditEntries: AppendAuditEntryInput[] = [];
      const sfId = existingMapping?.salesforceId ?? prevState?.salesforceId ?? null;
      const changeTs = new Date(event.changeTimestamp);

      for (const diff of diffs) {
        const existingEntry = prevState?.fieldStates[diff.field];
        const decision = this.deps.conflictResolutionService.resolveField(
          existingEntry,
          event.changeTimestamp,
          'portal',
        );

        if (decision.action === 'accept') {
          nextFieldStates[diff.field] = {
            value: diff.newValue,
            lastModifiedAt: event.changeTimestamp,
            sourceSystem: 'portal',
            actorId: event.actorId,
          };
          changedFields[diff.field] = {
            value: diff.newValue,
            modifiedAt: event.changeTimestamp,
            actorId: event.actorId,
          };
          auditEntries.push({
            entityType: event.entityType,
            portalId: event.portalId,
            salesforceId: sfId,
            fieldName: diff.field,
            oldValue: diff.oldValue,
            newValue: diff.newValue,
            outcome: decision.outcome,
            actor: event.actorId,
            sourceSystem: 'portal',
            changeTimestamp: changeTs,
            correlationId,
          });
        } else if (decision.action === 'keep_existing') {
          auditEntries.push({
            entityType: event.entityType,
            portalId: event.portalId,
            salesforceId: sfId,
            fieldName: diff.field,
            oldValue: diff.oldValue,
            newValue: diff.newValue,
            outcome: 'conflict_lost_superseded',
            actor: event.actorId,
            sourceSystem: 'portal',
            changeTimestamp: changeTs,
            correlationId,
          });
        }
      }

      await this.deps.auditLogModel.appendEntries(tx, auditEntries);

      await this.deps.recordStateModel.upsertRecordState(tx, {
        entityType: event.entityType,
        portalId: event.portalId,
        salesforceId: existingMapping?.salesforceId ?? prevState?.salesforceId ?? null,
        fieldStates: nextFieldStates,
        lastSfModstamp: prevState?.lastSfModstamp ?? null,
        lastPortalSeq: Math.max(prevState?.lastPortalSeq ?? 0, event.portalSeq),
      });

      if (Object.keys(changedFields).length === 0) {
        return {
          jobId: 0,
          correlationId,
          status: 'superseded_by_newer',
        };
      }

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
