import type { EntityType } from '../../shared/schemas';

export interface SalesforceCustomerInput {
  Name: string;
  Status: string;
  OwnerId: string;
  IsDeleted?: boolean;
}

export interface SalesforceCustomerPatch {
  Name?: string;
  Status?: string;
  OwnerId?: string;
  IsDeleted?: boolean;
}

export interface SalesforceContactInput {
  AccountId: string;
  FullName: string;
  Phone?: string | null;
  Email?: string | null;
  City?: string | null;
  OwnerId: string;
  IsDeleted?: boolean;
}

export interface SalesforceContactPatch {
  AccountId?: string;
  FullName?: string;
  Phone?: string | null;
  Email?: string | null;
  City?: string | null;
  OwnerId?: string;
  IsDeleted?: boolean;
}

export interface SalesforceCustomerRecord {
  Id: string;
  Name: string;
  Status: string;
  OwnerId: string;
  IsDeleted: boolean;
  SystemModstamp: string;
  LastModifiedById: string;
}

export interface SalesforceContactRecord {
  Id: string;
  AccountId: string;
  FullName: string;
  Phone: string | null;
  Email: string | null;
  City: string | null;
  OwnerId: string;
  IsDeleted: boolean;
  SystemModstamp: string;
  LastModifiedById: string;
}

export interface SalesforceWriteResult {
  salesforceId: string;
  systemModstamp: string;
}

export interface ModifiedSinceQueryResult {
  supported: boolean;
  records: Array<SalesforceCustomerRecord | SalesforceContactRecord>;
  nextCursor: string | null;
  hasMore: boolean;
}

export interface SalesforceClient {
  createCustomer(input: SalesforceCustomerInput, correlationId: string): Promise<SalesforceWriteResult>;
  updateCustomer(
    salesforceId: string,
    patch: SalesforceCustomerPatch,
    correlationId: string,
  ): Promise<SalesforceWriteResult>;
  createContact(input: SalesforceContactInput, correlationId: string): Promise<SalesforceWriteResult>;
  updateContact(
    salesforceId: string,
    patch: SalesforceContactPatch,
    correlationId: string,
  ): Promise<SalesforceWriteResult>;
  getCustomer(salesforceId: string): Promise<SalesforceCustomerRecord | null>;
  getContact(salesforceId: string): Promise<SalesforceContactRecord | null>;
  queryModifiedSince(
    entityType: EntityType,
    sinceIso: string,
    cursor?: string | null,
  ): Promise<ModifiedSinceQueryResult>;
}
