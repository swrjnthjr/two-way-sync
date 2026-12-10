import { randomUUID } from 'node:crypto';
import type { Logger } from '../config/logger';
import type { Database, DbExecutor } from '../db/client';
import type { ChangedFieldsMap, FieldStatesMap } from '../db/schema/index';
import type { AuditLogModel, AppendAuditEntryInput } from '../models/audit-log.model';
import type { IdMappingModel } from '../models/id-mapping.model';
import type { InboundEventModel } from '../models/inbound-event.model';
import type { OutboundJobModel } from '../models/outbound-job.model';
import type { PortalModel } from '../models/portal.model';
import type { RecordStateModel } from '../models/record-state.model';
import type { UserMappingModel } from '../models/user-mapping.model';
import { ValidationError } from '../shared/errors';
import {
  normalizeSalesforceRecordFields,
  type NormalizedFieldsMap,
  type SalesforceWebhookPayload,
} from '../shared/schemas';
import type { ConflictResolutionService } from './conflict-resolution.service';
import type { FieldDiffService } from './field-diff.service';

export interface InboundProcessResult {
  status: 'processed' | 'duplicate' | 'ignored_echo' | 'ignored_stale' | 'deferred';
  eventId: string;
  portalId: string | null;
}

export interface EvaluateInboundFieldsInput {
  diffService: FieldDiffService;
  conflictService: ConflictResolutionService;
  existingFieldStates: FieldStatesMap | undefined;
  incomingFields: NormalizedFieldsMap;
  incomingModstamp: string;
  lastModifiedById: string;
  integrationUserId: string;
}

export interface EvaluatedAuditField {
  fieldName: string;
  oldValue: NormalizedFieldsMap[string];
  newValue: NormalizedFieldsMap[string];
  outcome: 'accepted' | 'conflict_won' | 'conflict_lost_superseded';
}

export interface EvaluateInboundFieldsResult {
  outcome: 'processed' | 'ignored_echo' | 'ignored_stale';
  acceptedFields: NormalizedFieldsMap;
  convergenceFields: ChangedFieldsMap;
  nextFieldStates: FieldStatesMap;
  auditFields: EvaluatedAuditField[];
}

export function evaluateInboundFields(input: EvaluateInboundFieldsInput): EvaluateInboundFieldsResult {
  const diffs = input.diffService.diffFields(input.existingFieldStates, input.incomingFields);
  const isIntegrationActor = input.lastModifiedById === input.integrationUserId;

  if (isIntegrationActor && diffs.length === 0) {
    return {
      outcome: 'ignored_echo',
      acceptedFields: {},
      convergenceFields: {},
      nextFieldStates: { ...(input.existingFieldStates ?? {}) },
      auditFields: [],
    };
  }

  const nextFieldStates: FieldStatesMap = { ...(input.existingFieldStates ?? {}) };
  const acceptedFields: NormalizedFieldsMap = {};
  const convergenceFields: ChangedFieldsMap = {};
  const auditFields: EvaluatedAuditField[] = [];
  let staleCount = 0;

  for (const diff of diffs) {
    const existingEntry = input.existingFieldStates?.[diff.field];
    const decision = input.conflictService.resolveField(
      existingEntry,
      input.incomingModstamp,
      'salesforce',
    );

    if (decision.action === 'accept') {
      acceptedFields[diff.field] = diff.newValue;
      nextFieldStates[diff.field] = {
        value: diff.newValue,
        lastModifiedAt: input.incomingModstamp,
        sourceSystem: 'salesforce',
        actorId: input.lastModifiedById,
      };
      auditFields.push({
        fieldName: diff.field,
        oldValue: diff.oldValue,
        newValue: diff.newValue,
        outcome: decision.outcome,
      });
    } else if (decision.action === 'ignore_stale') {
      staleCount += 1;
    } else if (
      decision.action === 'keep_existing' &&
      decision.needsConvergenceWriteback &&
      existingEntry
    ) {
      convergenceFields[diff.field] = {
        value: existingEntry.value,
        modifiedAt: existingEntry.lastModifiedAt,
        actorId: existingEntry.actorId,
      };
      auditFields.push({
        fieldName: diff.field,
        oldValue: diff.oldValue,
        newValue: diff.newValue,
        outcome: 'conflict_lost_superseded',
      });
    }
  }

  if (
    Object.keys(acceptedFields).length === 0 &&
    Object.keys(convergenceFields).length === 0
  ) {
    return {
      outcome: isIntegrationActor && staleCount === 0 ? 'ignored_echo' : 'ignored_stale',
      acceptedFields,
      convergenceFields,
      nextFieldStates,
      auditFields: [],
    };
  }

  return {
    outcome: 'processed',
    acceptedFields,
    convergenceFields,
    nextFieldStates,
    auditFields,
  };
}

