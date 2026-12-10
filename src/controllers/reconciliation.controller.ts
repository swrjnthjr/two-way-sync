import type { NextFunction, Request, Response } from 'express';
import type { ReconciliationService } from '../services/reconciliation.service';
import type { ReconciliationTriggerInput } from '../shared/schemas';

export class ReconciliationController {
  private readonly reconciliationService: ReconciliationService;

  constructor(reconciliationService: ReconciliationService) {
    this.reconciliationService = reconciliationService;
  }

  public triggerReconciliation = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = (req.body ?? {}) as ReconciliationTriggerInput;
      const results = body.entityType
        ? [await this.reconciliationService.reconcileEntity(body.entityType, body.since)]
        : await this.reconciliationService.reconcileAll(body.since);
      res.status(202).json({ results });
    } catch (error) {
      next(error);
    }
  };
}
