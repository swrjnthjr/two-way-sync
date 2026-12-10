import { eq } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';
import { contacts, customers, type ContactRow, type CustomerRow } from '../db/schema/index';

export interface UpsertCustomerInput {
  id?: string;
  name: string;
  status: string;
  ownerId: string;
  isDeleted: boolean;
  updatedAt: Date;
}

export interface UpsertContactInput {
  id?: string;
  customerId: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  city: string | null;
  ownerId: string;
  isDeleted: boolean;
  updatedAt: Date;
}

export class PortalModel {
  public async findCustomerById(executor: DbExecutor, id: string): Promise<CustomerRow | null> {
    const [row] = await executor.select().from(customers).where(eq(customers.id, id)).limit(1);
    return row ?? null;
  }

  public async findContactById(executor: DbExecutor, id: string): Promise<ContactRow | null> {
    const [row] = await executor.select().from(contacts).where(eq(contacts.id, id)).limit(1);
    return row ?? null;
  }

  public async upsertCustomer(executor: DbExecutor, input: UpsertCustomerInput): Promise<CustomerRow> {
    if (input.id) {
      const existing = await this.findCustomerById(executor, input.id);
      if (existing) {
        const [updated] = await executor
          .update(customers)
          .set({
            name: input.name,
            status: input.status,
            ownerId: input.ownerId,
            isDeleted: input.isDeleted,
            version: existing.version + 1,
            updatedAt: input.updatedAt,
          })
          .where(eq(customers.id, input.id))
          .returning();
        return updated!;
      }
    }

    const [created] = await executor
      .insert(customers)
      .values({
        ...(input.id ? { id: input.id } : {}),
        name: input.name,
        status: input.status,
        ownerId: input.ownerId,
        isDeleted: input.isDeleted,
        version: 1,
        updatedAt: input.updatedAt,
      })
      .returning();
    return created!;
  }

  public async upsertContact(executor: DbExecutor, input: UpsertContactInput): Promise<ContactRow> {
    if (input.id) {
      const existing = await this.findContactById(executor, input.id);
      if (existing) {
        const [updated] = await executor
          .update(contacts)
          .set({
            customerId: input.customerId,
            fullName: input.fullName,
            phone: input.phone,
            email: input.email,
            city: input.city,
            ownerId: input.ownerId,
            isDeleted: input.isDeleted,
            version: existing.version + 1,
            updatedAt: input.updatedAt,
          })
          .where(eq(contacts.id, input.id))
          .returning();
        return updated!;
      }
    }

    const [created] = await executor
      .insert(contacts)
      .values({
        ...(input.id ? { id: input.id } : {}),
        customerId: input.customerId,
        fullName: input.fullName,
        phone: input.phone,
        email: input.email,
        city: input.city,
        ownerId: input.ownerId,
        isDeleted: input.isDeleted,
        version: 1,
        updatedAt: input.updatedAt,
      })
      .returning();
    return created!;
  }
}