export interface InboundSyncDeps {
  db: Database;
  logger: Logger;
  portalModel: PortalModel;
  idMappingModel: IdMappingModel;
  userMappingModel: UserMappingModel;
  recordStateModel: RecordStateModel;
  inboundEventModel: InboundEventModel;
  outboundJobModel: OutboundJobModel;
  auditLogModel: AuditLogModel;
  fieldDiffService: FieldDiffService;
  conflictResolutionService: ConflictResolutionService;
  integrationUserId: string;
  maxOutboundAttempts: number;
  deferredRetryDelayMs?: number;
}

export class InboundSyncService {
  private readonly deps: InboundSyncDeps;

  constructor(deps: InboundSyncDeps) {
    this.deps = deps;
  }

  public async processWebhook(payload: SalesforceWebhookPayload): Promise<InboundProcessResult> {
    const normalized = normalizeSalesforceRecordFields(
      payload.entityType,
      payload.operation,
      payload.record,
    );

    return this.deps.db.transaction(async (tx) => {
      const recorded = await this.deps.inboundEventModel.tryRecordEvent(tx, payload, 'received');
      if (!recorded.inserted) {
        const existingMapping = await this.deps.idMappingModel.findBySalesforceId(
          tx,
          payload.entityType,
          payload.salesforceId,
        );
        return {
          status: 'duplicate',
          eventId: payload.eventId,
          portalId: existingMapping?.portalId ?? null,
        };
      }

      const result = await this.applyNormalizedChange(tx, payload, normalized);
      if (result.status === 'deferred') {
        await this.deps.inboundEventModel.scheduleDeferredRetry(
          tx,
          payload.eventId,
          0,
          new Date(Date.now() + (this.deps.deferredRetryDelayMs ?? 150)),
          'Waiting for parent Customer synchronization',
        );
      } else {
        await this.deps.inboundEventModel.markStatus(tx, payload.eventId, result.status);
      }

      return result;
    });
  }

  public async retryDeferredEvent(
    payload: SalesforceWebhookPayload,
    currentAttemptCount: number,
    maxAttempts: number,
    retryDelayMs: number,
  ): Promise<InboundProcessResult> {
    const normalized = normalizeSalesforceRecordFields(
      payload.entityType,
      payload.operation,
      payload.record,
    );

    return this.deps.db.transaction(async (tx) => {
      const result = await this.applyNormalizedChange(tx, payload, normalized);
      if (result.status === 'deferred') {
        const nextAttempt = currentAttemptCount + 1;
        if (nextAttempt >= maxAttempts) {
          await this.deps.inboundEventModel.markDeferredFailed(
            tx,
            payload.eventId,
            nextAttempt,
            `Parent Customer not mapped after ${maxAttempts} retries`,
          );
        } else {
          await this.deps.inboundEventModel.scheduleDeferredRetry(
            tx,
            payload.eventId,
            nextAttempt,
            new Date(Date.now() + retryDelayMs),
            'Waiting for parent Customer synchronization',
          );
        }
      } else {
        await this.deps.inboundEventModel.markStatus(tx, payload.eventId, result.status);
      }
      return result;
    });
  }

