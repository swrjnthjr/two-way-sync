import type { Database } from '../db/client';
import type { SyncAuditLogRow } from '../db/schema/index';
import type { AuditLogModel } from '../models/audit-log.model';
import type { EntityType } from '../shared/schemas';

export class AuditQueryService {
  private readonly db: Database;
  private readonly auditLogModel: AuditLogModel;

  constructor(db: Database, auditLogModel: AuditLogModel) {
    this.db = db;
    this.auditLogModel = auditLogModel;
  }

  public async getEntityHistory(
    entityType: EntityType,
    portalId: string,
    limit: number,
  ): Promise<SyncAuditLogRow[]> {
    return this.auditLogModel.findByEntity(this.db, entityType, portalId, limit);
  }
}
