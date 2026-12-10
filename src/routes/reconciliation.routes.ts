import { Router } from 'express';
import type { ReconciliationController } from '../controllers/reconciliation.controller';
import { validateRequest } from '../middleware/validate-request';
import { verifyInternalAuth } from '../middleware/verify-internal-auth';
import { reconciliationTriggerSchema } from '../shared/schemas';

export function createReconciliationRouter(
  controller: ReconciliationController,
  internalApiKey: string,
): Router {
  const router = Router();

  router.post(
    '/trigger',
    verifyInternalAuth(internalApiKey),
    validateRequest({ body: reconciliationTriggerSchema }),
    controller.triggerReconciliation,
  );

  return router;
}