  protected async applyNormalizedChange(
    tx: DbExecutor,
    payload: SalesforceWebhookPayload,
    normalized: NormalizedFieldsMap,
  ): Promise<{
    status: 'processed' | 'ignored_echo' | 'ignored_stale' | 'deferred';
    eventId: string;
    portalId: string | null;
  }> {
    const existingMapping = await this.deps.idMappingModel.findBySalesforceId(
      tx,
      payload.entityType,
      payload.salesforceId,
    );

    if (!existingMapping && payload.lastModifiedById === this.deps.integrationUserId) {
      return {
        status: 'ignored_echo',
        eventId: payload.eventId,
        portalId: null,
      };
    }

    const portalId = existingMapping?.portalId ?? randomUUID();

    const mappedFields = { ...normalized };
    if (typeof mappedFields.ownerId === 'string') {
      const userMap = await this.deps.userMappingModel.findBySalesforceUserId(
        tx,
        mappedFields.ownerId,
      );
      if (!userMap) {
        throw new ValidationError(
          `Unmapped Salesforce ownerId '${mappedFields.ownerId}' in user_mappings`,
        );
      }
      mappedFields.ownerId = userMap.portalUserId;
    }

    if (payload.entityType === 'contact' && typeof mappedFields.customerId === 'string') {
      const parentMapping = await this.deps.idMappingModel.findBySalesforceId(
        tx,
        'customer',
        mappedFields.customerId,
      );
      if (!parentMapping) {
        this.deps.logger.warn('Deferred Contact webhook missing parent Customer mapping', {
          eventId: payload.eventId,
          salesforceCustomerId: mappedFields.customerId,
        });
        return {
          status: 'deferred',
          eventId: payload.eventId,
          portalId: existingMapping?.portalId ?? null,
        };
      }
      mappedFields.customerId = parentMapping.portalId;
    }

    const prevState = existingMapping
      ? await this.deps.recordStateModel.findForUpdate(tx, payload.entityType, portalId)
      : null;

    const evaluation = evaluateInboundFields({
      diffService: this.deps.fieldDiffService,
      conflictService: this.deps.conflictResolutionService,
      existingFieldStates: prevState?.fieldStates,
      incomingFields: mappedFields,
      incomingModstamp: payload.systemModstamp,
      lastModifiedById: payload.lastModifiedById,
      integrationUserId: this.deps.integrationUserId,
    });

    if (evaluation.outcome !== 'processed') {
      return {
        status: evaluation.outcome,
        eventId: payload.eventId,
        portalId: existingMapping?.portalId ?? null,
      };
    }

    const modstampDate = new Date(payload.systemModstamp);
    const { acceptedFields, convergenceFields, nextFieldStates } = evaluation;
    const hasAcceptedChanges = Object.keys(acceptedFields).length > 0;

    if (hasAcceptedChanges || !existingMapping) {
      if (payload.entityType === 'customer') {
        const current = existingMapping
          ? await this.deps.portalModel.findCustomerById(tx, portalId)
          : null;
        const name = String(acceptedFields.name ?? current?.name ?? mappedFields.name ?? '');
        const status = String(acceptedFields.status ?? current?.status ?? mappedFields.status ?? '');
        const ownerId = String(
          acceptedFields.ownerId ?? current?.ownerId ?? mappedFields.ownerId ?? '',
        );
        const isDeleted = Boolean(
          acceptedFields.isDeleted ?? current?.isDeleted ?? mappedFields.isDeleted ?? false,
        );

        if (!name.trim() || !status.trim() || !ownerId.trim()) {
          throw new ValidationError('Missing required Customer fields (name, status, ownerId)');
        }

        await this.deps.portalModel.upsertCustomer(tx, {
          id: portalId,
          name,
          status,
          ownerId,
          isDeleted,
          updatedAt: modstampDate,
        });
      } else {
        const current = existingMapping
          ? await this.deps.portalModel.findContactById(tx, portalId)
          : null;
        const customerId = String(
          acceptedFields.customerId ?? current?.customerId ?? mappedFields.customerId ?? '',
        );
        const fullName = String(
          acceptedFields.fullName ?? current?.fullName ?? mappedFields.fullName ?? '',
        );
        const ownerId = String(
          acceptedFields.ownerId ?? current?.ownerId ?? mappedFields.ownerId ?? '',
        );
        const phone =
          acceptedFields.phone !== undefined
            ? (acceptedFields.phone as string | null)
            : (current?.phone ?? null);
        const email =
          acceptedFields.email !== undefined
            ? (acceptedFields.email as string | null)
            : (current?.email ?? null);
        const city =
          acceptedFields.city !== undefined
            ? (acceptedFields.city as string | null)
            : (current?.city ?? null);
        const isDeleted = Boolean(
          acceptedFields.isDeleted ?? current?.isDeleted ?? mappedFields.isDeleted ?? false,
        );

        if (!customerId || !fullName.trim() || !ownerId.trim()) {
          throw new ValidationError(
            'Missing required Contact fields (customerId, fullName, ownerId)',
          );
        }

        await this.deps.portalModel.upsertContact(tx, {
          id: portalId,
          customerId,
          fullName,
          phone,
          email,
          city,
          ownerId,
          isDeleted,
          updatedAt: modstampDate,
        });
      }
    }

    await this.deps.idMappingModel.upsertMapping(
      tx,
      payload.entityType,
      portalId,
      payload.salesforceId,
    );

    const latestSfModstamp =
      prevState?.lastSfModstamp && prevState.lastSfModstamp > modstampDate
        ? prevState.lastSfModstamp
        : modstampDate;

    await this.deps.recordStateModel.upsertRecordState(tx, {
      entityType: payload.entityType,
      portalId,
      salesforceId: payload.salesforceId,
      fieldStates: nextFieldStates,
      lastSfModstamp: latestSfModstamp,
      lastPortalSeq: prevState?.lastPortalSeq ?? 0,
    });

    if (Object.keys(convergenceFields).length > 0) {
      await this.deps.outboundJobModel.enqueueOrCoalesce(tx, {
        entityType: payload.entityType,
        portalId,
        salesforceId: payload.salesforceId,
        operation: 'convergence_writeback',
        changedFields: convergenceFields,
        portalSeq: prevState?.lastPortalSeq ?? 0,
        correlationId: `converge-${payload.eventId}`,
        priority: 20,
        maxAttempts: this.deps.maxOutboundAttempts,
      });
    }

    const auditEntries: AppendAuditEntryInput[] = evaluation.auditFields.map((entry) => ({
      entityType: payload.entityType,
      portalId,
      salesforceId: payload.salesforceId,
      fieldName: entry.fieldName,
      oldValue: entry.oldValue,
      newValue: entry.newValue,
      outcome: entry.outcome,
      actor: payload.lastModifiedById,
      sourceSystem: 'salesforce',
      changeTimestamp: modstampDate,
      eventId: payload.eventId,
      correlationId: `webhook-${payload.eventId}`,
    }));
    await this.deps.auditLogModel.appendEntries(tx, auditEntries);

    return {
      status: 'processed',
      eventId: payload.eventId,
      portalId,
    };
  }
}
