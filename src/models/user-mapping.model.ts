import { eq } from 'drizzle-orm';
import type { DbExecutor } from '../db/client';
import { userMappings, type UserMappingRow } from '../db/schema/index';

export class UserMappingModel {
  public async findByPortalUserId(
    executor: DbExecutor,
    portalUserId: string,
  ): Promise<UserMappingRow | null> {
    const [row] = await executor
      .select()
      .from(userMappings)
      .where(eq(userMappings.portalUserId, portalUserId))
      .limit(1);
    return row ?? null;
  }

  public async findBySalesforceUserId(
    executor: DbExecutor,
    salesforceUserId: string,
  ): Promise<UserMappingRow | null> {
    const [row] = await executor
      .select()
      .from(userMappings)
      .where(eq(userMappings.salesforceUserId, salesforceUserId))
      .limit(1);
    return row ?? null;
  }
}
