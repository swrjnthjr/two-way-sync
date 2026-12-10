import { z } from 'zod';

export const entityTypeSchema = z.enum(['customer', 'contact']);
export type EntityType = z.infer<typeof entityTypeSchema>;

export const operationSchema = z.enum(['create', 'update', 'delete']);
export type SyncOperation = z.infer<typeof operationSchema>;

export const customerSnapshotSchema = z.object({
  name: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  ownerId: z.string().trim().min(1).optional(),
  isDeleted: z.boolean().optional(),
});

export const contactSnapshotSchema = z.object({
  customerId: z.string().trim().min(1).optional(),
  fullName: z.string().trim().min(1).optional(),
  phone: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  city: z.string().nullable().optional(),
  ownerId: z.string().trim().min(1).optional(),
  isDeleted: z.boolean().optional(),
});

export const salesforceWebhookPayloadSchema = z.object({
  eventId: z.string().trim().min(1),
  entityType: entityTypeSchema,
  salesforceId: z.string().trim().min(1),
  systemModstamp: z.string().datetime({ offset: true }),
  lastModifiedById: z.string().trim().min(1),
  operation: operationSchema,
  record: z.record(z.unknown()),
});

export type SalesforceWebhookPayload = z.infer<typeof salesforceWebhookPayloadSchema>;

export const portalCustomerFieldsSchema = z.object({
  name: z.string().trim().min(1).optional(),
  status: z.string().trim().min(1).optional(),
  ownerId: z.string().trim().min(1).optional(),
  isDeleted: z.boolean().optional(),
});

export const portalContactFieldsSchema = z.object({
  customerId: z.string().uuid().optional(),
  fullName: z.string().trim().min(1).optional(),
  phone: z.string().nullable().optional(),
  email: z.string().email().nullable().optional(),
  city: z.string().nullable().optional(),
  ownerId: z.string().trim().min(1).optional(),
  isDeleted: z.boolean().optional(),
});

export const portalChangeEventSchema = z.object({
  entityType: entityTypeSchema,
  portalId: z.string().uuid(),
  operation: operationSchema,
  actorId: z.string().trim().min(1),
  changeTimestamp: z.string().datetime({ offset: true }),
  portalSeq: z.number().int().positive(),
  correlationId: z.string().trim().min(1).optional(),
  fields: z.record(z.unknown()),
});

export type PortalChangeEvent = z.infer<typeof portalChangeEventSchema>;

export const reconciliationTriggerSchema = z.object({
  entityType: entityTypeSchema.optional(),
  since: z.string().datetime({ offset: true }).optional(),
});

export type ReconciliationTriggerInput = z.infer<typeof reconciliationTriggerSchema>;

export const auditQueryParamsSchema = z.object({
  entityType: entityTypeSchema,
  portalId: z.string().uuid(),
});

export const auditPaginationQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export const deadLetterReplayParamsSchema = z.object({
  jobId: z.coerce.number().int().positive(),
});

export const deadLetterListQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

export type TrackedFieldValue = string | boolean | null;
export type NormalizedFieldsMap = Record<string, TrackedFieldValue>;

const SALESFORCE_CUSTOMER_KEY_MAP: Record<string, string> = {
  Name: 'name',
  name: 'name',
  Status: 'status',
  Status__c: 'status',
  status: 'status',
  OwnerId: 'ownerId',
  ownerId: 'ownerId',
  IsDeleted: 'isDeleted',
  isDeleted: 'isDeleted',
};

const SALESFORCE_CONTACT_KEY_MAP: Record<string, string> = {
  AccountId: 'customerId',
  customerId: 'customerId',
  FullName: 'fullName',
  Name: 'fullName',
  fullName: 'fullName',
  Phone: 'phone',
  phone: 'phone',
  Email: 'email',
  email: 'email',
  MailingCity: 'city',
  City: 'city',
  city: 'city',
  OwnerId: 'ownerId',
  ownerId: 'ownerId',
  IsDeleted: 'isDeleted',
  isDeleted: 'isDeleted',
};

export function normalizeSalesforceRecordFields(
  entityType: EntityType,
  operation: SyncOperation,
  rawRecord: Record<string, unknown>,
): NormalizedFieldsMap {
  const keyMap = entityType === 'customer' ? SALESFORCE_CUSTOMER_KEY_MAP : SALESFORCE_CONTACT_KEY_MAP;
  const mapped: Record<string, unknown> = {};

  for (const [rawKey, rawValue] of Object.entries(rawRecord)) {
    const canonicalKey = keyMap[rawKey];
    if (canonicalKey && rawValue !== undefined) {
      mapped[canonicalKey] = rawValue;
    }
  }

  if (operation === 'delete' && mapped.isDeleted === undefined) {
    mapped.isDeleted = true;
  }

  const parsed =
    entityType === 'customer'
      ? customerSnapshotSchema.parse(mapped)
      : contactSnapshotSchema.parse(mapped);

  const normalized: NormalizedFieldsMap = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (value !== undefined) {
      normalized[key] = value as TrackedFieldValue;
    }
  }
  return normalized;
}

export function normalizePortalEventFields(event: PortalChangeEvent): NormalizedFieldsMap {
  const raw: Record<string, unknown> = { ...event.fields };
  if (event.operation === 'delete' && raw.isDeleted === undefined) {
    raw.isDeleted = true;
  }

  const parsed =
    event.entityType === 'customer'
      ? portalCustomerFieldsSchema.parse(raw)
      : portalContactFieldsSchema.parse(raw);

  const normalized: NormalizedFieldsMap = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (value !== undefined) {
      normalized[key] = value as TrackedFieldValue;
    }
  }
  return normalized;
}
