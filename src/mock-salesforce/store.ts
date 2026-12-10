import { randomUUID } from 'node:crypto';
import type {
  SalesforceContactInput,
  SalesforceContactPatch,
  SalesforceContactRecord,
  SalesforceCustomerInput,
  SalesforceCustomerPatch,
  SalesforceCustomerRecord,
} from '../integrations/salesforce/salesforce.types';
import type { EntityType, SyncOperation } from '../shared/schemas';

export interface MockFaultConfig {
  outageStatus: number | null;
  throttleEveryN: number | null;
  delayMs: number;
  validationErrorNext: boolean;
  suppressWebhooks: boolean;
  modifiedSinceUnsupported: boolean;
}

export interface EmittedWebhookEvent {
  eventId: string;
  entityType: EntityType;
  salesforceId: string;
  systemModstamp: string;
  lastModifiedById: string;
  operation: SyncOperation;
  record: Record<string, unknown>;
}

export class MockSalesforceStore {
  private readonly customers = new Map<string, SalesforceCustomerRecord>();
  private readonly contacts = new Map<string, SalesforceContactRecord>();
  private readonly requestTimestamps: number[] = [];
  private requestCounter = 0;
  private modstampCounter = 0;

  private faults: MockFaultConfig = {
    outageStatus: null,
    throttleEveryN: null,
    delayMs: 0,
    validationErrorNext: false,
    suppressWebhooks: false,
    modifiedSinceUnsupported: false,
  };

  public recordRequest(nowMs = Date.now()): void {
    this.requestCounter += 1;
    this.requestTimestamps.push(nowMs);
  }

  public getFaults(): MockFaultConfig {
    return { ...this.faults };
  }

  public setFaults(patch: Partial<MockFaultConfig>): MockFaultConfig {
    this.faults = {
      ...this.faults,
      ...patch,
    };
    return this.getFaults();
  }

  public consumeValidationFault(): boolean {
    if (!this.faults.validationErrorNext) {
      return false;
    }
    this.faults.validationErrorNext = false;
    return true;
  }

  public shouldThrottleRequest(): boolean {
    if (!this.faults.throttleEveryN || this.faults.throttleEveryN <= 0) {
      return false;
    }
    return this.requestCounter % this.faults.throttleEveryN === 0;
  }

  public getMetrics(): {
    totalRequests: number;
    maxRequestsPerSecond: number;
    countsBySecond: Record<string, number>;
  } {
    const countsBySecond: Record<string, number> = {};
    let maxRequestsPerSecond = 0;

    for (const ts of this.requestTimestamps) {
      const sec = String(Math.floor(ts / 1000));
      const next = (countsBySecond[sec] ?? 0) + 1;
      countsBySecond[sec] = next;
      if (next > maxRequestsPerSecond) {
        maxRequestsPerSecond = next;
      }
    }

    return {
      totalRequests: this.requestTimestamps.length,
      maxRequestsPerSecond,
      countsBySecond,
    };
  }

  public reset(): void {
    this.customers.clear();
    this.contacts.clear();
    this.requestTimestamps.length = 0;
    this.requestCounter = 0;
    this.faults = {
      outageStatus: null,
      throttleEveryN: null,
      delayMs: 0,
      validationErrorNext: false,
      suppressWebhooks: false,
      modifiedSinceUnsupported: false,
    };
  }

  private nextModstamp(explicitIso?: string): string {
    if (explicitIso) {
      return explicitIso;
    }
    this.modstampCounter += 1;
    return new Date(Date.now() + this.modstampCounter).toISOString();
  }

  public createCustomer(
    input: SalesforceCustomerInput,
    actorId: string,
    explicitModstamp?: string,
  ): { record: SalesforceCustomerRecord; event: EmittedWebhookEvent } {
    const id = `001${randomUUID().replace(/-/g, '').slice(0, 15)}`;
    const record: SalesforceCustomerRecord = {
      Id: id,
      Name: input.Name,
      Status: input.Status,
      OwnerId: input.OwnerId,
      IsDeleted: input.IsDeleted ?? false,
      SystemModstamp: this.nextModstamp(explicitModstamp),
      LastModifiedById: actorId,
    };
    this.customers.set(id, record);
    return {
      record,
      event: {
        eventId: `sf-evt-${randomUUID()}`,
        entityType: 'customer',
        salesforceId: id,
        systemModstamp: record.SystemModstamp,
        lastModifiedById: actorId,
        operation: record.IsDeleted ? 'delete' : 'create',
        record: { ...record },
      },
    };
  }

