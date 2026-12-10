import { randomUUID } from 'node:crypto';
import type { Logger } from '../config/logger';
import type { Database, DbExecutor } from '../db/client';
import type { FieldStatesMap } from '../db/schema/index';
import type { IdMappingModel } from '../models/id-mapping.model';
import type { PortalModel } from '../models/portal.model';
import type { RecordStateModel } from '../models/record-state.model';
import type { UserMappingModel } from '../models/user-mapping.model';
import { ValidationError } from '../shared/errors';
import {
  normalizeSalesforceRecordFields,
  type NormalizedFieldsMap,
  type SalesforceWebhookPayload,
} from '../shared/schemas';

export interface InboundProcessResult {
  status: 'processed' | 'duplicate' | 'ignored_echo' | 'ignored_stale' | 'deferred';
  eventId: string;
  portalId: string | null;
}

export interface InboundSyncDeps {
  db: Database;
  logger: Logger;
  portalModel: PortalModel;
  idMappingModel: IdMappingModel;
  userMappingModel: UserMappingModel;
  recordStateModel: RecordStateModel;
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
      return this.applyNormalizedChange(tx, payload, normalized);
    });
  }

  protected async applyNormalizedChange(
    tx: DbExecutor,
    payload: SalesforceWebhookPayload,
    normalized: NormalizedFieldsMap,
  ): Promise<InboundProcessResult> {
    const existingMapping = await this.deps.idMappingModel.findBySalesforceId(
      tx,
      payload.entityType,
      payload.salesforceId,
    );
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

    const modstampDate = new Date(payload.systemModstamp);
    const prevState = await this.deps.recordStateModel.findByPortalId(
      tx,
      payload.entityType,
      portalId,
    );
    const nextFieldStates: FieldStatesMap = { ...(prevState?.fieldStates ?? {}) };

    for (const [field, value] of Object.entries(mappedFields)) {
      nextFieldStates[field] = {
        value,
        lastModifiedAt: payload.systemModstamp,
        sourceSystem: 'salesforce',
        actorId: payload.lastModifiedById,
      };
    }

    if (payload.entityType === 'customer') {
      const current = existingMapping
        ? await this.deps.portalModel.findCustomerById(tx, portalId)
        : null;
      const name = String(mappedFields.name ?? current?.name ?? '');
      const status = String(mappedFields.status ?? current?.status ?? '');
      const ownerId = String(mappedFields.ownerId ?? current?.ownerId ?? '');
      const isDeleted = Boolean(mappedFields.isDeleted ?? current?.isDeleted ?? false);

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
      const customerId = String(mappedFields.customerId ?? current?.customerId ?? '');
      const fullName = String(mappedFields.fullName ?? current?.fullName ?? '');
      const ownerId = String(mappedFields.ownerId ?? current?.ownerId ?? '');
      const phone =
        mappedFields.phone !== undefined
          ? (mappedFields.phone as string | null)
          : (current?.phone ?? null);
      const email =
        mappedFields.email !== undefined
          ? (mappedFields.email as string | null)
          : (current?.email ?? null);
      const city =
        mappedFields.city !== undefined
          ? (mappedFields.city as string | null)
          : (current?.city ?? null);
      const isDeleted = Boolean(mappedFields.isDeleted ?? current?.isDeleted ?? false);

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

    await this.deps.idMappingModel.upsertMapping(
      tx,
      payload.entityType,
      portalId,
      payload.salesforceId,
    );

    await this.deps.recordStateModel.upsertRecordState(tx, {
      entityType: payload.entityType,
      portalId,
      salesforceId: payload.salesforceId,
      fieldStates: nextFieldStates,
      lastSfModstamp: modstampDate,
      lastPortalSeq: prevState?.lastPortalSeq ?? 0,
    });

    return {
      status: 'processed',
      eventId: payload.eventId,
      portalId,
    };
  }
}
