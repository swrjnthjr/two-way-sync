import type { NextFunction, Request, Response } from 'express';
import type { AuditQueryService } from '../services/audit-query.service';
import type { EntityType } from '../shared/schemas';

export class AuditController {
  private readonly auditQueryService: AuditQueryService;

  constructor(auditQueryService: AuditQueryService) {
    this.auditQueryService = auditQueryService;
  }

  public getEntityAuditHistory = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const entityType = req.params.entityType as EntityType;
      const portalId = String(req.params.portalId ?? '');
      const limit = Number(req.query.limit ?? 50);
      const rows = await this.auditQueryService.getEntityHistory(entityType, portalId, limit);
      res.status(200).json(rows);
    } catch (error) {
      next(error);
    }
  };
}