  public updateCustomer(
    id: string,
    patch: SalesforceCustomerPatch,
    actorId: string,
    explicitModstamp?: string,
  ): { record: SalesforceCustomerRecord; event: EmittedWebhookEvent } | null {
    const existing = this.customers.get(id);
    if (!existing) {
      return null;
    }
    const updated: SalesforceCustomerRecord = {
      ...existing,
      ...(patch.Name !== undefined ? { Name: patch.Name } : {}),
      ...(patch.Status !== undefined ? { Status: patch.Status } : {}),
      ...(patch.OwnerId !== undefined ? { OwnerId: patch.OwnerId } : {}),
      ...(patch.IsDeleted !== undefined ? { IsDeleted: patch.IsDeleted } : {}),
      SystemModstamp: this.nextModstamp(explicitModstamp),
      LastModifiedById: actorId,
    };
    this.customers.set(id, updated);
    return {
      record: updated,
      event: {
        eventId: `sf-evt-${randomUUID()}`,
        entityType: 'customer',
        salesforceId: id,
        systemModstamp: updated.SystemModstamp,
        lastModifiedById: actorId,
        operation: patch.IsDeleted === true ? 'delete' : 'update',
        record: { ...updated },
      },
    };
  }

  public getCustomer(id: string): SalesforceCustomerRecord | null {
    return this.customers.get(id) ?? null;
  }

  public createContact(
    input: SalesforceContactInput,
    actorId: string,
    explicitModstamp?: string,
  ): { record: SalesforceContactRecord; event: EmittedWebhookEvent } | { error: string } {
    if (!this.customers.has(input.AccountId)) {
      return { error: `Parent Account ${input.AccountId} does not exist` };
    }
    const id = `003${randomUUID().replace(/-/g, '').slice(0, 15)}`;
    const record: SalesforceContactRecord = {
      Id: id,
      AccountId: input.AccountId,
      FullName: input.FullName,
      Phone: input.Phone ?? null,
      Email: input.Email ?? null,
      City: input.City ?? null,
      OwnerId: input.OwnerId,
      IsDeleted: input.IsDeleted ?? false,
      SystemModstamp: this.nextModstamp(explicitModstamp),
      LastModifiedById: actorId,
    };
    this.contacts.set(id, record);
    return {
      record,
      event: {
        eventId: `sf-evt-${randomUUID()}`,
        entityType: 'contact',
        salesforceId: id,
        systemModstamp: record.SystemModstamp,
        lastModifiedById: actorId,
        operation: record.IsDeleted ? 'delete' : 'create',
        record: { ...record },
      },
    };
  }

  public updateContact(
    id: string,
    patch: SalesforceContactPatch,
    actorId: string,
    explicitModstamp?: string,
  ): { record: SalesforceContactRecord; event: EmittedWebhookEvent } | { error: string } | null {
    const existing = this.contacts.get(id);
    if (!existing) {
      return null;
    }
    if (patch.AccountId !== undefined && !this.customers.has(patch.AccountId)) {
      return { error: `Parent Account ${patch.AccountId} does not exist` };
    }
    const updated: SalesforceContactRecord = {
      ...existing,
      ...(patch.AccountId !== undefined ? { AccountId: patch.AccountId } : {}),
      ...(patch.FullName !== undefined ? { FullName: patch.FullName } : {}),
      ...(patch.Phone !== undefined ? { Phone: patch.Phone } : {}),
      ...(patch.Email !== undefined ? { Email: patch.Email } : {}),
      ...(patch.City !== undefined ? { City: patch.City } : {}),
      ...(patch.OwnerId !== undefined ? { OwnerId: patch.OwnerId } : {}),
      ...(patch.IsDeleted !== undefined ? { IsDeleted: patch.IsDeleted } : {}),
      SystemModstamp: this.nextModstamp(explicitModstamp),
      LastModifiedById: actorId,
    };
    this.contacts.set(id, updated);
    return {
      record: updated,
      event: {
        eventId: `sf-evt-${randomUUID()}`,
        entityType: 'contact',
        salesforceId: id,
        systemModstamp: updated.SystemModstamp,
        lastModifiedById: actorId,
        operation: patch.IsDeleted === true ? 'delete' : 'update',
        record: { ...updated },
      },
    };
  }

  public getContact(id: string): SalesforceContactRecord | null {
    return this.contacts.get(id) ?? null;
  }

  public queryModifiedSince(
    entityType: EntityType,
    sinceIso: string,
    cursor?: string | null,
    limit = 100,
  ): {
    records: Array<SalesforceCustomerRecord | SalesforceContactRecord>;
    nextCursor: string | null;
    hasMore: boolean;
  } {
    const sinceMs = Date.parse(sinceIso);
    const sourceList: Array<SalesforceCustomerRecord | SalesforceContactRecord> =
      entityType === 'customer'
        ? Array.from(this.customers.values())
        : Array.from(this.contacts.values());

    const filtered = sourceList
      .filter((r) => Date.parse(r.SystemModstamp) >= sinceMs)
      .sort((a, b) => a.SystemModstamp.localeCompare(b.SystemModstamp) || a.Id.localeCompare(b.Id));

    const offset = cursor ? Number(cursor) : 0;
    const safeOffset = Number.isFinite(offset) && offset >= 0 ? offset : 0;
    const page = filtered.slice(safeOffset, safeOffset + limit);
    const hasMore = safeOffset + limit < filtered.length;

    return {
      records: page,
      nextCursor: hasMore ? String(safeOffset + limit) : null,
      hasMore,
    };
  }
}
